/**
 * Para las pruebas que buscan un secreto filtrado: junta todo el texto que trae un valor y dice
 * en cuáles aparece un secreto.
 *
 * Mira de dos maneras, a propósito distintas:
 * - con las formas que busca `secretRedactor` (escrito para una dirección, dentro de un JSON);
 * - y por su cuenta, buscando cualquier trozo corrido del secreto tal cual. Así una forma que
 *   el ocultador no conoce (un secreto tapado a medias, cortado, recortado) igual se nota: si
 *   la prueba mirara solo con el ocultador, no vería lo mismo que al ocultador se le escapa.
 */
import { secretRedactor } from "../redaction";

/** Largo de los trozos de un secreto que se buscan sueltos. Uno más corto se busca entero. */
export const LEAK_FRAGMENT_LENGTH = 8;

/** Si el texto trae un trozo corrido de alguno de los secretos. */
function hasFragment(text: string, secrets: readonly string[]): boolean {
  for (const secret of secrets) {
    if (secret === "") continue;
    const size = Math.min(LEAK_FRAGMENT_LENGTH, secret.length);
    for (let at = 0; at + size <= secret.length; at += 1) {
      if (text.includes(secret.slice(at, at + size))) return true;
    }
  }
  return false;
}

/**
 * Todo el texto de un valor, a cualquier profundidad: textos, claves, y de un error su nombre,
 * mensaje, traza, causa y propiedades propias (el mensaje de la fuente, los detalles).
 */
export function textsIn(
  value: unknown,
  out: string[] = [],
  depth = 0,
  seen = new WeakSet(),
): string[] {
  if (typeof value === "string") {
    out.push(value);
    return out;
  }
  if (value === null || typeof value !== "object" || depth > 12 || seen.has(value)) return out;
  seen.add(value);
  if (value instanceof Error) {
    out.push(value.name, value.message, value.stack ?? "");
    textsIn(value.cause, out, depth + 1, seen);
  }
  const entries: [unknown, unknown][] =
    value instanceof Map
      ? [...value.entries()]
      : value instanceof Set
        ? [...value].map((item) => [undefined, item])
        : Object.entries(value);
  for (const [key, inner] of entries) {
    if (typeof key === "string") out.push(key);
    textsIn(inner, out, depth + 1, seen);
  }
  return out;
}

/**
 * Los textos de un valor que traen alguno de los secretos, entero en cualquiera de sus formas o
 * un trozo suyo. Vacío si no se filtró nada.
 */
export function leaksIn(value: unknown, secrets: readonly string[]): string[] {
  const redactor = secretRedactor(secrets);
  return textsIn(value).filter((text) => redactor.finds(text) || hasFragment(text, secrets));
}
