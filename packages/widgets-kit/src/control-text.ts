/**
 * The shortcuts of a date range and how the value of a variable is read for a person (task 17 of
 * F2, ADR 0195). The date range and the active filter tags use it.
 *
 * A shortcut is written as a **relative** range (`{ kind: "relative", preset, … }`): it is not
 * calculated here but on the server, in the workspace time zone (ADR 0187), just like the default
 * value of a parameter. That way «Este mes» is the same for everyone, wherever they look from.
 */
import type { PAGE_RANGE_PRESETS, PageVariableValue } from "@mixto/core";
import { periodWriter, rangeWriter } from "@mixto/core/format";
import { addDays, addMonths, isDay, monthStart, weekNumber, weekStartOf } from "@mixto/ui";
import type { WidgetColumn, WidgetVariable } from "@mixto/widgets";
import { sameValue } from "./control";
import { periodText } from "./period";

/** The shortcuts a date range offers, in the order they are read. */
export const RANGE_SHORTCUTS = [
  "today",
  "yesterday",
  "last7",
  "last30",
  "last90",
  "thisWeek",
  "weekToDate",
  "thisMonth",
  "monthToDate",
  "thisYear",
  "yearToDate",
  "lastWeek",
  "lastMonth",
  "lastYear",
] as const;
export type RangeShortcut = (typeof RANGE_SHORTCUTS)[number];

type Relative = {
  readonly kind: "relative";
  readonly preset: (typeof PAGE_RANGE_PRESETS)[number];
  readonly days: number | null;
  readonly previous: boolean;
};

const relative = (preset: Relative["preset"], previous = false, days: number | null = null) =>
  ({ kind: "relative", preset, days, previous }) as const satisfies Relative;

/** The value each shortcut writes. */
export const SHORTCUT_VALUE: Readonly<Record<RangeShortcut, Relative>> = {
  today: relative("today"),
  yesterday: relative("yesterday"),
  last7: relative("last_days", false, 7),
  last30: relative("last_days", false, 30),
  last90: relative("last_days", false, 90),
  thisWeek: relative("this_week"),
  weekToDate: relative("week_to_date"),
  thisMonth: relative("this_month"),
  monthToDate: relative("month_to_date"),
  thisYear: relative("this_year"),
  yearToDate: relative("year_to_date"),
  lastWeek: relative("this_week", true),
  lastMonth: relative("this_month", true),
  lastYear: relative("this_year", true),
};

/** The shortcut that corresponds to a value, if any. */
export function shortcutOf(value: PageVariableValue): RangeShortcut | null {
  return RANGE_SHORTCUTS.find((s) => sameValue(SHORTCUT_VALUE[s], value)) ?? null;
}

const PRESET_WORDS = [
  "today",
  "yesterday",
  "thisWeek",
  "thisMonth",
  "thisYear",
  "lastWeek",
  "lastMonth",
  "lastYear",
  "weekToDate",
  "monthToDate",
  "yearToDate",
  "lastWeekToDate",
  "lastMonthToDate",
  "lastYearToDate",
] as const;
type PresetWord = (typeof PRESET_WORDS)[number];
const UNITS = ["day", "week", "month", "year"] as const;
const GRAIN_WORDS = ["hour", "day", "week", "month", "quarter", "year"] as const;

/**
 * The keys of `widgets.controls` these functions read, one by one. With them the app's translator,
 * which with its typed messages only accepts keys that exist, matches `ControlWords`; and
 * `control-text.test.ts` checks that each one is in es and en.
 */
export const CONTROL_KEYS = [
  "nothing",
  "yes",
  "no",
  "range.fixed",
  "range.lastDays",
  "range.previousDays",
  "range.week",
  ...PRESET_WORDS.map((word) => `range.${word}` as const),
  "comparison.none",
  "comparison.previous_period",
  "comparison.previous_year",
  "comparison.shift",
  "comparison.rule",
  ...UNITS.map((unit) => `comparison.unit.${unit}` as const),
  ...GRAIN_WORDS.map((grain) => `grain.${grain}` as const),
] as const;
export type ControlKey = (typeof CONTROL_KEYS)[number];

/** A `next-intl` translator limited to `widgets.controls`, with only the keys above. */
export type ControlWords = (key: ControlKey, values?: Record<string, string | number>) => string;

const oneOf = <T extends string>(list: readonly T[], value: unknown): T | undefined =>
  list.find((item) => item === value);

type WriteOf = (column: WidgetColumn | undefined) => (value: unknown) => string;

const DATE_COLUMN: WidgetColumn = { name: "date", type: "date", role: null };
const NUMBER_COLUMN: WidgetColumn = { name: "number", type: "decimal", role: null };

const record = (value: unknown): Readonly<Record<string, unknown>> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
const text = (value: unknown) => (typeof value === "string" ? value : "");
const count = (value: unknown) => (typeof value === "number" ? value : 0);

const PRESET_WORD: Readonly<Record<string, PresetWord>> = {
  today: "today",
  yesterday: "yesterday",
  this_week: "thisWeek",
  this_month: "thisMonth",
  this_year: "thisYear",
  week_to_date: "weekToDate",
  month_to_date: "monthToDate",
  year_to_date: "yearToDate",
};
const PREVIOUS_WORD: Readonly<Record<string, PresetWord>> = {
  this_week: "lastWeek",
  this_month: "lastMonth",
  this_year: "lastYear",
  week_to_date: "lastWeekToDate",
  month_to_date: "lastMonthToDate",
  year_to_date: "lastYearToDate",
};

