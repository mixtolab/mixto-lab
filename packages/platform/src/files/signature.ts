/**
 * Request signing of the S3 protocol (version 4 of its signature scheme), written here so as not to
 * load a provider's complete client. It only covers what the file store uses: requests with the
 * whole body in memory and its fingerprint in the header.
 *
 * The fixed names (`AWS4-HMAC-SHA256`, `aws4_request`, the `x-amz-*` headers) are part of the
 * protocol, which many different services speak; they do not name any in particular.
 */
import { createHash, createHmac } from "node:crypto";

export interface SigningCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
}

export interface RequestToSign {
  method: string;
  /** Already encoded path, as it travels in the request. */
  path: string;
  /** Unencoded parameters. */
  query: Readonly<Record<string, string>>;
  /** Headers that are signed, including `host`. */
  headers: Readonly<Record<string, string>>;
  payloadHash: string;
  /** Date in the form `20300101T000000Z`. */
  amzDate: string;
}

export const ALGORITHM = "AWS4-HMAC-SHA256";

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/** Encodes as the protocol asks: everything but letters, digits and `-._~`. */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Protocol date from a time: `20300101T000000Z`. */
export function toAmzDate(at: Date): string {
  return at
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

export function canonicalQuery(query: Readonly<Record<string, string>>): string {
  return Object.entries(query)
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

export function canonicalRequest(request: RequestToSign): {
  text: string;
  signedHeaders: string;
} {
  const headers = Object.entries(request.headers)
    .map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signedHeaders = headers.map(([k]) => k).join(";");
  const text = [
    request.method.toUpperCase(),
    request.path,
    canonicalQuery(request.query),
    headers.map(([k, v]) => `${k}:${v}\n`).join(""),
    signedHeaders,
    request.payloadHash,
  ].join("\n");
  return { text, signedHeaders };
}

export function signingKey(
  secretAccessKey: string,
  date: string,
  region: string,
  service: string,
): Buffer {
  const kDate = hmac(`AWS4${secretAccessKey}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

/** Returns the value of the `authorization` header for the request. */
export function authorizationHeader(
  request: RequestToSign,
  credentials: SigningCredentials,
): string {
  const date = request.amzDate.slice(0, 8);
  const scope = `${date}/${credentials.region}/${credentials.service}/aws4_request`;
  const { text, signedHeaders } = canonicalRequest(request);
  const stringToSign = [ALGORITHM, request.amzDate, scope, sha256Hex(text)].join("\n");
  const key = signingKey(
    credentials.secretAccessKey,
    date,
    credentials.region,
    credentials.service,
  );
  const signature = createHmac("sha256", key).update(stringToSign, "utf8").digest("hex");
  return `${ALGORITHM} Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}
