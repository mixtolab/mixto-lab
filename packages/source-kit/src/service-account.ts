/**
 * La credencial: el archivo JSON de una cuenta de servicio. Con su llave se firma un pedido que
 * la fuente cambia por una ficha de acceso de corta vida (una hora).
 *
 * Nada de lo que hay aquí escribe el contenido del archivo ni de la llave en un error: los
 * errores de lectura de JSON y de llaves repiten lo que se les dio, así que se descartan y sale
 * un mensaje fijo, sin causa.
 */
import { createPrivateKey, createSign, type KeyObject } from "node:crypto";
import { SourceError } from "@mixto/connectors";

export interface ServiceAccountKey {
  readonly clientEmail: string;
  readonly privateKey: KeyObject;
  /** El texto de la llave, para quitarlo de cualquier mensaje. */
  readonly privateKeyText: string;
  readonly privateKeyId: string | undefined;
  /** El proyecto de la cuenta, para cuando la conexión no dice cuál usar. */
  readonly projectId: string | undefined;
}

function invalidKey(): SourceError {
  return new SourceError(
    "configuration",
    "The credentials file is not a valid service account key",
  );
}

function textOf(record: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** Lee el archivo de la credencial. Lanza un error de clase `configuration` sin repetir nada. */
export function parseCredentials(text: string): ServiceAccountKey {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalidKey();
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw invalidKey();
  const record = parsed as Readonly<Record<string, unknown>>;
  const clientEmail = textOf(record, "client_email");
  const privateKeyText = textOf(record, "private_key");
  if (clientEmail === undefined || privateKeyText === undefined) throw invalidKey();
  if (record.type !== undefined && record.type !== "service_account") throw invalidKey();
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(privateKeyText);
  } catch {
    throw invalidKey();
  }
  return {
    clientEmail,
    privateKey,
    privateKeyText,
    privateKeyId: textOf(record, "private_key_id"),
    projectId: textOf(record, "project_id"),
  };
}

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/** Cuánto dura el pedido firmado y la ficha que se pide con él, en segundos. */
export const ASSERTION_LIFETIME_SECONDS = 3600;

/**
 * El pedido firmado (JWT, RS256) que se cambia por una ficha de acceso. `audience` es la
 * dirección donde se cambia: la ficha de acceso de la conexión.
 */
export function signAssertion(
  key: ServiceAccountKey,
  options: { readonly audience: string; readonly scope: string; readonly nowSeconds: number },
): string {
  const header = {
    alg: "RS256",
    typ: "JWT",
    ...(key.privateKeyId === undefined ? {} : { kid: key.privateKeyId }),
  };
  const claims = {
    iss: key.clientEmail,
    scope: options.scope,
    aud: options.audience,
    iat: options.nowSeconds,
    exp: options.nowSeconds + ASSERTION_LIFETIME_SECONDS,
  };
  const body = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`;
  try {
    const signature = createSign("RSA-SHA256").update(body).sign(key.privateKey);
    return `${body}.${base64Url(signature)}`;
  } catch {
    throw invalidKey();
  }
}
