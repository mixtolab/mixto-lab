/**
 * Cómo se compara una contraseña con la lista de las comunes y con las palabras del contexto
 * (ADR 0096). Lo usan las reglas (`./password-rules`) y el generador de la lista
 * (`./generate-common-passwords`): las dos puntas tienen que normalizar igual, o la lista no
 * encontraría lo que guarda.
 */
import { createHash } from "node:crypto";

/**
 * La forma en que se compara: sin tildes ni diferencias de teclado (NFKD, sin las marcas) y en
 * minúsculas. "Contraseña" y "CONTRASENA" dan lo mismo.
 */
export function comparisonKey(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * Lo que queda al sacar los números y símbolos de las puntas: `"!!clave2026"` da `"clave"`. Es
 * como se rellena una contraseña común para que llegue al largo mínimo.
 */
export function letterCore(key: string): string {
  return key.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
}

/** Largo de la huella que guarda la lista: 64 bits, en hex. */
export const LIST_HASH_HEX = 16;

/**
 * La huella con que la lista guarda cada contraseña: SHA-256 de su forma de comparar, recortado.
 * La lista guarda huellas y no el texto (ver el ADR 0096).
 */
export function listHash(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex").slice(0, LIST_HASH_HEX);
}
