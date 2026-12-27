/**
 * La firma de una petición a un almacén de objetos con la interfaz S3: la versión 4 de la firma
 * (SigV4), tal como la describe su documentación pública, escrita con `node:crypto`. No se usa el
 * SDK del proveedor: abre sus propias conexiones y se saltaría la puerta a la red (ADR 0025).
 *
 * Es código de seguridad: lo prueba `sigv4.test.ts` contra los ejemplos publicados (los de la
 * documentación del almacén y el juego de pruebas público de la firma), no solo contra la fuente
 * simulada. Lo que firma una petición sale de la llave secreta, que nunca viaja: viaja solo la
 * firma, que vale para esa petición y ese momento.
 *
 * Reglas, como las pide un almacén de objetos:
 * - La ruta va codificada una sola vez (cada parte con `encodePart`) y sin normalizar: no se
 *   juntan `//` ni se resuelven `..`. Quien llama ya no deja pasar esas partes.
 * - Los parámetros se codifican igual y se ordenan por nombre y después por valor.
 * - Las cabeceras firmadas van en minúscula, ordenadas, con su valor sin espacios en los bordes y
 *   con los espacios seguidos dentro reducidos a uno.
 */
import { createHash, createHmac } from "node:crypto";
import { encodePart } from "../paths";

export const ALGORITHM = "AWS4-HMAC-SHA256";
/** La huella de un cuerpo vacío: la de toda petición `GET` o `HEAD`. */
export const EMPTY_PAYLOAD_HASH =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export interface SigningKey {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** La de una credencial temporal. Viaja como `x-amz-security-token` y se firma. */
  readonly sessionToken?: string;
}

export interface SigningRequest {
  readonly method: string;
  /** La ruta, ya codificada (`/contenedor/carpeta/archivo.csv`). */
  readonly canonicalUri: string;
  /** Los parámetros, sin codificar. */
  readonly query: readonly (readonly [string, string])[];
  /** Las cabeceras que se firman, con `host`. El nombre en cualquier caja. */
  readonly headers: Readonly<Record<string, string>>;
  /** La huella del cuerpo: `EMPTY_PAYLOAD_HASH` para un `GET`. */
  readonly payloadHash: string;
  readonly region: string;
  readonly service: string;
  readonly time: Date;
}

export interface Signed {
  /** Las cabeceras que hay que mandar además: la fecha, la firma y la credencial temporal. */
  readonly headers: Readonly<Record<string, string>>;
  readonly canonicalRequest: string;
  readonly stringToSign: string;
  readonly signature: string;
}

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const hmac = (key: Buffer | string, text: string): Buffer =>
  createHmac("sha256", key).update(text, "utf8").digest();

/** `AAAAMMDDTHHMMSSZ`, en UTC: la firma no depende de la zona de la máquina. */
export function amzDate(time: Date): string {
  return time
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** Codifica una ruta parte por parte, sin tocar las `/`. */
export function encodePath(path: string): string {
  return path.split("/").map(encodePart).join("/");
}

/** Los parámetros codificados y ordenados, como los firma la versión 4. */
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

/** Firma una petición y devuelve las cabeceras que hay que sumarle. */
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
