/**
 * A fake formatter for the drawing tests: all it writes goes between marks and with the asked
 * shape. That way, a figure drawn outside the marks was written by the library on its own. The
 * exact text tests use the real formatter.
 */
import type { Formatter } from "@mixto/core";
import type { ChartValues } from "../value-format";

const format: Formatter = {
  timeZone: "UTC",
  of: (shape) => (value) =>
    value === null || value === undefined
      ? { ok: false, reason: "missing" }
      : { ok: true, text: `‹${shape.kind} ${String(value)}›` },
  dateAxis: () => null,
  markLabel: () => null,
  dateRange: (from, to) => `‹range ${from} ${to}›`,
  relative: () => ({ ok: false, reason: "invalid" }),
  list: (items) => items.join(", "),
};

export const MARKED: ChartValues = {
  format,
  reasonText: (reason) => `‹${reason}›`,
  weekStart: 1,
};

/** What is left of a drawn text on removing what the formatter wrote. */
export function withoutMarked(text: string): string {
  return text.replace(/‹[^‹›]*›/g, "");
}
