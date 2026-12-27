/**
 * Firma de peticiones del protocolo S3 (versión 4 de su esquema de firma), escrita aquí para no
 * cargar un cliente completo de un proveedor. Solo cubre lo que usa el almacén de archivos:
 * peticiones con el cuerpo completo en memoria y su huella en la cabecera.
 *
 * Los nombres fijos (`AWS4-HMAC-SHA256`, `aws4_request`, las cabeceras `x-amz-*`) son parte
 * del protocolo, que hablan muchos servicios distintos; no nombran a ninguno en particular.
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
  /** Ruta ya codificada, tal como viaja en la petición. */
  path: string;
  /** Parámetros sin codificar. */
  query: Readonly<Record<string, string>>;
  /** Cabeceras que se firman, incluida `host`. */
  headers: Readonly<Record<string, string>>;
  payloadHash: string;
  /** Fecha en forma `20300101T000000Z`. */
  amzDate: string;
}

export const ALGORITHM = "AWS4-HMAC-SHA256";

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/** Codifica como pide el protocolo: todo menos letras, dígitos y `-._~`. */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Fecha del protocolo a partir de una hora: `20300101T000000Z`. */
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

/** Devuelve el valor de la cabecera `authorization` para la petición. */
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
