/**
 * What a column brings, in the few words that fit beside its name (ADR 0371). Which words they are
 * is of the screen: here it is decided what is worth saying of each one.
 */
import {
  type FormatEnvironment,
  type FormattedColumn,
  periodWriter,
  tolerantFormatter,
} from "@mixto/core/format";
import { zoneClock } from "@mixto/core/zone-clock";
import { rangeEnds } from "@/lib/dataset-table/column-sketch";
import { writerOf } from "@/lib/dataset-table/write-value";
import type { ColumnProfile } from "./profile";

export type ColumnSaid =
  /** From where to where it goes. */
  | { readonly kind: "range"; readonly from: string; readonly to: string }
  /** Between which dates. */
  | { readonly kind: "period"; readonly text: string }
  /** The same in every row. */
  | { readonly kind: "always"; readonly value: string }
  | { readonly kind: "distinct"; readonly count: number }
  /** None is repeated: it tells one row from another. */
  | { readonly kind: "allDistinct" }
  /** Of what is true or false, which part is true. */
  | { readonly kind: "yes"; readonly share: number }
  | { readonly kind: "empty" };

/** From here on, a range is written with its numbers shortened: beside it goes the name. */
const LONG = 18;

/** The day of a date or of an instant, in the zone; `null` if it is neither. */
function dayOf(value: unknown, timeZone: string | undefined): string | null {
  const text = String(value);
  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return null;
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/.test(text.slice(10)) || timeZone === undefined) {
    return text.slice(0, 10);
  }
  const instant = Date.parse(text);
  return Number.isNaN(instant) ? null : zoneClock(timeZone).dateAt(instant);
}

/** Between which dates it goes: by months or, within one, by days. */
export function periodText(
  from: unknown,
  to: unknown,
  { locale, timeZone }: FormatEnvironment,
): string | null {
  const [first, last] = [dayOf(from, timeZone), dayOf(to, timeZone)];
  if (first === null || last === null) return null;
  if (first.slice(0, 7) !== last.slice(0, 7)) {
    const month = periodWriter(locale, { month: "short", year: "numeric" });
    // Of two years, each month on its own: together, some languages put words between them.
    return first.slice(0, 4) === last.slice(0, 4)
      ? month(first, last)
      : `${month(first, first)} – ${month(last, last)}`;
  }
  return tolerantFormatter({ locale, ...(timeZone === undefined ? {} : { timeZone }) }).dateRange(
    first,
    last,
    true,
  );
}

/** Its two ends, as they are said together. `short`: with few decimals and, if long, abbreviated. */
export function rangeText(
  { from, to }: { readonly from: unknown; readonly to: unknown },
  column: FormattedColumn,
  environment: FormatEnvironment,
  short: boolean,
): { readonly from: string; readonly to: string } {
  // The decimals of a figure nobody said how to write are those of its instrument, not of a summary.
  const own = short ? { ...column, divided: true } : column;
  const write = writerOf(own, environment);
  const ends = rangeEnds(write(from), write(to));
  if (!short || ends.from.length + ends.to.length <= LONG) return ends;
  const brief = writerOf({ ...own, decimals: null }, environment, { compact: true });
  return rangeEnds(brief(from), brief(to));
}

/**
 * `measure`: it is there to be added up or averaged, and what matters is between which values it
 * moves; if it is there to separate, what matters is into how many it separates.
 */
export function sayColumn(
  profile: ColumnProfile,
  column: FormattedColumn & { readonly measure: boolean },
  environment: FormatEnvironment,
): ColumnSaid | null {
  const { filled, distinct, range, top, type } = profile;
  if (filled === 0) return { kind: "empty" };
  if (type === "boolean") {
    if (top === undefined) return null;
    const yes = top.find((one) => String(one.value) === "true")?.count ?? 0;
    return { kind: "yes", share: yes / filled };
  }
  const only = range?.from ?? top?.[0]?.value;
  if (distinct === 1 && only !== undefined) {
    return { kind: "always", value: writerOf(column, environment)(only) };
  }
  if (range !== undefined && (type === "date" || type === "datetime")) {
    const text = periodText(range.from, range.to, environment);
    return text === null ? null : { kind: "period", text };
  }
  if (range !== undefined && (column.measure || type === "time")) {
    return { kind: "range", ...rangeText(range, column, environment, true) };
  }
  return distinct === filled ? { kind: "allDistinct" } : { kind: "distinct", count: distinct };
}
