/**
 * The numbers of a formula (ADR 0228, point 4). An integer or a decimal is an exact fraction of big
 * integers: adding, subtracting and multiplying loses nothing, and a division between totals is
 * rounded only once, on delivering it. An approximate (`float`) is a JavaScript number.
 */
import { AppError } from "../errors";
import {
  AVERAGE_EXTRA_DECIMALS,
  finite,
  formatExact,
  pow10,
  quotientExact,
  integerValue as writtenInteger,
} from "../exact";

export { finite, pow10 };

/** `n / d`, with `d` greater than zero. */
export interface Exact {
  readonly n: bigint;
  readonly d: bigint;
  /** The decimals of where it came from. Without a division in between, `d` is `10 ** scale`. */
  readonly scale: number;
}
export type FormulaNumber = Exact | number;

/**
 * Digits that each part of a fraction can have (ADR 0228, point 4.6). No real data comes close;
 * without a cap, a formula that multiplies huge numbers many times would tie up the process.
 */
export const FORMULA_MAX_DIGITS = 1_000;
/** Digits of an approximate that are taken as good when rounding it. */
const FLOAT_DIGITS = 15;
const absolute = (value: bigint): bigint => (value < 0n ? -value : value);

function bounded(value: Exact): Exact {
  if (value.d > LIMIT || value.n > LIMIT || value.n < -LIMIT) {
    throw new AppError("validation_failed", "A number in the formula is too large to be exact", {
      details: { reason: "number_too_large" },
    });
  }
  return value;
}
const LIMIT = 10n ** BigInt(FORMULA_MAX_DIGITS);

const EXACT_TEXT = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * An integer or decimal as it travels (`packages/connectors`, `values.ts`), or `null` if it is not
 * one.
 */
export function exactOf(value: unknown): Exact | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? { n: BigInt(value), d: 1n, scale: 0 } : null;
  }
  const match = typeof value === "string" ? EXACT_TEXT.exec(value) : null;
  if (!match) return null;
  const fraction = match[3] ?? "";
  return {
    n: BigInt(`${match[1]}${match[2]}${fraction}`),
    d: pow10(fraction.length),
    scale: fraction.length,
  };
}

export const isExact = (value: FormulaNumber): value is Exact => typeof value !== "number";

/** The closest approximate. `null` if it does not fit. */
export function toFloat(value: FormulaNumber): number | null {
  if (!isExact(value)) return finite(value);
  return quotientExact({ coefficient: value.n, scale: 0 }, { coefficient: value.d, scale: 0 });
}

export function add(a: Exact, b: Exact): Exact {
  const scale = Math.max(a.scale, b.scale);
  if (a.d === b.d) return bounded({ n: a.n + b.n, d: a.d, scale });
  // Between undivided decimals, the larger scale is enough: that way the denominator does not grow.
  const [small, large] = a.d < b.d ? [a, b] : [b, a];
  if (large.d % small.d === 0n) {
    return bounded({ n: small.n * (large.d / small.d) + large.n, d: large.d, scale });
  }
  return bounded({ n: a.n * b.d + b.n * a.d, d: a.d * b.d, scale });
}
export const negate = (a: Exact): Exact => ({ n: -a.n, d: a.d, scale: a.scale });
export const multiply = (a: Exact, b: Exact): Exact =>
  bounded({ n: a.n * b.n, d: a.d * b.d, scale: a.scale + b.scale });
/** `a / b`, or `null` if `b` is zero. */
export function divide(a: Exact, b: Exact): Exact | null {
  if (b.n === 0n) return null;
  const sign = b.n < 0n ? -1n : 1n;
  return bounded({ n: a.n * b.d * sign, d: a.d * b.n * sign, scale: Math.max(a.scale, b.scale) });
}
export function compare(a: Exact, b: Exact): number {
  const left = a.d === b.d ? a.n : a.n * b.d;
  const right = a.d === b.d ? b.n : b.n * a.d;
  return left < right ? -1 : left > right ? 1 : 0;
}

