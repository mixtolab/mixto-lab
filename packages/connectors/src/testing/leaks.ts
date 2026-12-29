/**
 * For tests that look for a leaked secret: it gathers all the text a value brings and says in which
 * ones a secret appears.
 *
 * It looks in two ways, different on purpose:
 * - with the forms `secretRedactor` searches for (written for an address, inside a JSON);
 * - and on its own, looking for any contiguous piece of the secret as is. That way a form the
 *   redactor does not know (a secret half covered, cut, trimmed) is still noticed: if
 *   the test looked only with the redactor, it would not see the same that escapes the redactor.
 */
import { secretRedactor } from "../redaction";

/**
 * Length of the pieces of a secret searched for on their own. A shorter one is searched for whole.
 */
export const LEAK_FRAGMENT_LENGTH = 8;

/** Whether the text brings a contiguous piece of any of the secrets. */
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
 * All the text of a value, at any depth: texts, keys, and of an error its name, message, trace,
 * cause and own properties (the source message, the details).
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
 * The texts of a value that bring any of the secrets, whole in any of its forms or a piece of it.
 * Empty if nothing leaked.
 */
export function leaksIn(value: unknown, secrets: readonly string[]): string[] {
  const redactor = secretRedactor(secrets);
  return textsIn(value).filter((text) => redactor.finds(text) || hasFragment(text, secrets));
}
