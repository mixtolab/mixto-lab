/**
 * La clave de un rol de Postgres, ya convertida en su verificador SCRAM-SHA-256 antes de mandarla.
 *
 * Así la clave nunca viaja en el texto de `CREATE ROLE` ni de `ALTER ROLE`, que el servidor puede
 * anotar en su propio registro: viaja el verificador, que es lo mismo que el servidor guarda y no
 * sirve para entrar. Es lo que hacen las herramientas de Postgres al cambiar una clave.
 *
 * Formato (RFC 5802 y 7677, como lo guarda Postgres):
 * `SCRAM-SHA-256$<iteraciones>:<sal>$<StoredKey>:<ServerKey>`, todo en base64.
 */
import { createHash, createHmac, pbkdf2Sync } from "node:crypto";

/** Las iteraciones que usa Postgres por defecto. */
export const SCRAM_ITERATIONS = 4096;

/**
 * El verificador de una clave. La clave tiene que ser ASCII imprimible: así la preparación de
 * textos que pide SCRAM no la cambia, y la clave con que se entra es exactamente esta.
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
