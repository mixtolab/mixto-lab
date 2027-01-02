/**
 * What a chart says in figures (ADR 0336 and 0339): its value in each column, what it is compared
 * with and by how much it differs. It writes nothing on the screen: each type lays it out, and with
 * what the person who builds the page chose, never with what the data is about.
 */
import { calendarWriter } from "@mixto/core/calendar";
import {
  currencyDecimals,
  currencySign,
  type FormatEnvironment,
  type ValueFormat,
  type WrittenIn,
} from "@mixto/core/format";
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { chartShape, largestOf } from "./chart-shape";
import type { Differences, GoodWhen, ValueForm } from "./choices";
import {
  type ColumnDays,
  type ColumnGroup,
  canGather,
  dayByDay,
  decimalsIn,
  fitGroups,
  gather,
  gatherPair,
  sizesOf,
  toDecimals,
} from "./columns";
import type { PeriodName } from "./compared-name";
import { startsOf } from "./gathered";
import {
  comparedValue,
  isSettled,
  isShortOfThen,
  oneForm,
  slotIndex,
  toNumber,
  type Writers,
} from "./numbers";
import { monthsText } from "./period";
import {
  type FigureTone,
  LONG_NAMES,
  type PlotFigure,
  type PlotHead,
  type PlotRoom,
  type PlotRow,
  type PlotSplit,
  splitOf,
  toneOf,
} from "./plot-columns";
import type { AxesChoice, MarginsChoice, SeriesPart } from "./series";

/** Writes the texts of the figures (`widgets.figures`): the kit does not know the language. */
export type FigureTranslate = (
  key: "headline" | "now" | "projection" | "difference" | "rank" | "inPeriod",
  values?: Record<string, string | number>,
) => string;
/** The same for what every widget says (`widgets.shared`). */
export type SharedTranslate = (
  key: "points" | "tone.good" | "tone.bad",
  values?: Record<string, string>,
) => string;

/** A measure of the result, row by row. */
export interface Measure {
  readonly column: WidgetColumn | undefined;
  readonly values: readonly unknown[];
}

/** One thing a line is compared with: another period, or another measure. */
export interface Contrast extends Measure {
  readonly key: string;
  /** As it is said after «vs». */
  readonly name: string;
  /** What its line says on its first stretch, and the card beside its value. */
  readonly lead: string;
  /** Its name is that of some whole months or years: a figure is «in» them. */
  readonly whole?: boolean | undefined;
  /** Its name is that of its dates, all of them. */
  readonly dated?: boolean | undefined;
  /** How it is called where its dates do not fit. */
  readonly brief?: string | undefined;
  /** A row without a figure had nothing (`isSettled`), and the rows add up to the whole of each. */
  readonly settled?: boolean | undefined;
  /** A part of it is in no row (`isShortOfThen`). */
  readonly short?: boolean | undefined;
  /** The place of its measure in `values`; `null`, the comparison of the query. */
  readonly position: number | null;
}

export function measureOf(main: WidgetResult, slot: string, position: number): Measure {
  const at = slotIndex(main, slot, position);
  return { column: main.columns[at], values: main.rows.map((row) => (at < 0 ? null : row[at])) };
}

/**
 * What goes on where a line ends, or `null` if nothing does. In another currency or unit it is not
 * one more figure of the same row.
 */
export function projectedOf(
  main: WidgetResult,
  part: SeriesPart,
  comparable: Writers["comparable"],
): readonly unknown[] | null {
  if (part.projection === null) return null;
  const goesOn = measureOf(main, part.projection, part.position);
  const own = measureOf(main, part.slot, part.position);
  if (!goesOn.column || !comparable(own.column, goesOn.column)) return null;
  // Up to the last value there is nothing to foresee.
  const last = own.values.findLastIndex((value) => toNumber(value) !== null);
  return goesOn.values.map((value, row) => (row > last ? value : null));
}

/**
 * The gray and dashed lines that go with one, when they are looked at one at a time: those after it
 * and before the next. What a goal is the goal of cannot be known from its name or its values, and
 * the order of the lines is chosen by whoever builds the page. Those before the first go with it.
 */
