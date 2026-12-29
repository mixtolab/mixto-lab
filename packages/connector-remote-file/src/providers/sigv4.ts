/**
 * The signature of a request to an object store with the S3 interface: version 4 of the signature
 * (SigV4), as its public documentation describes it, written with `node:crypto`. The provider's SDK
 * is not used: it opens its own connections and would skip the network gateway (ADR 0025).
 *
 * It is security code: `sigv4.test.ts` tests it against the published examples (those of the store
 * documentation and the public test set of the signature), not only against the fake source. What
 * signs a request comes out of the secret key, which never travels: only the signature travels,
 * which is good for that request and that moment.
 *
 * Rules, as an object store asks for them:
 * - The path goes encoded only once (each part with `encodePart`) and without normalizing: `//` are
 *   not joined and `..` are not resolved. The caller already does not let those parts through.
 * - The parameters are encoded the same way and ordered by name and then by value.
 * - The signed headers go in lowercase, ordered, with their value without spaces at the edges and
 *   with the consecutive spaces inside reduced to one.
 */
import { createHash, createHmac } from "node:crypto";
import { encodePart } from "../paths";

export const ALGORITHM = "AWS4-HMAC-SHA256";
/** The fingerprint of an empty body: that of every `GET` or `HEAD` request. */
export const EMPTY_PAYLOAD_HASH =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export interface SigningKey {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** That of a temporary credential. It travels as `x-amz-security-token` and is signed. */
  readonly sessionToken?: string;
}

export interface SigningRequest {
  readonly method: string;
  /** The path, already encoded (`/bucket/folder/file.csv`). */
  readonly canonicalUri: string;
  /** The parameters, unencoded. */
  readonly query: readonly (readonly [string, string])[];
  /** The headers that are signed, with `host`. The name in any case. */
  readonly headers: Readonly<Record<string, string>>;
  /** The body fingerprint: `EMPTY_PAYLOAD_HASH` for a `GET`. */
  readonly payloadHash: string;
  readonly region: string;
  readonly service: string;
  readonly time: Date;
}

export interface Signed {
  /**
   * The headers that have to be sent besides: the date, the signature and the temporary credential.
   */
  readonly headers: Readonly<Record<string, string>>;
  readonly canonicalRequest: string;
  readonly stringToSign: string;
  readonly signature: string;
}

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const hmac = (key: Buffer | string, text: string): Buffer =>
  createHmac("sha256", key).update(text, "utf8").digest();

/** `AAAAMMDDTHHMMSSZ`, in UTC: the signature does not depend on the machine's zone. */
export function amzDate(time: Date): string {
  return time
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** Encodes a path part by part, without touching the `/`. */
export function encodePath(path: string): string {
  return path.split("/").map(encodePart).join("/");
}

/** The parameters encoded and ordered, as version 4 signs them. */
export function canonicalQuery(query: readonly (readonly [string, string])[]): string {
  return query
    .map(([key, value]) => [encodePart(key), encodePart(value)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
}

function canonicalHeaderValue(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/** Signs a request and returns the headers that have to be added to it. */
export function signRequest(request: SigningRequest, key: SigningKey): Signed {
  const date = amzDate(request.time);
  const day = date.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    headers[name.toLowerCase()] = canonicalHeaderValue(value);
  }
  headers["x-amz-date"] = date;
  if (key.sessionToken !== undefined) headers["x-amz-security-token"] = key.sessionToken;
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(";");
  const canonicalRequest = [
    request.method,
    request.canonicalUri,
    canonicalQuery(request.query),
    ...names.map((name) => `${name}:${headers[name]}`),
    "",
    signedHeaders,
    request.payloadHash,
  ].join("\n");
  const scope = `${day}/${request.region}/${request.service}/aws4_request`;
  const stringToSign = [ALGORITHM, date, scope, sha256Hex(canonicalRequest)].join("\n");
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${key.secretAccessKey}`, day), request.region), request.service),
    "aws4_request",
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");
  return {
    headers: {
      "x-amz-date": date,
      ...(key.sessionToken === undefined ? {} : { "x-amz-security-token": key.sessionToken }),
      authorization: `${ALGORITHM} Credential=${key.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    canonicalRequest,
    stringToSign,
    signature,
  };
}
