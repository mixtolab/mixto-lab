/**
 * A fake object store, written from scratch following the public S3 interface in what the connector
 * uses, with made-up data: an HTTP server on a port asked from the system (never a fixed one).
 *
 * - `GET /{container}/{key}` (the container in the path) or `GET /{key}` with the container as
 *   name (`Host: {container}.{server}`): the file. It understands `Range: bytes=a-b` (answers
 *   206 with `content-range`, and 416 `InvalidRange` if the file is empty).
 * - Each request has to come signed with version 4 of the signature in the
 *   `authorization` header. The signature is checked here with its own implementation, built from what
 *   arrives over the network (the path as it travelled, the headers it says it signed), not with the
 *   connector's: if both were wrong the same way, `sigv4.test.ts` sees it against the published
 *   examples, and this check sees that what was signed is what was sent.
 * - Permissions go per key, like a read-only policy: in which folders it can read
 *   files (`s3:GetObject`) and which it can list (`s3:ListBucket`). As in the real
 *   interface, a file that does not exist answers 404 `NoSuchKey` only to whoever can list that
 *   folder; to whoever cannot, 403 `AccessDenied`, the same as one they cannot read.
 *
 * Errors have the shape of those of the real interface (`<Error><Code>…</Code>…</Error>`): 403
 * `InvalidAccessKeyId`, `SignatureDoesNotMatch`, `AccessDenied` and `RequestTimeTooSkewed`, 400
 * `AuthorizationHeaderMalformed` (another region), 404 `NoSuchKey` and `NoSuchBucket`.
 *
 * Any method that is not `GET` answers 403 `AccessDenied` and is counted as a write: the connector
 * should never cause any.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface SimObject {
  readonly bytes: Uint8Array;
  /** Deliver in chunks of this size, waiting `delayMs` between one and the other. */
  readonly chunkBytes?: number;
  readonly delayMs?: number;
}

export interface SimStoreKey {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** The folders (prefixes) where the key can read files. */
  readonly read: readonly string[];
  /** The folders the key can list. */
  readonly list: readonly string[];
  /**
   * The folders where it could write. Nothing is written: it only acts as a key with more
   * permissions.
   */
  readonly write?: readonly string[];
}

export interface LoggedStoreRequest {
  readonly method: string;
  readonly bucket: string | null;
  readonly key: string | null;
  readonly range: string | null;
  readonly accessKeyId: string | null;
  readonly status: number;
  /** The error code, if it was an error. */
  readonly code: string | null;
}

export interface StoreStats {
  readonly requests: LoggedStoreRequest[];
  inFlight: number;
  /** Requests that were not `GET`. */
  writes: number;
}

export interface SimulatedStoreOptions {
  readonly bucket: string;
  readonly region: string;
  /** The server name, for the container as name (`{container}.{host}`). */
  readonly host?: string;
  /** The store's clock. By default, the machine's. */
  readonly now?: () => Date;
}

export interface SimulatedStore {
  /** `http://127.0.0.1:{port}`. */
  readonly endpoint: string;
  readonly port: number;
  readonly bucket: string;
  readonly region: string;
  /** Puts or replaces a file. */
  put(key: string, object: SimObject | string): void;
  /** Adds a key with its permissions. */
  addKey(key: SimStoreKey): SimStoreKey;
  /** Called before delivering each file, with how many times it was already delivered. */
  onDownload: ((key: string, delivered: number) => void) | null;
  readonly stats: StoreStats;
  close(): Promise<void>;
}

const encoder = new TextEncoder();
const EMPTY_HASH = createHash("sha256").digest("hex");
/** How much the signer's clock can differ from the store's. */
const MAX_SKEW_MS = 15 * 60 * 1000;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Encodes as the signature asks: everything except `A-Z a-z 0-9 - _ . ~`, as `%XX` in upper case.
 */
