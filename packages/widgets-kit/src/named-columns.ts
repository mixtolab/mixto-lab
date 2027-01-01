/**
 * The columns of a plot whose rows have names or dates (ADR 0336): what each one is called, how wide
 * a name needs it, and which ones can be tried from the ones that say the most. Every widget whose
 * rows go in columns takes them from here, so that the same rows are never called two ways.
 */
import { type CalendarWriter, calendarWriter } from "@mixto/core/calendar";
import type { WrittenIn } from "@mixto/core/format";
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { type ColumnGroup, canGather, dayByDay } from "./columns";
import { type ColumnsTried, headsOf, type Measure } from "./figures";
import { type ColumnLevel, gatherBase, gatherRows, levelsOf, startsOf } from "./gathered";
import { toNumber, type Writers } from "./numbers";
import type { PlotHead, PlotRoom } from "./plot-columns";

export interface TriedLevel extends ColumnsTried {
  readonly level: ColumnLevel;
}

/** A name breaks in lines up to here; with more, it is no longer read at the foot of a bar. */
const MOST_LINES = 3;
/** A word that is cut with a hyphen needs at least this many letters in each piece. */
const LETTERS = "mmmmmm";
/** What the padding of a head takes from its column. */
const NAME_AIR = 8;

/** How wide a column has to be for a name to be read in it; `Infinity` if it is not in this one. */
export function nameNeeds(name: string, each: number, widthOf: PlotRoom["widthOf"]): number {
  const inside = Math.max(1, each - NAME_AIR);
  let lines = 1;
  let used = 0;
  let longest = 0;
  for (const word of name.split(/\s+/)) {
    const width = widthOf(word);
    longest = Math.max(longest, width);
    if (used > 0 && used + widthOf(` ${word}`) > inside) {
      lines += 1;
      used = 0;
    }
    // A word wider than the column goes on in the next ones.
    lines += Math.ceil(width / inside) - 1;
    used = width > inside ? width % inside : used + widthOf(` ${word}`);
  }
  return lines > MOST_LINES
    ? Number.POSITIVE_INFINITY
    : Math.min(longest, widthOf(LETTERS)) + NAME_AIR;
}

/** Whether a run of days goes from the first of its month to the last. */
function wholeMonth(from: string, to: string): boolean {
  const next = new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString();
  return from.endsWith("-01") && next.slice(8, 10) === "01";
}

/** A month over its column, without the dot that some languages end it with. */
const monthsOver = (calendar: CalendarWriter, from: string, to: string) =>
  calendar.months(from, to).replace(/\.$/, "");

/** The whole environment: with only its `locale`, the months go in the language of the format (ADR 0372). */
type Environment = Exclude<WrittenIn, string>;

/** The heads of the rows: a date that starts a month is that month, and so is that of a year. */
function headsIn(axis: Measure, write: Writers, writtenIn: Environment) {
  const each = axis.values.map((_, at) => ({ from: at, to: at }));
  const starts = axis.column?.type === "date" ? startsOf(axis.values) : null;
  if (starts === null) {
    return headsOf({ keys: axis.values, axis: axis.column }, each, write, writtenIn);
  }
  const calendar = calendarWriter(writtenIn);
  const days = axis.values.map(String);
  const years = days.map(calendar.year);
  if (starts === "year") {
    return { corner: null, heads: years.map((text): PlotHead => ({ text, full: text })) };
  }
  const [year = ""] = years;
  const oneYear = years.every((one) => one === year);
  const heads = days.map(
    (day, at): PlotHead => ({
      text: monthsOver(calendar, day, day),
      ...(oneYear ? {} : { under: years[at] }),
      full: calendar.month(day),
    }),
  );
  return { corner: oneYear ? year : null, heads };
}

/** What each row is called on its own, whole. */
export const namesIn = (
  main: WidgetResult,
  axis: Measure,
  restName: string,
  write: Writers,
  writtenIn: Environment,
): readonly string[] => {
  const days = axis.column?.type === "date" && startsOf(axis.values) === null;
  return headsIn(axis, write, writtenIn).heads.map(({ full }, row) => {
    if (row === main.restRow) return restName;
    const key = axis.values[row];
    // On its own a day says its month too: it has no other beside it.
    return days && typeof key === "string" && key !== "" ? write.range(key, key) : full;
  });
};

/** From when to when some rows of dates go; `null` if they are not dates. */
export function spanIn(
  axis: Measure,
  { from, to }: ColumnGroup,
  write: Writers,
  writtenIn: Environment,
): string | null {
  const [first, last] = [axis.values[from], axis.values[to]];
  if (axis.column?.type !== "date" || typeof first !== "string" || typeof last !== "string") {
    return null;
  }
  const starts = startsOf(axis.values);
  if (starts === null) return write.range(first, last);
  const { months, year } = calendarWriter(writtenIn);
  const oneYear = year(first) === year(last);
  if (starts === "year") return oneYear ? year(first) : `${year(first)}–${year(last)}`;
  if (oneYear) return `${months(first, last)} ${year(first)}`;
  return `${months(first, first)} ${year(first)} – ${months(last, last)} ${year(last)}`;
}