export type Rounding = "nearest" | "down" | "up";

/**
 * With `places` decimals (negative: to tens, hundreds). `nearest` moves the half away from zero;
 * `down` and `up` go to the lower and the higher, also in negatives.
 */
export function round(value: Exact, places: number, how: Rounding = "nearest"): Exact {
  const up = places >= 0 ? pow10(places) : 1n;
  const down = places >= 0 ? 1n : pow10(-places);
  const n = value.n * up;
  const d = value.d * down;
  let whole: bigint;
  if (how === "nearest") {
    const magnitude = (2n * absolute(n) + d) / (2n * d);
    whole = n < 0n ? -magnitude : magnitude;
  } else {
    whole = n / d;
    // Integer division cuts towards zero.
    if (n % d !== 0n) {
      if (how === "down" && n < 0n) whole -= 1n;
      if (how === "up" && n > 0n) whole += 1n;
    }
  }
  return { n: whole * down, d: up, scale: Math.max(0, places) };
}

/**
 * An approximate written with its 15 digits. A tie goes to the even digit, which is how every source
 * writes it (`%.15g`); JavaScript moves it away from zero. There is only a tie if the number is
 * exactly one of 16 digits ending in 5.
 */
function fifteen(value: number): string {
  const text = value.toExponential(FLOAT_DIGITS - 1);
  const longer = value.toExponential(FLOAT_DIGITS);
  const end = longer.indexOf("e");
  if (longer[end - 1] !== "5" || Number(longer) !== value) return text;
  // The real decimals of the number: if there is something after the 5, it is not a tie.
  if (/[1-9]/.test(value.toExponential(100).slice(end, -(longer.length - end)))) return text;
  const at = text.indexOf("e") - 1;
  const last = Number(text[at]);
  return last % 2 === 0 ? text : `${text.slice(0, at)}${last - 1}${text.slice(at + 1)}`;
}

/** An approximate taken by its 15 digits: `2.675` is 2.675 and not 2.67499999999999982. */
export function exactOfFloat(value: number): Exact {
  const [mantissa = "0", exponent = "0"] = fifteen(value).split("e");
  const digitsOnly = BigInt(mantissa.replace(".", ""));
  const scale = FLOAT_DIGITS - 1 - Number(exponent);
  return scale >= 0
    ? { n: digitsOnly, d: pow10(scale), scale }
    : { n: digitsOnly * pow10(-scale), d: 1n, scale: 0 };
}

/** An approximate with only its 15 digits. */
const shortFloat = (value: number): number => Number(fifteen(value));

/**
 * Less, equal or greater. An approximate is compared by its 15 digits, just as when rounding it:
 * that way `0.3 / 0.1 = 3` holds per row, which is approximate, and between totals, which is exact.
 */
export function compareNumbers(a: FormulaNumber, b: FormulaNumber): number {
  if (typeof a === "number" && typeof b === "number") {
    if (a === b) return 0;
    const [x, y] = [shortFloat(a), shortFloat(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return compare(isExact(a) ? a : exactOfFloat(a), isExact(b) ? b : exactOfFloat(b));
}

/** An integer as it travels: a number if it fits exactly; if not, text. */
export const integerValue = (value: Exact): number | string => writtenInteger(value.n / value.d);

/**
 * A decimal as it travels, in text. What does not terminate is written with twelve decimals more
 * than the data it came from, without spare zeros: the same as an average today (ADR 0160).
 */
export function decimalValue(value: Exact): string {
  const exact = pow10(value.scale);
  if (exact % value.d === 0n) {
    return formatExact({ coefficient: value.n * (exact / value.d), scale: value.scale });
  }
  let scale = value.scale + AVERAGE_EXTRA_DECIMALS;
  let { n } = round(value, scale);
  while (scale > value.scale && n % 10n === 0n) {
    n /= 10n;
    scale -= 1;
  }
  return formatExact({ coefficient: n, scale });
}
