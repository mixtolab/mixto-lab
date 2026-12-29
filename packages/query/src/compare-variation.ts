/**
 * The value, the comparison value and the variation (ADR 0162). The variation is two numbers, the
 * difference and the ratio, and a status that says what can be shown. `Infinity` or `NaN` never
 * come out: what cannot be calculated is `null`, and the status says why.
 */
import type { CommonType, CommonValue } from "@mixto/connectors";
import {
  addExact,
  type Exact,
  finite,
  floatOf,
  formatExact,
  integerValue,
  parseExact,
  quotientExact,
} from "./shape-values";

export type VariationStatus =
  /** There is a difference and a ratio. */
  | "ok"
  /**
   * The comparison is zero: there is a difference, and the ratio is `null` (there is nothing to
   * divide by).
   */
  | "zero_base"
  /** There is no data in the comparison period (a gap, or it arrived null). */
  | "no_comparison"
  /** There is no current data and there is comparison data. */
  | "no_value"
  /** That date has nothing to be compared with: 31 March against February. */
  | "no_counterpart"
  /** The comparison number of that row cannot be calculated (a share in the rest). */
  | "not_comparable"
  /** One of the two columns arrives empty because of the viewer's permissions. */
  | "masked"
  /** The difference or the ratio do not fit in a number. */
  | "too_large";

export interface Variation {
  /** `value - comparison`, in the column type. */
  readonly delta: CommonValue;
  /** `(value - comparison) / |comparison|`: 0.25 is 25% more. */
  readonly ratio: number | null;
  readonly status: VariationStatus;
}

export interface ComparedValue {
  readonly value: CommonValue;
  readonly comparison: CommonValue;
  readonly variation: Variation;
}

export interface Side {
  readonly type: CommonType;
  readonly value: CommonValue;
}

const blank = (status: VariationStatus): Variation => ({ delta: null, ratio: null, status });

/** A comparison that is not calculated: it carries the current value and the reason. */
export const uncompared = (value: CommonValue, status: VariationStatus): ComparedValue => ({
  value,
  comparison: null,
  variation: blank(status),
});

const negate = ({ coefficient, scale }: Exact): Exact => ({ coefficient: -coefficient, scale });
const magnitude = (n: Exact): Exact => (n.coefficient < 0n ? negate(n) : n);

const numberOf = ({ type, value }: Side): number =>
  type === "float" ? floatOf(value) : Number(formatExact(parseExact(type, value)));

function exactVariation(current: Side, base: Side): Variation {
  const a = parseExact(current.type, current.value);
  const b = parseExact(base.type, base.value);
  const difference = addExact(a, negate(b));
  const integers = current.type === "integer" && base.type === "integer";
  const delta = integers ? integerValue(difference.coefficient) : formatExact(difference);
  if (b.coefficient === 0n) return { delta, ratio: null, status: "zero_base" };
  const ratio = quotientExact(difference, magnitude(b));
  return { delta, ratio, status: ratio === null ? "too_large" : "ok" };
}

function floatVariation(current: Side, base: Side): Variation {
  const a = numberOf(current);
  const b = numberOf(base);
  const delta = finite(a - b);
  if (delta === null) return blank("too_large");
  if (b === 0) return { delta, ratio: null, status: "zero_base" };
  const ratio = finite(delta / Math.abs(b));
  return { delta, ratio, status: ratio === null ? "too_large" : "ok" };
}

/**
 * Compares two numbers. Over a negative base the ratio is divided by its absolute value, so the
 * sign of the ratio is that of the difference: from -100 to -50 is +0.5 (it went up).
 */
export function compareValues(current: Side, base: Side): ComparedValue {
  const make = (variation: Variation): ComparedValue => ({
    value: current.value,
    comparison: base.value,
    variation,
  });
  if (base.value === null) return make(blank("no_comparison"));
  if (current.value === null) return make(blank("no_value"));
  const float = current.type === "float" || base.type === "float";
  return make((float ? floatVariation : exactVariation)(current, base));
}
