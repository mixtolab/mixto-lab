/**
 * A text that does not retain the chunk it came from (ADR 0181).
 *
 * V8 keeps a text cut from another (`slice`, `substring`, `trim`) of 13 characters or more as a
 * view of the large text, not as a copy: while the piece lives, the whole chunk lives. A reader
 * that cuts its cells from 64 KB chunks lets each cell retain the 64 KB, and the memory count of
 * shapes (`resultMemoryBytes`, ADR 0175), which weighs each text as its own, stays far below what
 * the process has.
 *
 * Here it is copied with `JSON.parse(JSON.stringify(...))`: of what was measured (ADR 0181) it is
 * the cheapest that gives an exact copy of any text, also one with loose halves of pairs, and keeps
 * the one-byte-per-letter representation of Latin text (`Buffer` through `utf8` changes a loose
 * half of a pair to `U+FFFD`, and through `utf16le` moves everything to two bytes per letter).
 */

/**
 * From this length V8 cuts a text as a view. Shorter, it is always a copy and there is no need to
 * copy it again. If V8 changed the number, what happens is that a text of a few characters retains
 * its chunk: `own-text.test.ts` watches it.
 */
export const SLICED_MIN_CHARS = 13;

/** A copy of `text` that does not depend on any other text. */
export function ownText(text: string): string {
  if (text.length < SLICED_MIN_CHARS) return text;
  const copy: unknown = JSON.parse(JSON.stringify(text));
  // `JSON.parse` of a quoted text always gives a text; if not, the original is left.
  return typeof copy === "string" ? copy : text;
}
