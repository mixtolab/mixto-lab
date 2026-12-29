/**
 * The exact arithmetic of `integer` and `decimal` (ADR 0160 and 0228): a big integer and a scale.
 * Turning a decimal into a JavaScript number loses digits, and a sum of money has to give the same as
 * by hand. The shape engine and the formulas use it: that way an average, a division or a written
 * number do not depend on which of the two did it.
 */

/** The number `coefficient / 10^scale`. */
export interface Exact {
  readonly coefficient: bigint;
  readonly scale: number;
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export const pow10 = (exponent: number): bigint => 10n ** BigInt(exponent);

const atScale = (value: Exact, scale: number): bigint =>
  scale === value.scale ? value.coefficient : value.coefficient * pow10(scale - value.scale);

export function addExact(a: Exact, b: Exact): Exact {
  const scale = Math.max(a.scale, b.scale);
  return { coefficient: atScale(a, scale) + atScale(b, scale), scale };
}

export function compareExact(a: Exact, b: Exact): number {
  const scale = Math.max(a.scale, b.scale);
  const left = atScale(a, scale);
  const right = atScale(b, scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

export function formatExact({ coefficient, scale }: Exact): string {
  const negative = coefficient < 0n;
  const digits = (negative ? -coefficient : coefficient).toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const text = scale === 0 ? whole : `${whole}.${digits.slice(digits.length - scale)}`;
  return negative ? `-${text}` : text;
}

/** An integer the way `integer` travels: a number if it fits exactly; if not, text. */
export function integerValue(value: bigint): number | string {
  return value >= -MAX_SAFE && value <= MAX_SAFE ? Number(value) : value.toString();
}

/** The decimals that an average adds to those of its column before rounding. */
export const AVERAGE_EXTRA_DECIMALS = 12;

/**
 * The exact average: `sum / count`, with the column's decimals plus `AVERAGE_EXTRA_DECIMALS`,
 * rounding half away from zero (like Postgres), and without trailing zeros beyond the column's.
 */
export function averageExact(sum: Exact, count: number): Exact {
  const divisor = BigInt(count);
  let scale = sum.scale + AVERAGE_EXTRA_DECIMALS;
  const negative = sum.coefficient < 0n;
  const magnitude = (negative ? -sum.coefficient : sum.coefficient) * pow10(AVERAGE_EXTRA_DECIMALS);
  let quotient = magnitude / divisor;
  if ((magnitude % divisor) * 2n >= divisor) quotient += 1n;
  while (scale > sum.scale && quotient % 10n === 0n) {
    quotient /= 10n;
    scale -= 1;
  }
  return { coefficient: negative ? -quotient : quotient, scale };
}

/** Extra digits a quotient is computed with before turning it into the closest number. */
const QUOTIENT_DIGITS = 40;

/** The highest power of ten that a number stores exactly. */
const SAFE_POWER = 22;
/** Written as a number from their text, which rounds correctly: `10 ** n` does not guarantee it. */
const POWERS_OF_TEN = Array.from({ length: SAFE_POWER + 1 }, (_, n) => Number(`1e${n}`));

const digitsOf = (value: bigint): number => (value < 0n ? -value : value).toString().length;

/**
 * `a / b` as a number, computed over the integers and rounded only once: `0.3 / 0.1` gives 3, not
 * 2.9999999999999996. `null` if `b` is zero or the quotient does not fit in a number.
 */
export function quotientExact(a: Exact, b: Exact): number | null {
  if (b.coefficient === 0n) return null;
  const short = quotientOfSafe(a, b);
  if (short !== undefined) return short;
  const shift = QUOTIENT_DIGITS + Math.max(0, digitsOf(b.coefficient) - digitsOf(a.coefficient));
  const quotient = (a.coefficient * pow10(shift)) / b.coefficient;
  return finite(Number(`${quotient}e${b.scale - a.scale - shift}`));
}

/**
 * The same quotient without big integers, when they are not needed: if the numerator and the
 * denominator, already on the same scale, are integers that a number stores exactly, a single
 * division of numbers is the quotient rounded only once, just like above. `undefined` if that is
 * not the case.
 */
function quotientOfSafe(a: Exact, b: Exact): number | null | undefined {
  const limit = Number.MAX_SAFE_INTEGER;
  let numerator = Number(a.coefficient);
  let denominator = Number(b.coefficient);
  if (Math.abs(numerator) > limit || Math.abs(denominator) > limit) return undefined;
  // a / b = (ca / cb) · 10^(sb - sa): the scale moves to the side that needs it.
  const delta = b.scale - a.scale;
  const power = POWERS_OF_TEN[Math.abs(delta)];
  if (power === undefined) return undefined;
  if (delta > 0) numerator *= power;
  else if (delta < 0) denominator *= power;
  if (Math.abs(numerator) > limit || Math.abs(denominator) > limit) return undefined;
  return finite(numerator / denominator);
}

/** What `float` cannot represent arrives as null, just as from a source. */
export function finite(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  // A zero is written in only one way: without a sign.
  return value === 0 ? 0 : value;
}
