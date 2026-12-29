/**
 * The share of a whole, written (ADR 0204). It is a single rule for the whole product: the layer
 * uses it in the label of a mark (a rectangle, a segment of a stack) and the widgets use it in what
 * they write outside the canvas (the list of a donut), so that the same number reads the same in
 * both places.
 */
import { roundAsWritten, type ValueFormat } from "@mixto/core/format";

/**
 * A share is written as a percentage with one decimal, like every calculated percentage (ADR 0173).
 */
export const SHARE_SHAPE: ValueFormat = {
  kind: "percent",
  decimals: 1,
  compact: false,
};

/** The decimals of the fraction that correspond to the percentage with those of `SHARE_SHAPE`. */
const FRACTION_DIGITS = 3;
/** The largest written share that is not the whole: 99.9%. */
const BELOW_WHOLE = 1 - 10 ** -FRACTION_DIGITS;

/**
 * The share as it is read: rounded as it is written, except that a share that is not the whole is
 * never read "100.0%" (next to another that would say "0.1%", they would add up to more than there
 * is). 99.96% reads "99.9%". What is not a finite number is returned as is.
 */
export function shownShare(share: number): number {
  const rounded = roundAsWritten(share, FRACTION_DIGITS);
  return share < 1 && rounded >= 1 ? BELOW_WHOLE : rounded;
}
