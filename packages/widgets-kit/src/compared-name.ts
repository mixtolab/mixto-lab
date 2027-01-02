/**
 * How what a series is compared with is named (ADR 0264 and 0339). Apart from the components to test
 * it with what the server really delivers.
 */
import type { WidgetComparison, WidgetResult } from "@mixto/widgets";
import { columnLabel } from "./name";
import type { Writers } from "./numbers";

export interface ComparedName {
  /** The key under `widgets.shared.comparedName`: never one that is not true. */
  readonly kind: WidgetComparison["against"]["kind"] | "before" | "other";
  /** That of the measure compared against; empty in the rest. */
  readonly name: string;
  /** With `before`, how long before. */
  readonly shift?: Shift;
}

type Shift = NonNullable<WidgetComparison["against"]["shift"]>;

export function comparedName(
  comparison: WidgetComparison,
  main: WidgetResult,
  showPeriods: boolean,
): ComparedName {
  const { kind, field, shift } = comparison.against;
  if (kind === "measure") {
    // Without a label, by its field: that is also how its own series is named.
    const column = main.columns.find((c) => c.name === field);
    const name = columnLabel(column, field ?? null);
    return name === null ? { kind: "other", name: "" } : { kind, name };
  }
  // A loose stretch is told by its dates or by how long before it is; an own calendar, only by its dates.
  const dated = kind === "shift" || kind === "calendar";
  if (!dated || (showPeriods && comparison.periods?.comparison)) return { kind, name: "" };
  return shift === undefined ? { kind: "other", name: "" } : { kind: "before", name: "", shift };
}

/** What the query compares with: as it is said after «vs», and whole, with its dates. */
export interface PeriodName {
  readonly name: string;
  readonly lead: string;
  /** Its name is that of some whole months or years: a figure is «in» them. */
  readonly whole?: boolean | undefined;
  /** It is called by its dates: those of all the rows, and not of some of them (`contrastIn`). */
  readonly dated?: boolean | undefined;
  /** How it is called where its dates do not fit: how long before it is. */
  readonly brief?: string | undefined;
}

/** Writes what the query compares with (`widgets.figures.against`). */
export type WriteAgainst = (
  key: `against.${"previous_period" | "previous_year" | "before" | "other"}`,
  values?: Shift,
) => string;

/**
 * `null` if the result compares nothing, or could not. What whoever builds the page wrote (`called`)
 * is what it is called everywhere. Whole months or a whole year are called by their name, which is
 * as short as «previous year» and says which one.
 */
export function periodName(
  main: WidgetResult,
  showPeriods: boolean,
  write: Writers,
  t: WriteAgainst,
  called = "",
): PeriodName | null {
  const { comparison } = main;
  if (comparison === undefined || "failed" in comparison) return null;
  if (called !== "") return { name: called, lead: called };
  const { kind, name, shift } = comparedName(comparison, main, showPeriods);
  if (kind === "measure") return { name, lead: name };
  if (shift !== undefined) {
    const before = t("against.before", shift);
    return { name: before, lead: before };
  }
  const dates = showPeriods ? comparison.periods?.comparison : null;
  const named = dates ? write.period(dates.from, dates.to) : null;
  if (named?.whole) return { name: named.text, lead: named.text, whole: true, dated: true };
  // Of another year it says which: the same days of two years would read the same.
  const now = comparison.periods?.current.from.slice(0, 4);
  const range = dates
    ? write.range(
        dates.from,
        dates.to,
        [dates.from, dates.to].some((day) => day.slice(0, 4) !== now),
      )
    : null;
  const short =
    kind === "previous_period" || kind === "previous_year"
      ? t(`against.${kind}`)
      : (range ?? t("against.other"));
  if (short !== range) return { name: short, lead: range ?? short };
  const before = comparison.against.shift;
  return {
    name: short,
    lead: short,
    dated: true,
    ...(before === undefined ? {} : { brief: t("against.before", before) }),
  };
}

/** Writes the name of a series with what it is compared with (`widgets.shared.comparedName`). */
export type WriteCompared = (
  key: `comparedName.${ComparedName["kind"]}`,
  values: { series: string; from: string; to: string; name: string } & Partial<Shift>,
) => string;

/**
 * The name of a series with what it is compared with: «Sales (previous period)». `null` if the
 * result compares nothing, or could not.
 */
export function comparedNames(
  main: WidgetResult,
  showPeriods: boolean,
  write: Writers,
  t: WriteCompared,
  called = "",
): ((series: string) => string) | null {
  const { comparison } = main;
  if (comparison === undefined || "failed" in comparison) return null;
  if (called !== "") {
    return (series) => t("comparedName.measure", { series, from: "", to: "", name: called });
  }
  const { kind, name, shift } = comparedName(comparison, main, showPeriods);
  const writeDay = write.of({ name: "from", type: "date", role: null });
  const day = (value: string | undefined) => (value === undefined ? "" : writeDay(value));
  const from = day(comparison.periods?.comparison?.from);
  const to = day(comparison.periods?.comparison?.to);
  return (series) => t(`comparedName.${kind}`, { series, from, to, name, ...shift });
}

/**
 * The dates of the two periods that are compared, short: «1–28 oct» and «1–28 sept». Each with its
 * year if without it they would read the same or are of two years; and by their names, «Feb» and
 * «Jan», or «2026» and «2025», if both are whole. `null` without both periods.
 */
export function periodNames(
  main: WidgetResult,
  write: Writers,
): { readonly current: string; readonly compared: string } | null {
  const { comparison } = main;
  if (comparison === undefined || "failed" in comparison) return null;
  if (!comparison.periods?.comparison) return null;
  const { current, comparison: other } = comparison.periods;
  const year = (day: string) => day.slice(0, 4);
  const withYear = new Set([current.from, current.to, other.from, other.to].map(year)).size > 1;
  const [one, before] = [current, other].map(({ from, to }) => write.period(from, to));
  // Two months of one year are told apart without it, and a head has little room.
  if (one?.whole && before?.whole) {
    return withYear
      ? { current: one.text, compared: before.text }
      : { current: one.bare, compared: before.bare };
  }
  return {
    current: write.range(current.from, current.to, withYear),
    compared: write.range(other.from, other.to, withYear),
  };
}