export function companionsOf(
  parts: readonly SeriesPart[],
  line: SeriesPart,
): readonly SeriesPart[] {
  const first = parts.find((part) => part.tone === undefined);
  let owner = first;
  return parts.filter((part) => {
    if (part.tone === undefined) owner = part;
    return part.tone !== undefined && owner?.position === line.position;
  });
}

/** What is known of the two sides of the comparison of the query, for its contrast. */
export const sidesOf = (main: WidgetResult): Pick<Contrast, "settled" | "short"> => ({
  settled: isSettled(main),
  short: isShortOfThen(main),
});

/** What `part` is compared with: the period of the query first, and then the quiet lines. */
export function contrastsOf(
  main: WidgetResult,
  part: SeriesPart,
  quiet: readonly SeriesPart[],
  period: PeriodName | null,
  comparable: Writers["comparable"],
): readonly Contrast[] {
  const own = measureOf(main, part.slot, part.position);
  const field = main.slots[part.slot]?.[part.position] ?? "";
  const found: Contrast[] = [];
  const values = main.rows.map((_, row) => comparedValue(main, row, field));
  if (period && values.some((value) => toNumber(value) !== null)) {
    found.push({
      key: "comparison",
      ...period,
      ...sidesOf(main),
      position: null,
      column: own.column,
      values,
    });
  }
  for (const other of quiet) {
    const measure = measureOf(main, other.slot, other.position);
    // In another currency or unit there is no difference to say: it stays as one more line.
    if (!comparable(own.column, measure.column)) continue;
    found.push({
      key: `${other.slot}:${other.position}`,
      name: other.name,
      lead: other.name,
      position: other.position,
      ...measure,
    });
  }
  return found;
}

/** The figure that sums up a line, and the same of what it is compared with. */
export interface Summary {
  readonly value: unknown;
  /** The row it is of; `null`, all of them. */
  readonly row: number | null;
  /** Of all the rows, or of those that have both while it is not known what the others had. */
  readonly pair: { readonly value: unknown; readonly base: unknown } | null;
  /** Whether the change is only of some: of a row nobody knows what there was, or it is in none. */
  readonly partial: boolean;
}

/** What the source says of everything, and the same of what it is compared with (ADR 0426). */
export interface WholeFigure {
  readonly value: unknown;
  readonly base: unknown;
}

/**
 * The figure of a whole measure: what its rows add up to, or the lowest or the highest of them. When
 * they do not give it, the one the source said (`whole`) and no other: `null`, it could not say it.
 * With `undefined` nobody could ask it, and the last value goes with its date.
 */
export function summaryOf(
  { column, values }: Measure,
  contrast: (Measure & Pick<Contrast, "settled" | "short">) | null,
  how: "total" | "last",
  whole?: WholeFigure | null,
): Summary | null {
  const last = values.findLastIndex((value) => toNumber(value) !== null);
  if (last < 0) return null;
  const gathers = canGather(column);
  if (how === "total" && !gathers && whole !== undefined) {
    if (whole === null || toNumber(whole.value) === null) return null;
    const { value, base } = whole;
    const known = contrast !== null && toNumber(base) !== null;
    return { value, row: null, pair: known ? { value, base } : null, partial: false };
  }
  if (how === "last" || !gathers) {
    const base = contrast?.values[last];
    const known = contrast !== null && toNumber(base) !== null;
    return {
      value: values[last],
      row: last,
      pair: known ? { value: values[last], base } : null,
      partial: false,
    };
  }
  const all = { from: 0, to: values.length - 1 };
  const settled = contrast?.settled === true;
  const pair = contrast ? gatherPair(column, values, contrast.values, all, settled) : null;
  const both =
    pair !== null && toNumber(pair.value) !== null && toNumber(pair.base) !== null ? pair : null;
  return {
    value: gather(column, values, all),
    row: null,
    pair: both,
    partial:
      both !== null &&
      !settled &&
      (contrast?.short === true ||
        values.some(
          (value, row) => toNumber(value) !== null && toNumber(contrast?.values[row]) === null,
        )),
  };
}

