/**
 * Files in a storage with the S3 protocol. It speaks the protocol directly with `fetch`, without
 * any provider's client: the installation says the service address, the region and the bucket, and
 * the product assumes none.
 */
import { AppError } from "@mixto/core";
import {
  authorizationHeader,
  canonicalQuery,
  encodeRfc3986,
  type RequestToSign,
  sha256Hex,
  toAmzDate,
} from "./signature";
import { assertFileKey, assertFolder, type FileInfo, type FileStore, isFileKey } from "./types";

export interface S3FileStoreOptions {
  /** Service address, without a path: `https://files.example.test`. */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** `path` (by default) puts the bucket in the path; `virtual`, in the server name. */
  urlStyle?: "path" | "virtual";
  /** Cap on the wait of each request, in milliseconds. By default 30 seconds. */
  timeoutMs?: number;
  /** Clock for the signature. Tests pass their own. */
  now?: () => Date;
  /** HTTP client. Tests pass their own to look at the requests. */
  fetch?: typeof fetch;
}

interface S3Response {
  status: number;
  body: Uint8Array;
}

const XML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

function decodeXml(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|apos);/g, (e) => XML_ENTITIES[e] ?? e);
}

function tag(xml: string, name: string): string | undefined {
  const match = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return match?.[1] === undefined ? undefined : decodeXml(match[1]);
}

/** Reads a page of the protocol's listing (ListObjectsV2). */
export function parseListPage(xml: string): {
  items: FileInfo[];
  nextToken: string | undefined;
} {
  const items: FileInfo[] = [];
  for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const block = match[1] ?? "";
    const key = tag(block, "Key");
    const size = Number(tag(block, "Size"));
    // An object that another tool left with a name outside the rules is not the app's.
    if (key !== undefined && isFileKey(key) && Number.isFinite(size)) items.push({ key, size });
  }
  const truncated = tag(xml, "IsTruncated") === "true";
  return { items, nextToken: truncated ? tag(xml, "NextContinuationToken") : undefined };
}

/**
 * The server the store connects to, with its port if the address brings it (`host` of a URL): that
 * of the address in `path` style, and `<bucket>.<server>` in `virtual` style. The connector rule
 * uses it too, which does not let them reach the installation's store (ADR 0121): that way both
 * look at the same server.
 */
export function s3RequestHost(
  options: Pick<S3FileStoreOptions, "endpoint" | "bucket" | "urlStyle">,
): string {
  const endpoint = new URL(options.endpoint);
  return (options.urlStyle ?? "path") === "virtual"
    ? `${options.bucket}.${endpoint.host}`
    : endpoint.host;
}

export function createS3FileStore(options: S3FileStoreOptions): FileStore {
  const endpoint = new URL(options.endpoint);
  const style = options.urlStyle ?? "path";
  const timeoutMs = options.timeoutMs ?? 30_000;
  const now = options.now ?? (() => new Date());
  const doFetch = options.fetch ?? fetch;
  const credentials = {
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    region: options.region,
    service: "s3",
  };
  const bucketPath = `/${encodeRfc3986(options.bucket)}`;
  const host = s3RequestHost(options);

  const objectPath = (key: string) => {
    const path = key.split("/").map(encodeRfc3986).join("/");
    return style === "virtual" ? `/${path}` : `${bucketPath}/${path}`;
  };
  const listPath = style === "virtual" ? "/" : bucketPath;

  async function send(
    method: string,
    path: string,
    query: Record<string, string> = {},
    body?: Uint8Array,
  ): Promise<S3Response> {
    const payloadHash = sha256Hex(body ?? new Uint8Array());
    const amzDate = toAmzDate(now());
    const signed: RequestToSign = {
      method,
      path,
      query,
      headers: { host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate },
      payloadHash,
      amzDate,
    };
    // The query travels encoded the same as it was signed.
    const search = canonicalQuery(query);
    const url = `${endpoint.protocol}//${host}${path}${search ? `?${search}` : ""}`;
    const init: RequestInit = {
      method,
      headers: {
        authorization: authorizationHeader(signed, credentials),
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate,
      },
      signal: AbortSignal.timeout(timeoutMs),
      // Without following redirects: one to `http://` would carry the content unencrypted. The 3xx
      // response arrives as is and is a store failure.
      redirect: "manual",
    };
    if (body !== undefined) {
      // `fetch` asks for bytes over a plain ArrayBuffer; they are only copied if they come from
      // another type.
      init.body =
        body.buffer instanceof ArrayBuffer
          ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
          : new Uint8Array(body);
    }
    const response = await doFetch(url, init);
    return { status: response.status, body: new Uint8Array(await response.arrayBuffer()) };
  }

  const storageCode = (response: S3Response) =>
    tag(new TextDecoder().decode(response.body), "Code") ?? "unknown";

  function fail(action: string, response: S3Response): AppError {
    const code = storageCode(response);
    return new AppError("internal", `File storage ${action} failed: ${response.status} ${code}`, {
      details: { status: response.status, storageCode: code },
    });
  }

  /**
   * A 404 says the file does not exist, unless what is missing is the bucket: that is a badly
   * configured installation and has to be seen as an error, not as "there is no file".
   */
  const isMissingFile = (response: S3Response) =>
    response.status === 404 && storageCode(response) !== "NoSuchBucket";

  return {
    async put(key, body) {
      assertFileKey(key);
      const response = await send("PUT", objectPath(key), {}, body);
      if (response.status !== 200) throw fail("put", response);
    },

    async get(key) {
      assertFileKey(key);
      const response = await send("GET", objectPath(key));
      if (isMissingFile(response)) return undefined;
      if (response.status !== 200) throw fail("get", response);
      return response.body;
    },

    async delete(key) {
      assertFileKey(key);
      const response = await send("DELETE", objectPath(key));
      if (response.status !== 204 && response.status !== 200 && !isMissingFile(response)) {
        throw fail("delete", response);
      }
    },

    async list(folder) {
      const prefix = assertFolder(folder);
      const out: FileInfo[] = [];
      let token: string | undefined;
      do {
        const query: Record<string, string> = { "list-type": "2", prefix };
        if (token !== undefined) query["continuation-token"] = token;
        const response = await send("GET", listPath, query);
        if (response.status !== 200) throw fail("list", response);
        const page = parseListPage(new TextDecoder().decode(response.body));
        out.push(...page.items);
        token = page.nextToken;
      } while (token !== undefined);
      return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    },
  };
}
