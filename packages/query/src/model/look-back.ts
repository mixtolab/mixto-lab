/**
 * What a question looks at before the days it asks for (ADR 0457). The same question with its period
 * starting earlier: the paths, the permissions and the snapshots are the usual ones, and the sets of the
 * model keep looking at the days that were asked for.
 */
import { type DataModel, type DataModelQuestion, lookBackUnit } from "@mixto/core/data-model";
import { type ShiftRule, shiftDate } from "../compare-dates";
import type { DateRange } from "../dates";
import { rangeAsked } from "./compared";
import { periodStart } from "./time";

export interface LookedBack {
  /** With the earlier days in its filters. */
  readonly question: DataModelQuestion;
  /** The days that were asked for, and since when it looks. */
  readonly before: { readonly current: DateRange; readonly from: string };
}

/**
 * `null` if there is nothing to look back from: it does not ask for it, its period has no start, and so
 * it already looks at everything, it asks for loose days, or nothing says how long back it is.
 */
export function lookBack(model: DataModel, question: DataModelQuestion): LookedBack | null {
  const { before } = question;
  const { time } = model;
  if (before === null || time === undefined) return null;
  const { from = null, to = null } = rangeAsked({ model, question }) ?? {};
  const unit = lookBackUnit(question, time.dimension);
  if (from === null || to === null || unit === null) return null;
  const level = lookBackUnit({ ...question, before: null }, time.dimension) ?? unit;
  // By whole periods of what it is cut by: half a week at the start would look like a bad week.
  const start = (day: string) => periodStart(day, level, time);
  const rule: ShiftRule =
    unit === "quarter"
      ? { kind: "shift", unit: "month", amount: before.amount * 3 }
      : { kind: "shift", unit, amount: before.amount };
  const since = start(from);
  // A day its month does not have (31 in February) starts with that month.
  const earlier = shiftDate(since, rule) ?? shiftDate(`${since.slice(0, 8)}01`, rule);
  if (earlier === null) return null;
  const filters: DataModelQuestion["filters"] = [
    ...question.filters.filter((one) => one.field !== time.dimension),
    { field: time.dimension, op: "between", value: [start(earlier), to] },
  ];
  return {
    question: { ...question, filters },
    before: { current: { from, to }, from: start(earlier) },
  };
}
