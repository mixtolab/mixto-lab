/**
 * What the bars say, apart from how they are drawn (ADR 0336): which series are looked at, what they
 * are measured against, and which rows go in each column. It says nothing of what the data is about:
 * what each thing is comes from what whoever builds the page chose and from the result.
 */
import type { PieceKind } from "@mixto/charts";
import { type CalendarWriter, calendarWriter } from "@mixto/core/calendar";
import type { FormatEnvironment } from "@mixto/core/format";
import type { WidgetResult } from "@mixto/widgets";
import { ACCENTS, type Accent } from "@mixto/widgets-kit/choices";
import {
  type ColumnGroup,
  canGather,
  canTotal,
  dayByDay,
  decimalsIn,
  toDecimals,
} from "@mixto/widgets-kit/columns";
import type { PeriodName } from "@mixto/widgets-kit/compared-name";
import {
  type ColumnsTried,
  type Contrast,
  companionsOf,
  headsOf,
  type Measure,
  measureOf,
} from "@mixto/widgets-kit/figures";
import {
  type ColumnLevel,
  gatherBase,
  gatherRows,
  levelsOf,
  pickRows,
  startsOf,
} from "@mixto/widgets-kit/gathered";
import { barSample } from "@mixto/widgets-kit/legend";
import { comparedValue, toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import type { PlotHead, PlotRoom } from "@mixto/widgets-kit/plot-columns";
import {
  type NameWithCalculation,
  partsOf,
  referenceOf,
  type SeriesPart,
  type SeriesPlan,
  tellApart,
} from "@mixto/widgets-kit/series";
import type { BarOptions } from "./options";

/** What is drawn on an axis: one series of bars per column of `values`. */
export function barPlan(
  main: WidgetResult,
  chosen: BarOptions,
  withCalculation?: NameWithCalculation,
): SeriesPlan {
  const parts = partsOf(main, "values", chosen.names, {
    type: "bar",
    projection: null,
    valueAxis: 0,
    stack: chosen.stacked ? "values" : null,
    area: false,
    bySign: chosen.bySign,
    upIsBad: chosen.goodWhen === "down",
  });
  return {
    axis: "axis",
    series: tellApart(main, parts, withCalculation).map((part) => ({
      ...part,
      color: chosen.colors[part.position],
    })),
    valueAxes: [{ slot: "values", form: chosen.form }],
    horizontal: chosen.horizontal,
    marks: chosen.marks,
    showValueAxis: chosen.showValueAxis,
    // Its ends say up to where it goes at least: a bar that is cut says another amount.
    axes: { ...chosen.axes, minimum: null, maximum: null },
    pointed: chosen.showCard,
  };
}

/** A series with what it says and the color it has, whatever is drawn beside it. */
export interface BarPart {
  readonly key: string;
  readonly part: SeriesPart;
  readonly own: Measure;
  readonly accent: Accent;
  /** The color somebody chose for it; without one, `accent` is the one of its place. */
  readonly asked: Accent | undefined;
  readonly swatch: string;
}

/** The series in the order they come, each one keeping its color wherever it is drawn. */
export function partsIn(
  main: WidgetResult,
  chosen: BarOptions,
  withCalculation?: NameWithCalculation,
): readonly BarPart[] {
  return barPlan(main, chosen, withCalculation).series.map((part, order): BarPart => {
    const color: Accent = part.color ?? ACCENTS[order % ACCENTS.length] ?? ACCENTS[0];
    return {
      key: `${part.slot}:${part.position}`,
      part: { ...part, color, tone: chosen.styles[part.position] },
      own: measureOf(main, part.slot, part.position),
      accent: color,
      asked: part.color,
      swatch: barSample(color),
    };
  });
}

/**
 * How the series that are looked at go together: one alone, the parts of a total, two side by side
 * that can be told by how far apart they are, or several.
 */
export type Together = "one" | "stack" | "pair" | "group";

export interface Seen {
  /** All the ones that can be looked at. */
  readonly solid: readonly BarPart[];
  /** Those that are seen now. */
  readonly shown: readonly BarPart[];
  /** Those they go against, and those that cannot be compared with them. */
  readonly quiet: readonly BarPart[];
  readonly together: Together;
}

export function seenIn(
  parts: readonly BarPart[],
  chosen: BarOptions,
  measure: number,
  comparable: Writers["comparable"],
): Seen {
  const told = parts.filter(({ part }) => part.tone === undefined);
  // If all of them are to compare with, there is nothing to compare: they are what is looked at.
  const solid = told.length > 0 ? told : parts;
  const stack = chosen.stacked && solid.length > 1;
  const single = chosen.measures === "single" && !stack && solid.length > 1;
  const place = Math.min(measure, solid.length - 1);
  const shown = single ? solid.slice(place, place + 1) : solid;
  const [first, second] = shown;
  const all = parts.filter((one) => !solid.includes(one));
  const quiet =
    single && first
      ? companionsOf(
          parts.map(({ part }) => part),
          first.part,
        ).flatMap((one) => all.filter(({ part }) => part.position === one.position))
      : all;
  const pair =
    first !== undefined &&
    second !== undefined &&
    shown.length === 2 &&
    quiet.length === 0 &&
    comparable(first.own.column, second.own.column);
  return {
    solid,
    shown,
    quiet,
    together: shown.length < 2 ? "one" : stack ? "stack" : pair ? "pair" : "group",
  };
}

/** Without the row that gathers the others, when it is not wanted. */
export function withoutRest(main: WidgetResult): WidgetResult {
  const { restRow } = main;
  if (restRow === null) return main;
  return pickRows(
    main,
    main.rows.flatMap((_, row) => (row === restRow ? [] : [row])),
  );
}

/** What several series add up to, row by row: what is not known is not counted as zero. */
export function sumOf(measures: readonly (readonly unknown[])[]): readonly unknown[] {
  const [first = []] = measures;
  return first.map((_, row) => {
    const known = measures.map((values) => values[row]).filter((one) => toNumber(one) !== null);
    if (known.length < 2) return known[0] ?? null;
    const total = known.reduce<number>((sum, one) => sum + (toNumber(one) ?? 0), 0);
    return toDecimals(total, decimalsIn(known));
  });
}

/** What some bars are measured against, and how it is drawn on them. */
export interface BarContrast extends Contrast {
  readonly kind: PieceKind;
  /** The color somebody chose for its level; without one it is gray. */
  readonly color?: Accent | undefined;
}

/** What some bars are measured against, in the texts of the screen. */
export interface ContrastNames {
  readonly period: PeriodName | null;
  /** The color of the level of that period, if somebody chose one. */
  readonly color?: Accent | undefined;
  /** What a reference without a name of its own is called. */
  readonly reference: string;
}

/**
 * What some series are measured against, in order: the period of the query, the series that whoever
 * builds the page put to compare with, and the reference lines. Of the total of several, `own`.
 */
export function contrastsIn(
  main: WidgetResult,
  parts: readonly BarPart[],
  own: Measure,
  quiet: readonly BarPart[],
  references: BarOptions["marks"]["references"],
  comparable: Writers["comparable"],
  names: ContrastNames,
  /** What whoever looks moved the first reference to. */
  moved: number | null = null,
): readonly BarContrast[] {
  const found: BarContrast[] = [];
  const bases = parts.map(({ part }) => {
    const field = main.slots[part.slot]?.[part.position] ?? "";
    return main.rows.map((_, row) => comparedValue(main, row, field));
  });
  // Of a total, only with all its parts: with one missing it would be compared with less.
  const before = sumOf(bases).map((value, row) =>
    bases.some((base, at) => toNumber(base[row]) === null && has(parts[at]?.own, row))
      ? null
      : value,
  );
  if (names.period && before.some((value) => toNumber(value) !== null)) {
    found.push({
      key: "comparison",
      ...names.period,
      position: null,
      column: own.column,
      values: before,
      kind: "compared",
      color: names.color,
    });
  }
  for (const { key, part, own: other, asked } of quiet) {
    // In another currency or unit there is no difference to say.
    if (!comparable(own.column, other.column)) continue;
    found.push({
      key,
      name: part.name,
      lead: part.name,
      position: part.position,
      ...other,
      kind: part.tone === "target" ? "goal" : "compared",
      color: asked,
    });
  }
  // All the others together are not one more of those an average is of.
  const values = own.values.flatMap((value, row) => {
    const known = toNumber(value);
    return known === null || row === main.restRow ? [] : [known];
  });
  for (const [reference, line] of references.entries()) {
    const written = line.kind === "value" ? line.value : referenceOf(line.kind, values);
    const value = moved !== null && reference === 0 ? moved : written;
    if (value === null) continue;
    const name = line.label === "" ? names.reference : line.label;
    found.push({
      key: `reference:${reference}`,
      name,
      lead: name,
      position: null,
      column: own.column,
      values: own.values.map((_, row) => (row === main.restRow ? null : value)),
      kind: "limit",
    });
  }
  return found;
}

const has = (own: Measure | undefined, row: number) => toNumber(own?.values[row]) !== null;

/**
 * What the bars are painted against: what was chosen or, if nothing was, a level whoever builds the
 * page wrote for all of them; without one, the first.
 */
export function chosenIn(
  contrasts: readonly BarContrast[],
  against: string | null,
  references: BarOptions["marks"]["references"],
): BarContrast | null {
  const written = references.findIndex(({ kind, value }) => kind === "value" && value !== null);
  const found = (key: string | null) => contrasts.find((one) => one.key === key);
  return found(against) ?? found(`reference:${written}`) ?? contrasts[0] ?? null;
}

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

/** The heads of the rows: a date that starts a month is that month, and so is that of a year. */
function headsIn(axis: Measure, write: Writers, locale: string) {
  const each = axis.values.map((_, at) => ({ from: at, to: at }));
  const starts = axis.column?.type === "date" ? startsOf(axis.values) : null;
  if (starts === null) {
    return headsOf({ keys: axis.values, axis: axis.column }, each, write, locale);
  }
  const calendar = calendarWriter(locale);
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
  locale: string,
): readonly string[] => {
  const days = axis.column?.type === "date" && startsOf(axis.values) === null;
  return headsIn(axis, write, locale).heads.map(({ full }, row) => {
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
  locale: string,
): string | null {
  const [first, last] = [axis.values[from], axis.values[to]];
  if (axis.column?.type !== "date" || typeof first !== "string" || typeof last !== "string") {
    return null;
  }
  const starts = startsOf(axis.values);
  if (starts === null) return write.range(first, last);
  const { months, year } = calendarWriter(locale);
  const oneYear = year(first) === year(last);
  if (starts === "year") return oneYear ? year(first) : `${year(first)}–${year(last)}`;
  if (oneYear) return `${months(first, last)} ${year(first)}`;
  return `${months(first, first)} ${year(first)} – ${months(last, last)} ${year(last)}`;
}

/** The columns that can be tried, from the ones that say the most: each row, its week, its month. */
export function columnsIn(
  main: WidgetResult,
  axis: Measure,
  restName: string,
  room: PlotRoom,
  { locale, weekStart }: Pick<FormatEnvironment, "locale"> & { readonly weekStart: number },
  write: Writers,
): readonly TriedLevel[] {
  const daily = dayByDay(axis.values);
  const calendar = calendarWriter(locale);
  const day = (row: number) => String(axis.values[row]);
  const oneYear = daily && day(0).slice(0, 4) === day(axis.values.length - 1).slice(0, 4);
  // With the narrowest names at the side: how many lines a head takes is only known up to there.
  const each = (room.width - (room.names[1] ?? 0)) / Math.max(1, axis.values.length);
  // A column is of all the measures: with one that cannot be gathered, none is.
  const gathers = main.columns.every((column) => column.role !== "measure" || canGather(column));
  return levelsOf(axis.values, gathers, weekStart).map(({ level, groups }): TriedLevel => {
    if (level === "row") {
      const said = headsIn(axis, write, locale);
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
    return { level, groups, heads, corner: oneYear ? calendar.year(day(0)) : null };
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

/** The share of each row in all of them, or `null` when they are not the parts of a whole. */
export function sharesOf(
  main: WidgetResult,
  { column, values }: Measure,
): readonly (number | null)[] | null {
  if (!canTotal(column) || main.truncated) return null;
  const known = values.map(toNumber);
  if (known.some((value) => value !== null && value < 0)) return null;
  const total = known.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return total > 0 ? known.map((value) => (value === null ? null : value / total)) : null;
}

/** The rows in the order of a measure; the one that gathers the others stays last. */
export function sortedBy(
  main: WidgetResult,
  values: readonly unknown[],
  down: boolean,
): readonly number[] {
  const place = (row: number) => {
    const known = toNumber(values[row]);
    return known === null ? null : down ? -known : known;
  };
  return main.rows
    .map((_, row) => row)
    .sort((a, b) => {
      if (a === main.restRow || b === main.restRow) return a === main.restRow ? 1 : -1;
      const [one, other] = [place(a), place(b)];
      if (one === null || other === null) return Number(one === null) - Number(other === null);
      return one - other;
    });
}

/** How many columns reach what they are measured against, of those that have both and are over. */
export function metOf(
  own: Measure,
  contrast: Contrast,
  groups: readonly ColumnGroup[],
  /** The last one is not over: it is not judged. */
  open: boolean,
  goesDown: boolean,
): { readonly met: number; readonly count: number } | null {
  const levels = levelsAgainst(own, contrast, groups);
  const judged = groups.flatMap((group, at) => {
    const value = toNumber(gatherBase(own.column, own.values, own.values, group));
    const level = levels[at] ?? null;
    if (value === null || level === null || (open && at === groups.length - 1)) return [];
    return [goesDown ? value <= level : value >= level];
  });
  return judged.length === 0 ? null : { met: judged.filter(Boolean).length, count: judged.length };
}
