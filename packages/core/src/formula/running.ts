/**
 * The running sum of `RUNNING` (ADR 0228, point 6, with the rule of ADR 0160): an empty does not add,
 * and before the first value the running total is empty. Whoever has the rows of the answer in order
 * keeps it.
 */
import { AppError } from "../errors";
import { AVERAGE_EXTRA_DECIMALS } from "../exact";
import type { FormulaValue } from "./catalog";
import { add, type Exact, finite, pow10, round, toFloat } from "./numbers";

/**
 * Adding quotients with different divisors enlarges the fraction on each row: in a thousand rows it
 * would go over the digit cap. From here on it is rounded, with decimals to spare so that it does not
 * show when writing it.
 */
const LARGE_DIVISOR = pow10(200);
const SPARE_DECIMALS = 40;

function compact(sum: Exact): Exact {
  if (sum.d <= LARGE_DIVISOR) return sum;
  // Without a division in between, there are decimals to spare for all of its own: that one stays
  // exact.
  const places = sum.scale + AVERAGE_EXTRA_DECIMALS + SPARE_DECIMALS;
  return { ...round(sum, places), scale: sum.scale };
}

/** A new running total: each call adds the value of one row and returns what it has so far. */
export function runningTotal(): (value: FormulaValue) => FormulaValue {
  let exact: Exact | null = null;
  let float: number | null = null;
  let lost = 0;
  return (value) => {
    if (typeof value === "string" || typeof value === "boolean") {
      throw new AppError("internal", "Only numbers can be accumulated");
    }
    if (typeof value === "number") {
      // Compensated sum (Neumaier), as in the shape engine.
      const before: number = float ?? 0;
      const next = before + value;
      lost += Math.abs(before) >= Math.abs(value) ? before - next + value : value - next + before;
      float = next;
    } else if (value !== null) exact = compact(exact === null ? value : add(exact, value));
    if (float === null) return exact;
    const rest = exact === null ? 0 : toFloat(exact);
    return rest === null ? null : finite(float + lost + rest);
  };
}