/** How much one is over the other, without more decimals than they have. */
export function amountOf(value: unknown, base: unknown): number | null {
  const [one, other] = [toNumber(value), toNumber(base)];
  if (one === null || other === null) return null;
  return toDecimals(one - other, decimalsIn([value, base]));
}

/** The place of a value among all of its line. */
export interface Rank {
  readonly place: number;
  readonly count: number;
  readonly kind: "highest" | "lowest" | "other";
}

export function rankOf(values: readonly unknown[], row: number): Rank | null {
  const own = toNumber(values[row]);
  const known = values.map(toNumber).filter((value) => value !== null);
  // Among two, or when all are the same, a place says nothing.
  if (own === null || known.length < 3 || known.every((value) => value === own)) return null;
  const over = known.filter((value) => value > own).length;
  const under = known.filter((value) => value < own).length;
  const kind = over === 0 ? "highest" : under === 0 ? "lowest" : "other";
  return { place: over + 1, count: known.length, kind };
}

/** How the figures of a row are written: what they are in is said once, in its name. */
interface RowShape {
  readonly shape: ValueFormat | null;
  readonly unit: string | undefined;
  /** What each figure is divided by: in thousands, said in the name of the row. */
  readonly by: number;
}

const THOUSAND = 1000;
/** From this size on, in thousands, a decimal says nothing that is read in a narrow column. */
const WHOLE_THOUSANDS = 100 * THOUSAND;
/** And from this one, where not even a decimal fits: the column still says it whole when pointed at. */
const NARROW_THOUSANDS = 10 * THOUSAND;

export function rowShape(
  column: WidgetColumn | undefined,
  form: ValueForm,
  figures: readonly unknown[],
  { currency, locale }: FormatEnvironment,
  thousands?: ((unit: string | undefined) => string) | undefined,
  wholeFrom: number = WHOLE_THOUSANDS,
): RowShape {
  const plain = unitApart(column, form, figures, { currency, locale });
  const { shape, unit } = plain;
  if (!thousands || shape?.kind !== "number" || shape.compact) return plain;
  const largest = largestOf(figures.map((value) => toNumber(value) ?? 0));
  if (largest < THOUSAND) return plain;
  const decimals = largest < wholeFrom ? 1 : 0;
  return { shape: { ...shape, decimals }, unit: thousands(unit), by: THOUSAND };
}

function unitApart(
  column: WidgetColumn | undefined,
  form: ValueForm,
  figures: readonly unknown[],
  { currency, locale }: Pick<FormatEnvironment, "currency" | "locale">,
): RowShape {
  const largest = largestOf(figures.map((value) => toNumber(value) ?? 0));
  const shape = chartShape(column, form, largest);
  if (shape?.kind === "number" && shape.unit !== undefined) {
    return { shape: { ...shape, unit: undefined }, unit: shape.unit, by: 1 };
  }
  if (shape?.kind !== "currency") return { shape, unit: undefined, by: 1 };
  const own = shape.currency ?? currency;
  if (own === undefined) return { shape, unit: undefined, by: 1 };
  const decimals = shape.decimals ?? (shape.compact ? null : currencyDecimals(own));
  return {
    shape: { kind: "number", decimals, compact: shape.compact },
    unit: currencySign(own, locale),
    by: 1,
  };
}

const signed = (shape: ValueFormat | null): ValueFormat | null =>
  shape && "decimals" in shape ? { ...shape, signed: true } : shape;

/** A line with a row of its own: its value in each column. */
export interface ShownLine extends Measure {
  readonly key: string;
  readonly name: string;
  readonly swatch: string | undefined;
  /** What goes on where the line ends, in the same thing as it. */
  readonly projected: readonly unknown[] | null;
  /** What choosing its row does, when it can be chosen. */
  readonly choose?: PlotRow["choose"];
}

/** Some columns that can be tried, from the ones that say the most. */
export interface ColumnsTried {
  readonly groups: readonly ColumnGroup[];
  readonly heads: readonly PlotHead[];
  readonly corner: string | null;
  /** How wide each head needs its column, if it is not that of its text: a name breaks in lines. */
  readonly needs?: readonly number[] | undefined;
  /** Each column is as wide as the rows it takes; without it, all are as wide. */
  readonly byRows?: boolean | undefined;
}