function strictEncode(text: string): string {
  let out = "";
  for (const byte of encoder.encode(text)) {
    const char = String.fromCharCode(byte);
    out += /[A-Za-z0-9\-_.~]/.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** The parameters as version 4 signs them, read from the query as it arrived. */
function canonicalQueryOf(raw: string): string {
  if (raw === "") return "";
  return raw
    .split("&")
    .map((pair) => {
      const at = pair.indexOf("=");
      const name = decodeURIComponent((at < 0 ? pair : pair.slice(0, at)).replaceAll("+", " "));
      const value = at < 0 ? "" : decodeURIComponent(pair.slice(at + 1).replaceAll("+", " "));
      return `${strictEncode(name)}=${strictEncode(value)}`;
    })
    .sort()
    .join("&");
}

function hmac(key: Buffer | string, text: string): Buffer {
  return createHmac("sha256", key).update(text, "utf8").digest();
}

interface Authorization {
  readonly accessKeyId: string;
  readonly day: string;
  readonly region: string;
  readonly service: string;
  readonly signedHeaders: readonly string[];
  readonly signature: string;
}

function parseAuthorization(header: string | undefined): Authorization | null {
  if (header === undefined) return null;
  const found =
    /^AWS4-HMAC-SHA256 Credential=([^/,\s]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request, ?SignedHeaders=([a-z0-9;-]+), ?Signature=([0-9a-f]{64})$/.exec(
      header,
    );
  if (!found) return null;
  const [, accessKeyId, day, region, service, signed, signature] = found;
  if (
    accessKeyId === undefined ||
    day === undefined ||
    region === undefined ||
    service === undefined ||
    signed === undefined ||
    signature === undefined
  ) {
    return null;
  }
  return { accessKeyId, day, region, service, signedHeaders: signed.split(";"), signature };
}

function headerText(request: IncomingMessage, name: string): string | null {
  const value = request.headers[name];
  if (value === undefined) return null;
  return (Array.isArray(value) ? value.join(",") : value).trim().replace(/\s+/g, " ");
}

/** The signature that corresponds to the request as it arrived, with the key's secret. */
function expectedSignature(
  request: IncomingMessage,
  auth: Authorization,
  secret: string,
  amzDate: string,
): string | null {
  const raw = request.url ?? "/";
  const mark = raw.indexOf("?");
  const path = mark < 0 ? raw : raw.slice(0, mark);
  const query = mark < 0 ? "" : raw.slice(mark + 1);
  const lines: string[] = [];
  for (const name of auth.signedHeaders) {
    const value = headerText(request, name);
    if (value === null) return null;
    lines.push(`${name}:${value}`);
  }
  const payloadHash = headerText(request, "x-amz-content-sha256");
  if (payloadHash === null) return null;
  const canonical = [
    request.method ?? "",
    path,
    canonicalQueryOf(query),
    ...lines,
    "",
    auth.signedHeaders.join(";"),
    payloadHash,
  ].join("\n");
  const scope = `${auth.day}/${auth.region}/${auth.service}/aws4_request`;
  const toSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonical, "utf8").digest("hex"),
  ].join("\n");
  let key = hmac(`AWS4${secret}`, auth.day);
  key = hmac(key, auth.region);
  key = hmac(key, auth.service);
  key = hmac(key, "aws4_request");
  return createHmac("sha256", key).update(toSign, "utf8").digest("hex");
}

function parseAmzDate(text: string): Date | null {
  const found = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(text);
  if (!found) return null;
  const [, y, mo, d, h, mi, s] = found;
  return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
}

const within = (key: string, prefixes: readonly string[]) =>
  prefixes.some((prefix) => key.startsWith(prefix));

export async function startSimulatedStore(options: SimulatedStoreOptions): Promise<SimulatedStore> {
  const { bucket, region } = options;
  const now = options.now ?? (() => new Date());
  const objects = new Map<string, SimObject>();
  const keys = new Map<string, SimStoreKey>();
  const delivered = new Map<string, number>();
  const stats: StoreStats = { requests: [], inFlight: 0, writes: 0 };
  let port = 0;

  const sim: SimulatedStore = {
    get endpoint() {
      return `http://127.0.0.1:${port}`;
    },
    get port() {
      return port;
    },
    bucket,
    region,
    put(key, object) {
      objects.set(key, typeof object === "string" ? { bytes: encoder.encode(object) } : object);
    },
    addKey(key) {
      keys.set(key.accessKeyId, key);
      return key;
    },
    onDownload: null,
    stats,
    close: () => close(),
  };

  function errorBody(code: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${code}</Message><RequestId>SIM0000000000000</RequestId></Error>`;
  }

  /** The container and key of the request, by the path or by the server name. */
  function locate(request: IncomingMessage): { bucket: string; key: string } | null {
    const raw = (request.url ?? "/").split("?")[0] ?? "/";
    const hostName = (request.headers.host ?? "").replace(/:\d+$/, "");
    let path: string;
    let named: string;
    if (options.host !== undefined && hostName.endsWith(`.${options.host}`)) {
      named = hostName.slice(0, -options.host.length - 1);
      path = raw.slice(1);
    } else {
      const slash = raw.indexOf("/", 1);
      if (slash < 0) return { bucket: decodeURIComponent(raw.slice(1)), key: "" };
      named = decodeURIComponent(raw.slice(1, slash));
      path = raw.slice(slash + 1);
    }
    try {
      return { bucket: named, key: decodeURIComponent(path) };
    } catch {
      return null;
    }
  }

  async function handle(
    request: IncomingMessage,
    response: ServerResponse,
    log: (entry: Partial<LoggedStoreRequest>) => void,
  ): Promise<number> {
    const fail = (status: number, code: string): number => {
      log({ code });
      const body = errorBody(code);
      response
        .writeHead(status, { "content-type": "application/xml", "content-length": body.length })
        .end(body);
      return status;
    };
    const auth = parseAuthorization(request.headers.authorization);
    log({ accessKeyId: auth?.accessKeyId ?? null, range: headerText(request, "range") });
    if (auth === null) return fail(403, "AccessDenied");
    const account = keys.get(auth.accessKeyId);
    if (account === undefined) return fail(403, "InvalidAccessKeyId");
    const amzDate = headerText(request, "x-amz-date") ?? "";
    const signedAt = parseAmzDate(amzDate);
    if (signedAt === null || !amzDate.startsWith(auth.day)) {
      return fail(400, "AuthorizationHeaderMalformed");
    }
    if (auth.region !== region || auth.service !== "s3") {
      return fail(400, "AuthorizationHeaderMalformed");
    }
    for (const required of ["host", "x-amz-date", "x-amz-content-sha256"]) {
      if (!auth.signedHeaders.includes(required)) return fail(403, "AccessDenied");
    }
    const expected = expectedSignature(request, auth, account.secretAccessKey, amzDate);
    if (
      expected === null ||
      !timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(auth.signature, "utf8"))
    ) {
      return fail(403, "SignatureDoesNotMatch");
    }
    if (Math.abs(now().getTime() - signedAt.getTime()) > MAX_SKEW_MS) {
      return fail(403, "RequestTimeTooSkewed");
    }
    if (request.method !== "GET") {
      stats.writes += 1;
      return fail(403, "AccessDenied");
    }
    if (headerText(request, "x-amz-content-sha256") !== EMPTY_HASH) {
      return fail(400, "XAmzContentSHA256Mismatch");
    }
    const place = locate(request);
    log({ bucket: place?.bucket ?? null, key: place?.key ?? null });
    if (place === null) return fail(400, "InvalidURI");
    if (place.bucket !== bucket) return fail(404, "NoSuchBucket");
    // Without a key it is listing the container: the connector never does it.
    if (place.key === "") return fail(403, "AccessDenied");
    const object = objects.get(place.key);
    if (!within(place.key, account.read)) return fail(403, "AccessDenied");
    if (object === undefined) {
      return within(place.key, account.list) ? fail(404, "NoSuchKey") : fail(403, "AccessDenied");
    }
    sim.onDownload?.(place.key, delivered.get(place.key) ?? 0);
    const current = objects.get(place.key) ?? object;
    delivered.set(place.key, (delivered.get(place.key) ?? 0) + 1);
    let { bytes } = current;
    const etag = `"${createHash("md5").update(bytes).digest("hex")}"`;
    const range = headerText(request, "range");
    let status = 200;
    const headers: Record<string, string | number> = {
      "content-type": "binary/octet-stream",
      etag,
      "accept-ranges": "bytes",
    };
    if (range !== null) {
      const found = /^bytes=(\d+)-(\d+)$/.exec(range);
      if (!found) return fail(416, "InvalidRange");
      const from = Number(found[1]);
      const to = Number(found[2]);
      if (from >= bytes.byteLength || to < from) return fail(416, "InvalidRange");
      const end = Math.min(to, bytes.byteLength - 1);
      headers["content-range"] = `bytes ${from}-${end}/${bytes.byteLength}`;
      bytes = bytes.subarray(from, end + 1);
      status = 206;
    }
    headers["content-length"] = bytes.byteLength;
    response.writeHead(status, headers);
    const size = Math.max(1, current.chunkBytes ?? bytes.byteLength);
    for (let from = 0; from < bytes.byteLength; from += size) {
      if (response.destroyed) return status;
      if (from > 0 && current.delayMs !== undefined) await wait(current.delayMs);
      if (response.destroyed) return status;
      response.write(bytes.subarray(from, from + size));
    }
    response.end();
    return status;
  }

  const server: Server = createServer((request, response) => {
    stats.inFlight += 1;
    let counted = true;
    response.on("close", () => {
      if (!counted) return;
      counted = false;
      stats.inFlight -= 1;
    });
    const entry: {
      -readonly [K in keyof LoggedStoreRequest]: LoggedStoreRequest[K];
    } = {
      method: request.method ?? "",
      bucket: null,
      key: null,
      range: null,
      accessKeyId: null,
      status: 0,
      code: null,
    };
    handle(request, response, (part) => Object.assign(entry, part))
      .then((status) => {
        entry.status = status;
        stats.requests.push(entry);
      })
      .catch(() => {
        if (!response.headersSent) response.writeHead(500).end();
        else response.destroy();
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  port = address.port;

  function close(): Promise<void> {
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  return sim;
}