/** How a range is read: a shortcut, other relative days, or two dates written with the format. */
export function rangeText(value: PageVariableValue, t: ControlWords, write: WriteOf): string {
  const range = record(value);
  if (range === null) return t("nothing");
  if (range.kind === "fixed") {
    const date = write(DATE_COLUMN);
    return t("range.fixed", { from: date(range.from), to: date(range.to) });
  }
  const preset = text(range.preset);
  if (preset === "last_days") {
    const days = count(range.days);
    return t(range.previous === true ? "range.previousDays" : "range.lastDays", { days });
  }
  const word = range.previous === true ? PREVIOUS_WORD[preset] : PRESET_WORD[preset];
  return word ? t(`range.${word}`) : t("nothing");
}

/** How a period is read on a filter chip: its name and, if it helps, its dates. */
export interface PeriodSummary {
  readonly title: string;
  readonly detail: string | null;
}

/** What has to be known to write a calendar period. */
export interface PeriodCalendar {
  readonly locale: string;
  /** The language of the months, if it is not that of `locale` (ADR 0372). */
  readonly words?: string | undefined;
  /** The day the week starts, from 1 (Monday) to 7 (Sunday). */
  readonly weekStart: number;
  /** Today in the workspace zone, if known: a period of another year says its year. */
  readonly today: string | undefined;
}

/**
 * The chosen period, as the chip says it (ADR 0292). A fixed range that is a whole week, month or
 * year is called by its name (the week, with its dates beside); the others, by their short dates. A
 * relative shortcut already has a name.
 */
export function periodSummary(
  value: PageVariableValue,
  t: ControlWords,
  write: WriteOf,
  calendar: PeriodCalendar,
): PeriodSummary {
  const range = record(value);
  const from = text(range?.from);
  const to = text(range?.to);
  if (range?.kind !== "fixed" || !isDay(from) || !isDay(to) || from > to) {
    return { title: rangeText(value, t, write), detail: null };
  }
  const thisYear = calendar.today?.slice(0, 4);
  const endYear = to.slice(0, 4);
  const withYear = from.slice(0, 4) !== endYear || (thisYear !== undefined && thisYear !== endYear);
  const dates = rangeWriter(calendar)(from, to, withYear);
  if (from === weekStartOf(from, calendar.weekStart) && to === addDays(from, 6)) {
    return {
      title: t("range.week", { week: weekNumber(from, calendar.weekStart) }),
      detail: dates,
    };
  }
  /** Its name, which is that of all its days. */
  const named = (parts: Intl.DateTimeFormatOptions) => periodWriter(calendar, parts)(from, from);
  if (from === monthStart(from) && to === addDays(addMonths(from, 1), -1)) {
    return { title: named({ month: "long", year: "numeric" }), detail: null };
  }
  if (from.endsWith("-01-01") && to === `${from.slice(0, 4)}-12-31`) {
    return { title: named({ year: "numeric" }), detail: null };
  }
  // Several whole months, or years, by their names: from day to day they take half of a line.
  const whole = periodText({ from, to }, calendar);
  return { title: whole.whole ? whole.text : dates, detail: null };
}

/** A day (`YYYY-MM-DD`) written with the format function, as in a fixed range. */
export function dayText(day: string, write: WriteOf): string {
  return write(DATE_COLUMN)(day);
}

/** How a comparison is read. Without it, «Sin comparar». */
export function comparisonText(value: PageVariableValue, t: ControlWords): string {
  const comparison = record(value);
  if (comparison === null) return t("comparison.none");
  switch (comparison.kind) {
    case "previous_period":
    case "previous_year":
      return t(`comparison.${comparison.kind}`);
    case "shift": {
      const amount = count(comparison.amount);
      const unit = oneOf(UNITS, comparison.unit);
      if (unit === undefined) return t("nothing");
      return t("comparison.shift", { amount, unit: t(`comparison.unit.${unit}`, { amount }) });
    }
    case "rule":
      return t("comparison.rule", { name: text(comparison.name) });
    default:
      return t("nothing");
  }
}

/** How the value of a variable is read, of any type, for a filter tag. */
export function valueText(
  variable: WidgetVariable,
  t: ControlWords,
  write: WriteOf,
  list: (items: readonly string[]) => string,
): string {
  const value = variable.value;
  if (value === null) return t("nothing");
  switch (variable.type) {
    case "date_range":
      return rangeText(value, t, write);
    case "date": {
      const date = record(value);
      if (date?.kind === "fixed") return write(DATE_COLUMN)(date.value);
      return t(`range.${text(date?.preset) === "yesterday" ? "yesterday" : "today"}`);
    }
    case "comparison":
      return comparisonText(value, t);
    case "granularity": {
      const grain = oneOf(GRAIN_WORDS, value);
      return grain === undefined ? text(value) : t(`grain.${grain}`);
    }
    case "boolean":
      return t(value === true ? "yes" : "no");
    case "number":
      return write(NUMBER_COLUMN)(value);
    case "choice":
    case "field":
      return variable.choices.find((c) => c.field === value)?.label ?? text(value);
    case "list":
      return Array.isArray(value)
        ? list(
            value.map((item) =>
              typeof item === "number" ? write(NUMBER_COLUMN)(item) : String(item),
            ),
          )
        : t("nothing");
    default:
      return text(value);
  }
}