/** How much room the columns need for each one to be as wide as it asks. */
function roomFor(widths: readonly number[], groups: readonly ColumnGroup[], byRows: boolean) {
  if (!byRows) return Math.max(0, ...widths) * groups.length;
  const sizes = groups.map(({ from, to }) => to - from + 1);
  const all = sizes.reduce((sum, size) => sum + size, 0);
  return Math.max(0, ...widths.map((width, at) => (width * all) / (sizes[at] ?? 1)));
}

/** Writes a row of figures with the shape of a column. */
export type RowWriter = (
  column: WidgetColumn | undefined,
  figures: readonly unknown[],
  toneAt?: ((at: number) => FigureTone | undefined) | undefined,
  /** The amounts of a difference are written as what they are the difference of. */
  how?: { readonly withSign?: boolean; readonly like?: readonly unknown[] },
) => Pick<PlotRow, "unit" | "figures">;

/** What is said of one drawing: the figures of its lines and what they are compared with. */
export interface StripAsked {
  readonly lines: readonly ShownLine[];
  /** Of the only line there is; with several, none. */
  readonly contrasts: readonly Contrast[];
  readonly chosen: Contrast | null;
  readonly choose: (key: string) => void;
  readonly differences: Differences;
  /** The row of each line with its values. */
  readonly showValues: boolean;
  /** Those of the percentages; `null`, none. */
  readonly changeDecimals: number | null;
  readonly goodWhen: GoodWhen;
  readonly form: ValueForm;
  /** The rows of its own a type adds before the differences. */
  readonly more?:
    | ((groups: readonly ColumnGroup[], row: RowWriter) => readonly PlotRow[])
    | undefined;
  /** The name of its row says what nothing over it does: with almost no room, it stays. */
  readonly named?: boolean | undefined;
}

/** The columns of the figures: all the drawings of a widget share them. */
export interface TableAsked {
  readonly keys: readonly unknown[];
  readonly axis: WidgetColumn | undefined;
  readonly columnDays: ColumnDays;
  /** The columns to try, all as wide; without them, one per row or with some days together. */
  readonly columns?: readonly ColumnsTried[] | undefined;
  /** What a person wrote for the names and for what is after the last column. */
  readonly margins: Pick<MarginsChoice, "left" | "right">;
}

export type FiguresAsked = StripAsked & TableAsked;

/** The texts of the rows, in the language of the screen. */
export interface FigureTexts {
  readonly difference: string;
  /** How whoever builds the page calls the difference; empty if nothing was written. */
  readonly called?: string | undefined;
  readonly versus: (name: string) => string;
  /** A name whose figures go in percentage points. */
  readonly inPoints: (name: string) => string;
  readonly choose: (name: string) => string;
  /** What figures in thousands are in: «thousands of $». Without it, they are never cut that way. */
  readonly thousands?: ((unit: string | undefined) => string) | undefined;
  /** The sign of the percentages, when it does not fit beside each figure: it goes with the name. */
  readonly inPercent?: string | undefined;
}

/** A row that is the only one to say a difference takes its name; if not, it says against what. */
export const calledDifference = (
  { called, versus }: Pick<FigureTexts, "called" | "versus">,
  name: string,
  alone: boolean,
): string => (alone && called) || versus(name);

/** The rows of a drawing: over it and under it. */
export interface StripRows {
  readonly above: readonly PlotRow[];
  readonly below: readonly PlotRow[];
}

interface TableView {
  readonly split: PlotSplit;
  readonly groups: readonly ColumnGroup[];
  readonly heads: readonly PlotHead[];
  readonly corner: string | null;
}

export type FiguresView = TableView & StripRows;
/** The same of several drawings, each with its rows, in the order they were asked for. */
export type StripsView = TableView & { readonly strips: readonly StripRows[] };

/** How the heads are written, when who asks for them knows more than their dates say. */
export interface HeadsHow {
  /** They are days one after another. */
  readonly daily?: boolean | undefined;
  /** What each date starts, for a few of them or one on its own (`startsOf`). */
  readonly starts?: ReturnType<typeof startsOf> | undefined;
  /** The first day of a column over the last one, when one beside the other does not fit. */
  readonly piled?: boolean | undefined;
}

