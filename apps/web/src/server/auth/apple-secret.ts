/**
 * The secret Mixto Lab presents to Apple (ADR 0383). Apple does not give one: it gives a key, and with
 * it a token that lasts at most six months has to be signed. What is kept is the key, sealed, and the
 * token is signed each time and lasts minutes: nothing expires and nobody has to renew it.
 */
import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import { APPLE_ISSUER } from "./provider-kinds";

const SECRET_TTL_SECONDS = 5 * 60;

export interface AppleClient {
  /** The identifier of the Services ID. */
  clientId: string;
  teamId: string;
  keyId: string;
  /** What is inside the `.p8` file. */
  privateKey: string;
}

/** The key of a `.p8` file, or null if that is not one: Apple signs with the P-256 curve. */
export function readAppleKey(text: string): KeyObject | null {
  try {
    const key = createPrivateKey(text.trim());
    return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1"
      ? key
      : null;
  } catch {
    return null;
  }
}

const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function signAppleSecret(client: AppleClient, now = new Date()): string {
  const key = readAppleKey(client.privateKey);
  // The error does not carry the key nor what it says.
  if (key === null) throw new Error("the key of Apple cannot be read");
  const issuedAt = Math.floor(now.getTime() / 1000);
  const body = `${encoded({ alg: "ES256", kid: client.keyId })}.${encoded({
    iss: client.teamId,
    iat: issuedAt,
    exp: issuedAt + SECRET_TTL_SECONDS,
    aud: APPLE_ISSUER,
    sub: client.clientId,
  })}`;
  const signature = sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" });
  return `${body}.${signature.toString("base64url")}`;
}
