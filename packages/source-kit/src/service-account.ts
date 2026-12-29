/**
 * The credential: the JSON file of a service account. With its key a request is signed that the
 * source exchanges for a short-lived access token (one hour).
 *
 * Nothing here writes the content of the file or of the key in an error: the errors of reading JSON
 * and keys repeat what was given to them, so they are discarded and a fixed message comes out,
 * without cause.
 */
import { createPrivateKey, createSign, type KeyObject } from "node:crypto";
import { SourceError } from "@mixto/connectors";

export interface ServiceAccountKey {
  readonly clientEmail: string;
  readonly privateKey: KeyObject;
  /** The text of the key, to remove it from any message. */
  readonly privateKeyText: string;
  readonly privateKeyId: string | undefined;
  /** The project of the account, for when the connection does not say which to use. */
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

/** Reads the credential file. Throws a `configuration` class error without repeating anything. */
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

/** How long the signed request and the token asked with it last, in seconds. */
export const ASSERTION_LIFETIME_SECONDS = 3600;

/**
 * The signed request (JWT, RS256) that is exchanged for an access token. `audience` is the address
 * where it is exchanged: the access token one of the connection.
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