/**
 * The heads of the columns: a day by its number, a date that starts a month or a year as that month
 * or that year, and the rest as it is written on an axis.
 */
export function headsOf(
  { keys, axis }: Pick<TableAsked, "keys" | "axis">,
  groups: readonly ColumnGroup[],
  write: Writers,
  writtenIn: Exclude<WrittenIn, string>,
  { daily = dayByDay(keys), starts = startsOf(keys), piled = false }: HeadsHow = {},
): { readonly heads: readonly PlotHead[]; readonly corner: string | null } {
  const text = write.of(axis);
  const said = (key: unknown) => text(key === "" ? null : key);
  if (axis?.type !== "date" || keys.some((key) => typeof key !== "string" || key === "")) {
    return {
      heads: groups.map(({ from }) => ({ text: said(keys[from]), full: said(keys[from]) })),
      corner: null,
    };
  }
  const calendar = calendarWriter(writtenIn);
  const days = keys as readonly string[];
  const day = (row: number) => days[row] ?? "";
  const [first, last] = [day(0), day(days.length - 1)];
  if (daily && groups.length === days.length) {
    return {
      heads: days.map((key) => ({
        text: calendar.dayNumber(key),
        over: calendar.weekdayShort(key),
        full: calendar.full(key),
      })),
      corner: monthsText(calendar, first, last),
    };
  }
  if (starts !== null) {
    const years = (from: number, to: number) => {
      const [one, other] = [calendar.year(day(from)), calendar.year(day(to))];
      return one === other ? one : `${one}–${other}`;
    };
    if (starts === "year") {
      const heads = groups.map(({ from, to }) => ({
        text: years(from, to),
        full: years(from, to),
      }));
      return { heads, corner: null };
    }
    const oneYear = calendar.year(first) === calendar.year(last);
    return {
      heads: groups.map(({ from, to }) => ({
        text: monthsText(calendar, day(from), day(to)),
        ...(oneYear ? {} : { year: years(from, to) }),
        full:
          from === to
            ? calendar.month(day(from))
            : `${monthsText(calendar, day(from), day(to))} ${years(from, to)}`,
      })),
      corner: oneYear ? calendar.year(first) : null,
    };
  }
  const full = (from: number, to: number) =>
    from === to ? calendar.date(day(from)) : calendar.range(day(from), day(to), true);
  // What all of them share is said once, before the first: the month, or the year.
  if (
    groups.some(({ from, to }) => from < to) &&
    days.every((key) => key.slice(0, 7) === first.slice(0, 7))
  ) {
    const number = (row: number) => calendar.dayNumber(day(row));
    return {
      heads: groups.map(({ from, to }) => ({
        text: from === to ? number(from) : `${number(from)}–${number(to)}`,
        full: full(from, to),
      })),
      corner: monthsText(calendar, first, last),
    };
  }
  const oneYear = days.every((key) => key.slice(0, 4) === first.slice(0, 4));
  const alone = (row: number) => calendar.range(day(row), day(row), !oneYear);
  return {
    heads: groups.map(({ from, to }) => ({
      ...(piled && from < to
        ? { over: `${alone(from)} –`, text: alone(to) }
        : { text: calendar.range(day(from), day(to), !oneYear) }),
      full: full(from, to),
    })),
    corner: oneYear ? calendar.year(first) : null,
  };
}

/** A figure that could not be made is a dash: the reason is long, and it would not fit. */
const NOTHING = "–";

/**
 * How the figures are written: whole; in thousands, with their sign in the name of the row; and, if
 * that does not fit either, with the names cut to leave the room to the columns.
 */
const FITS = ["whole", "tight", "narrow"] as const;
type Fit = (typeof FITS)[number];
/** The narrowest place, of those the names can take, where a cut one is still told apart. */
const NARROW_NAMES = 1;

