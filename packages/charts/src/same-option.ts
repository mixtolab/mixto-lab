/**
 * Giving the same data again does not redraw. The library builds the chart from scratch with each
 * new option, and with that the open tooltip and what the person chose in the legend go away. A
 * screen that is asked for again builds the same option again (ADR 0142).
 */

function isPlain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

/**
 * A copy of the option as it is now, to compare with the one that arrives later: whoever changes
 * their object inside and gives it again also redraws. Functions and what is not a simple object
 * stay by reference.
 */
export function snapshot(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snapshot);
  if (!isPlain(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, snapshot(inner)]));
}

/**
 * Whether the two say the same. When in doubt, no: a new function or an object of another class (a
 * date, a typed array) counts as a change, which at most redraws too much.
 */
export function sameOption(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameOption(v, b[i]));
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameOption(a[key], b[key]))
  );
}
