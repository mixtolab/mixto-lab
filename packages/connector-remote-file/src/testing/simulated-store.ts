/**
 * Un almacén de objetos de mentira, escrito de cero según la interfaz pública S3 en lo que el
 * conector usa, con datos inventados: un servidor HTTP en un puerto que pide el sistema (nunca uno
 * fijo).
 *
 * - `GET /{contenedor}/{clave}` (el contenedor en la ruta) o `GET /{clave}` con el contenedor como
 *   nombre (`Host: {contenedor}.{servidor}`): el archivo. Entiende `Range: bytes=a-b` (responde
 *   206 con `content-range`, y 416 `InvalidRange` si el archivo está vacío).
 * - Cada petición tiene que venir firmada con la versión 4 de la firma en la cabecera
 *   `authorization`. La firma se revisa aquí con una implementación propia, armada desde lo que
 *   llega por la red (la ruta tal como viajó, las cabeceras que dice que firmó), no con la del
 *   conector: si las dos se equivocaran igual, `sigv4.test.ts` lo ve contra los ejemplos
 *   publicados, y esta revisión ve que lo firmado sea lo que se mandó.
 * - Los permisos van por llave, como una política de solo lectura: en qué carpetas puede leer
 *   archivos (`s3:GetObject`) y cuáles puede listar (`s3:ListBucket`). Como en la interfaz de
 *   verdad, un archivo que no existe responde 404 `NoSuchKey` solo a quien puede listar esa
 *   carpeta; a quien no, 403 `AccessDenied`, igual que uno que no puede leer.
 *
 * Los errores llevan la forma de los de la interfaz de verdad (`<Error><Code>…</Code>…</Error>`):
 * 403 `InvalidAccessKeyId`, `SignatureDoesNotMatch`, `AccessDenied` y `RequestTimeTooSkewed`, 400
 * `AuthorizationHeaderMalformed` (otra región), 404 `NoSuchKey` y `NoSuchBucket`.
 *
 * Cualquier método que no sea `GET` responde 403 `AccessDenied` y se cuenta como una escritura: el
 * conector nunca debería provocar ninguna.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface SimObject {
  readonly bytes: Uint8Array;
  /** Entregar en trozos de este tamaño, esperando `delayMs` entre uno y otro. */
  readonly chunkBytes?: number;
  readonly delayMs?: number;
}

export interface SimStoreKey {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Las carpetas (prefijos) donde la llave puede leer archivos. */
  readonly read: readonly string[];
  /** Las carpetas que la llave puede listar. */
  readonly list: readonly string[];
  /** Las carpetas donde podría escribir. Nada se escribe: solo hace de llave con más permisos. */
  readonly write?: readonly string[];
}

export interface LoggedStoreRequest {
  readonly method: string;
  readonly bucket: string | null;
  readonly key: string | null;
  readonly range: string | null;
  readonly accessKeyId: string | null;
  readonly status: number;
  /** El código de error, si fue un error. */
  readonly code: string | null;
}

export interface StoreStats {
  readonly requests: LoggedStoreRequest[];
  inFlight: number;
  /** Peticiones que no fueron `GET`. */
  writes: number;
}

export interface SimulatedStoreOptions {
  readonly bucket: string;
  readonly region: string;
  /** El nombre del servidor, para el contenedor como nombre (`{contenedor}.{host}`). */
  readonly host?: string;
  /** El reloj del almacén. Por defecto, el de la máquina. */
  readonly now?: () => Date;
}

export interface SimulatedStore {
  /** `http://127.0.0.1:{puerto}`. */
  readonly endpoint: string;
  readonly port: number;
  readonly bucket: string;
  readonly region: string;
  /** Pone o reemplaza un archivo. */
  put(key: string, object: SimObject | string): void;
  /** Suma una llave con sus permisos. */
  addKey(key: SimStoreKey): SimStoreKey;
  /** Se llama antes de entregar cada archivo, con cuántas veces se entregó ya. */
  onDownload: ((key: string, delivered: number) => void) | null;
  readonly stats: StoreStats;
  close(): Promise<void>;
}

const encoder = new TextEncoder();
const EMPTY_HASH = createHash("sha256").digest("hex");
/** Lo que puede diferir el reloj de quien firma del del almacén. */
const MAX_SKEW_MS = 15 * 60 * 1000;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Codifica como pide la firma: todo salvo `A-Z a-z 0-9 - _ . ~`, en `%XX` con mayúscula. */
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

/** Los parámetros como los firma la versión 4, leídos desde la consulta tal como llegó. */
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

/** La firma que corresponde a la petición tal como llegó, con el secreto de la llave. */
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

  /** El contenedor y la clave de la petición, por la ruta o por el nombre del servidor. */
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
    // Sin clave es listar el contenedor: el conector no lo hace nunca.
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
