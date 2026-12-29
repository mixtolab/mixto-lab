/**
 * How a password is compared with the list of common ones and with the context words (ADR 0096).
 * The rules (`./password-rules`) and the list generator (`./generate-common-passwords`) use it:
 * both ends have to normalize the same, or the list would not find what it keeps.
 */
import { createHash } from "node:crypto";

/**
 * The form in which it is compared: without accents or keyboard differences (NFKD, without the
 * marks) and in lowercase. "Contraseña" and "CONTRASENA" give the same.
 */
export function comparisonKey(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * What is left after taking the numbers and symbols off the ends: `"!!clave2026"` gives `"clave"`.
 * It is how a common password is padded to reach the minimum length.
 */
export function letterCore(key: string): string {
  return key.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
}

/** Length of the fingerprint the list keeps: 64 bits, in hex. */
export const LIST_HASH_HEX = 16;

/**
 * The fingerprint the list keeps each password with: SHA-256 of its comparing form, trimmed. The
 * list keeps fingerprints and not the text (see ADR 0096).
 */
export function listHash(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex").slice(0, LIST_HASH_HEX);
}
