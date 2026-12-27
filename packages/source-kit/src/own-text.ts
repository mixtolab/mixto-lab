/**
 * Un texto que no retiene el trozo del que salió (ADR 0181).
 *
 * V8 guarda un texto cortado de otro (`slice`, `substring`, `trim`) de 13 caracteres o más como una
 * vista del texto grande, no como una copia: mientras viva el pedazo, vive el trozo entero. Un
 * lector que corta sus celdas de trozos de 64 KB deja que cada celda retenga los 64 KB, y la cuenta
 * de memoria de las formas (`resultMemoryBytes`, ADR 0175), que pesa cada texto como propio, queda
 * muy por debajo de lo que el proceso tiene.
 *
 * Aquí se copia con `JSON.parse(JSON.stringify(...))`: de lo medido (ADR 0181) es lo más barato que
 * da una copia exacta de cualquier texto, también de uno con mitades de pares sueltas, y conserva
 * la representación de un byte por letra del texto latino (`Buffer` por `utf8` cambia una mitad de
 * par suelta por `U+FFFD`, y por `utf16le` pasa todo a dos bytes por letra).
 */

/**
 * Desde este largo V8 corta un texto como vista. Más corto, siempre es una copia y no hace falta
 * copiarlo otra vez. Si V8 cambiara el número, lo que pasa es que un texto de unos pocos caracteres
 * retiene su trozo: lo vigila `own-text.test.ts`.
 */
export const SLICED_MIN_CHARS = 13;

/** Una copia de `text` que no depende de ningún otro texto. */
export function ownText(text: string): string {
  if (text.length < SLICED_MIN_CHARS) return text;
  const copy: unknown = JSON.parse(JSON.stringify(text));
  // `JSON.parse` de un texto entre comillas siempre da un texto; si no, se deja el original.
  return typeof copy === "string" ? copy : text;
}