const WEEK_DAYS = 7;

/**
 * The weeks of some days, where each column is as wide as its days: with less than half a week at an
 * end nothing would fit in it, so it goes with the week beside it.
 */
function withoutShortEnds(weeks: readonly ColumnGroup[]): readonly ColumnGroup[] {
  const short = (week: ColumnGroup | undefined) =>
    week !== undefined && (week.to - week.from + 1) * 2 < WEEK_DAYS;
  const joined = [...weeks];
  const [first, second] = joined;
  if (first && second && short(first)) joined.splice(0, 2, { from: first.from, to: second.to });
  const [before, last] = joined.slice(-2);
  if (before && last && short(last)) joined.splice(-2, 2, { from: before.from, to: last.to });
  return joined;
}

/**
 * The columns that can be tried, from the ones that say the most: each row, its week, its month. All
 * are as wide, or as wide as the rows they take if they go over a drawing that has one place per row.
 */
export function columnsIn(
  main: WidgetResult,
  axis: Measure,
  restName: string,
  room: PlotRoom,
  environment: Environment & { readonly weekStart: number },
  write: Writers,
  byRows = false,
): readonly TriedLevel[] {
  const daily = dayByDay(axis.values);
  const calendar = calendarWriter(environment);
  const day = (row: number) => String(axis.values[row]);
  const oneYear = daily && day(0).slice(0, 4) === day(axis.values.length - 1).slice(0, 4);
  // With the narrowest names at the side: how many lines a head takes is only known up to there.
  const each = (room.width - (room.names[1] ?? 0)) / Math.max(1, axis.values.length);
  // A column is of all the measures: with one that cannot be gathered, none is.
  const gathers = main.columns.every((column) => column.role !== "measure" || canGather(column));
  return levelsOf(axis.values, gathers, environment.weekStart).map((tried): TriedLevel => {
    const { level } = tried;
    const groups = byRows && level === "week" ? withoutShortEnds(tried.groups) : tried.groups;
    if (level === "row") {
      const said = headsIn(axis, write, environment);
      if (axis.column?.type === "date") return { level, groups, ...said };
      const heads = said.heads.map((head, row): PlotHead => {
        const text = row === main.restRow ? restName : head.text;
        return { text, full: text, breaks: true };
      });
      const needs = heads.map(({ text }) => nameNeeds(text, each, room.widthOf));
      return { level, groups, corner: null, heads, needs };
    }
    const heads = groups.map(({ from, to }): PlotHead => {
      const [start, end] = [day(from), day(to)];
      const full = calendar.range(start, end, true);
      const months = monthsOver(calendar, start, end);
      const numbers =
        from === to
          ? calendar.dayNumber(start)
          : `${calendar.dayNumber(start)}–${calendar.dayNumber(end)}`;
      if (level === "week") return { text: numbers, under: months, full };
      // A month that is not whole says up to where it goes.
      if (!wholeMonth(start, end)) return { text: months, under: numbers, full };
      const year = oneYear ? undefined : calendar.year(start);
      return { text: months, under: year, full: calendar.month(start) };
    });
    return { level, groups, heads, corner: oneYear ? calendar.year(day(0)) : null, byRows };
  });
}

/** What each column is measured against, as it is drawn. */
export const levelsAgainst = (
  own: Measure,
  contrast: Pick<Measure, "values">,
  groups: readonly ColumnGroup[],
): readonly (number | null)[] =>
  groups.map((group) => toNumber(gatherBase(own.column, own.values, contrast.values, group)));

/** The rows as they are drawn: one per column. */
export const drawnRows = (main: WidgetResult, groups: readonly ColumnGroup[]): WidgetResult =>
  gatherRows(main, groups) ?? main;

/** The least air between two heads that go over columns too narrow for them. */
const SPARSE_AIR = 16;

/** The heads that fit in columns of this width, counted from the one of now. */
export function sparseHeads(
  heads: readonly PlotHead[],
  each: number,
  now: number,
  room: PlotRoom,
): readonly PlotHead[] {
  const widest = Math.max(...heads.map(({ text }) => room.widthOf(text)));
  const every = Math.max(1, Math.ceil((widest + SPARSE_AIR) / each));
  return heads.map((head, at) =>
    Math.abs(at - now) % every === 0
      ? { full: head.full, text: head.text, loose: true }
      : { full: head.full, text: "" },
  );
}

/** A measure on its dates as a result of its own: also with those that did not come. */
export function datedResult(
  axis: WidgetColumn | undefined,
  column: WidgetColumn | undefined,
  keys: readonly unknown[],
  values: readonly unknown[],
): { readonly main: WidgetResult; readonly keys: Measure } {
  const when = axis ?? { name: "axis", type: "date" as const, role: "dimension" as const };
  const what = column ?? { name: "value", type: "decimal" as const, role: "measure" as const };
  return {
    main: {
      columns: [when, what],
      rows: keys.map((key, at) => [key, values[at] ?? null]),
      slots: { axis: [when.name], value: [what.name] },
      restRow: null,
      rowsBeforeLimit: keys.length,
      truncated: false,
    },
    keys: { column: when, values: keys },
  };
}
