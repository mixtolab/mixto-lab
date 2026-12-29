/**
 * The password of a Postgres role, already turned into its SCRAM-SHA-256 verifier before sending
 * it.
 *
 * That way the password never travels in the text of `CREATE ROLE` or `ALTER ROLE`, which the
 * server may note in its own log: the verifier travels, which is the same thing the server stores
 * and is no good for signing in. It is what Postgres tools do when changing a password.
 *
 * Format (RFC 5802 and 7677, as Postgres stores it):
 * `SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>`, all in base64.
 */
import { createHash, createHmac, pbkdf2Sync } from "node:crypto";

/** The iterations Postgres uses by default. */
export const SCRAM_ITERATIONS = 4096;

/**
 * The verifier of a password. The password has to be printable ASCII: that way the text preparation
 * SCRAM asks for does not change it, and the password one signs in with is exactly this one.
 */
export function scramVerifier(
  password: string,
  salt: Uint8Array,
  iterations: number = SCRAM_ITERATIONS,
): string {
  if (!/^[\x21-\x7e]+$/.test(password)) {
    throw new Error("A role password must be printable ASCII");
  }
  if (salt.length < 16) throw new Error("A SCRAM salt must have at least 16 bytes");
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  return `SCRAM-SHA-256$${iterations}:${b64(salt)}$${b64(storedKey)}:${b64(serverKey)}`;
}