function rowsOf(
  asked: StripAsked,
  groups: readonly ColumnGroup[],
  write: Writers,
  environment: FormatEnvironment,
  t: FigureTexts,
  fit: Fit = "whole",
): StripRows {
  const { lines, contrasts, chosen, choose, differences, goodWhen, form } = asked;
  const row: RowWriter = (column, figures, toneAt, { withSign = false, like = figures } = {}) => {
    const { shape, unit, by } = rowShape(
      column,
      form,
      like,
      environment,
      fit === "whole" ? undefined : t.thousands,
      fit === "narrow" ? NARROW_THOUSANDS : WHOLE_THOUSANDS,
    );
    const text = write.inShape(withSign ? signed(shape) : shape);
    return {
      unit,
      figures: figures.map((value, at): PlotFigure => {
        const known = toNumber(value);
        return known === null
          ? { text: NOTHING, tone: "quiet" }
          : { text: text(by === 1 ? value : known / by), tone: toneAt?.(at) };
      }),
    };
  };
  /** In a narrow column the sign of the percentages goes once, in the name of their row. */
  const bare = fit !== "whole" && t.inPercent !== undefined;
  const unsigned = (text: string) => (bare ? text.replace(/[\s\u00a0\u202f]*%/, "") : text);
  const above = (asked.showValues ? lines : []).map((line): PlotRow => {
    const { projected } = line;
    const goesOn = (at: number) =>
      projected !== null && toNumber(line.values[at]) === null && toNumber(projected[at]) !== null;
    const values = line.values.map((value, at) => (goesOn(at) ? projected?.[at] : value));
    const part = groups.map(({ from, to }) =>
      values.some((_, at) => from <= at && at <= to && goesOn(at)),
    );
    return {
      key: line.key,
      name: line.name,
      swatch: line.swatch,
      strong: true,
      choose: line.choose,
      ...row(
        line.column,
        groups.map((group) => gather(line.column, values, group)),
        // What has not happened yet is not said as loud as what has.
        (at) => (part[at] ? "quiet" : undefined),
      ),
    };
  });
  const [line, another] = lines;
  const below: PlotRow[] = [...(asked.more?.(groups, row) ?? [])];
  if (!line || another || contrasts.length === 0 || differences === "none") {
    return { above, below };
  }
  const pairsOf = (contrast: Contrast) =>
    groups.map((group) =>
      gatherPair(line.column, line.values, contrast.values, group, contrast.settled),
    );
  const amounts = (contrast: Contrast) =>
    row(
      line.column,
      pairsOf(contrast).map(({ value, base }) => amountOf(value, base)),
      () => undefined,
      { withSign: true, like: groups.map((group) => gather(line.column, line.values, group)) },
    );
  /** Between two percentages the difference already is the amount, in points. */
  const inPoints = write.isPercent(line.column, form);
  const choosing = (contrast: Contrast, name: string): PlotRow["choose"] =>
    contrasts.length < 2
      ? undefined
      : {
          chosen: contrast.key === chosen?.key,
          label: t.choose(name),
          run: () => choose(contrast.key),
        };
  if (differences === "both" && chosen && !inPoints) {
    below.push({ key: "difference", name: t.difference, ...amounts(chosen), strong: true });
  }
  const alone = contrasts.length < 2 && (differences !== "both" || inPoints);
  for (const contrast of contrasts) {
    const name = calledDifference(t, contrast.name, alone);
    const common = {
      key: contrast.key,
      name: inPoints ? t.inPoints(name) : name,
      choose: choosing(contrast, name),
    };
    if (differences === "amount" && !inPoints) {
      below.push({ ...common, ...amounts(contrast) });
      continue;
    }
    const changes = pairsOf(contrast).map(({ value, base }) =>
      write.change(line.column, form, value, base, contrast.column, asked.changeDecimals ?? 0),
    );
    below.push({
      ...common,
      ...(bare && !inPoints ? { unit: t.inPercent } : {}),
      figures: changes.map(({ change, text }) => ({
        text: change === null ? NOTHING : unsigned(text),
        tone: toneOf(change, goodWhen),
      })),
    });
  }
  return { above, below };
}

/** The figures in the columns that fit, or `null`: then the plot goes with its axis. */
export function figuresView(
  asked: FiguresAsked,
  room: PlotRoom,
  write: Writers,
  environment: FormatEnvironment,
  t: FigureTexts,
  /** What else has to fit where the names go: the marks of a scale. */
  beside: readonly string[] = [],
): FiguresView | null {
  const found = stripsView(asked, [asked], room, write, environment, t, beside);
  const [rows] = found?.strips ?? [];
  if (!found || !rows) return null;
  const { strips: _one, ...table } = found;
  return { ...table, ...rows };
}

/**
 * The same with what does not fit even in the widest place for the names called in a shorter way, if it
 * has one: some dates cut in half do not say which ones they are.
 */
function briefly(
  strip: StripAsked,
  margins: TableAsked["margins"],
  room: PlotRoom,
  t: FigureTexts,
): StripAsked {
  const shorter = (contrast: Contrast): Contrast => {
    const { brief } = contrast;
    if (brief === undefined) return contrast;
    const name = t.versus(contrast.name);
    const fits = room.widthOf(name) <= splitOf(room, [name], margins).start - room.inset;
    return fits ? contrast : { ...contrast, name: brief, dated: false };
  };
  const { contrasts, chosen } = strip;
  return { ...strip, contrasts: contrasts.map(shorter), chosen: chosen && shorter(chosen) };
}

const rowsIn = (strips: readonly StripRows[]): readonly PlotRow[] =>
  strips.flatMap(({ above, below }) => [...above, ...below]);

/**
 * The figures of several drawings that go one under another and share their columns (ADR 0361): the
 * columns are as wide as the widest figure of any of them. `null` if they do not fit in any.
 */
export function stripsView(
  table: TableAsked,
  given: readonly StripAsked[],
  room: PlotRoom,
  write: Writers,
  environment: FormatEnvironment,
  t: FigureTexts,
  beside: readonly string[] = [],
): StripsView | null {
  const { keys, axis } = table;
  const asked = given.map((strip) => briefly(strip, table.margins, room, t));
  const lines = asked.flatMap((strip) => strip.lines);
  // An instant has no column of its own: how far one is from another is what a time axis says.
  if (axis?.type === "datetime" || lines.length === 0 || room.width === 0) return null;
  if (table.columns) {
    return triedView(table, asked, table.columns, room, write, environment, t, beside);
  }
  const known = new Map<readonly ColumnGroup[], readonly StripRows[]>();
  const rows = (groups: readonly ColumnGroup[]) => {
    const found =
      known.get(groups) ?? asked.map((strip) => rowsOf(strip, groups, write, environment, t));
    known.set(groups, found);
    return found;
  };
  const daily = axis?.type === "date" && dayByDay(keys);
  const gathers = lines.every((line) => canGather(line.column));
  // The names do not depend on how many rows go together: they are measured with any of them.
  const all = rowsIn(rows(keys.map((_, at) => ({ from: at, to: at }))));
  const split = splitOf(room, [...all.map(nameOf), ...beside], table.margins);
  const headsIn = (given: readonly ColumnGroup[], piled: boolean) =>
    headsOf(table, given, write, environment, { daily, piled });
  const fitted = (piled: boolean) =>
    fitGroups({
      count: keys.length,
      width: room.width - split.start - split.end,
      sizes: sizesOf(daily, gathers, table.columnDays, keys.length),
      widest: (given) => {
        const written = rowsIn(rows(given));
        const { heads } = headsIn(given, piled);
        return given.map((_, at) =>
          Math.max(
            room.widthOf(heads[at]?.text ?? ""),
            room.widthOf(heads[at]?.over ?? ""),
            room.widthOf(heads[at]?.under ?? ""),
            room.widthOf(heads[at]?.year ?? ""),
            ...written.map((row) => room.widthOf(row.figures[at]?.text ?? "")),
          ),
        );
      },
    });
  const inOneLine = fitted(false);
  const groups = inOneLine ?? fitted(true);
  if (!groups) return null;
  return { split, groups, ...headsIn(groups, inOneLine === null), strips: rows(groups) };
}

/** The widest marks a scale beside the columns may write: how much room they take. */
export function marksOf(
  lines: readonly ShownLine[],
  form: ValueForm,
  { minimum, maximum }: Pick<AxesChoice, "minimum" | "maximum">,
  write: Writers,
): readonly string[] {
  const [line] = lines;
  const values = lines.flatMap(({ values }) => values.map(toNumber));
  const ends = [...values, minimum, maximum].filter((value) => value !== null);
  if (!line || ends.length === 0) return [];
  const edges = [Math.min(0, ...ends), Math.max(...ends)];
  return edges.map(write.value(line.column, oneForm(form, edges)));
}

/** The air at each side of a figure, and of its head, in columns that are all as wide. */
const COLUMN_AIR: Readonly<Record<Fit, number>> = { whole: 3, tight: 3, narrow: 2 };
const HEAD_AIR: Readonly<Record<Fit, number>> = { whole: 3, tight: 3, narrow: 1 };

/**
 * The names where there is almost no room for them. A row on its own is called as what is said over
 * it: what is left to say is what its figures are in, and the rows under it are in the same.
 */
function narrowed({ above, below }: StripRows): StripRows {
  const [row, another] = above;
  if (!row?.unit || another) return { above, below };
  const { unit } = row;
  const [first = "", ...rest] = unit;
  return {
    above: [{ ...row, name: first.toLocaleUpperCase() + rest.join(""), unit: undefined }],
    below: below.map((one) => (one.unit === unit ? { ...one, unit: undefined } : one)),
  };
}

/** The first columns whose figures and heads fit, whole or, if not, in thousands. */
function triedView(
  { margins }: TableAsked,
  asked: readonly StripAsked[],
  columns: readonly ColumnsTried[],
  room: PlotRoom,
  write: Writers,
  environment: FormatEnvironment,
  t: FigureTexts,
  beside: readonly string[],
): StripsView | null {
  // With another drawing beside it, nothing over a row says what it is but its own name.
  const [, another] = asked;
  const splitFor = (names: readonly string[], least = 0) =>
    splitOf(room, names, margins, least, another ? LONG_NAMES : undefined);
  for (const { groups, heads, corner, needs, byRows = false } of columns) {
    for (const fit of FITS) {
      const strips = asked.map((strip) => {
        const written = rowsOf(strip, groups, write, environment, t, fit);
        return fit === "narrow" && !another && !strip.named ? narrowed(written) : written;
      });
      const own = [...strips.flatMap(({ above }) => above).map(nameOf), ...beside];
      const all = [...own, ...strips.flatMap(({ below }) => below).map(nameOf)];
      const widest = splitFor(all);
      // One that is cut in the widest column takes no room from the figures to be cut a bit less.
      const fits = (name: string) => room.widthOf(name) <= widest.start - room.inset;
      const whole = all.filter((name) => beside.includes(name) || fits(name));
      // With almost no room the names under the bars are cut, but only if whole they do not fit.
      const names =
        fit === "narrow"
          ? [splitFor(all, NARROW_NAMES), splitFor(own, NARROW_NAMES)]
          : [widest, ...(whole.length < all.length ? [splitFor(whole)] : [])];
      const widths = groups.map((_, at) => {
        const head = heads[at];
        // A name that breaks in lines already counts the padding of its head.
        const named =
          needs?.[at] ??
          Math.max(...[head?.text, head?.under, head?.year].map((one) => room.widthOf(one ?? ""))) +
            HEAD_AIR[fit] * 2;
        const figures = rowsIn(strips).map((row) => row.figures[at]?.text ?? "");
        const figure = Math.max(0, ...figures.map(room.widthOf));
        return Math.max(named, figure + COLUMN_AIR[fit] * 2);
      });
      const least = roomFor(widths, groups, byRows);
      const split = names.find(({ start, end }) => room.width - start - end >= least);
      if (split) return { split, groups, heads, corner, strips };
    }
  }
  return null;
}

/** The name of a row as wide as it is drawn, with its stroke and what its figures are in. */
const nameOf = ({ name, unit, swatch }: PlotRow) =>
  `${swatch ? "—— " : ""}${name}${unit ? ` ${unit}` : ""}`;
