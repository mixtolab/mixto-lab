/**
 * What a line says in figures (ADR 0335): its value in each column, what it is compared with and by
 * how much it differs. It writes nothing on the screen: `component.tsx` lays it out, and with what
 * the person who builds the page chose, never with what the data is about.
 */
import { calendarWriter } from "@mixto/core/calendar";
import {
  currencyDecimals,
  currencySign,
  type FormatEnvironment,
  type ValueFormat,
} from "@mixto/core/format";
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { chartShape } from "@mixto/widgets-kit/chart-shape";
import type { GoodWhen, ValueForm } from "@mixto/widgets-kit/choices";
import {
  type ColumnDays,
  type ColumnGroup,
  canGather,
  canTotal,
  dayByDay,
  decimalsIn,
  fitGroups,
  gather,
  gatherPair,
  sizesOf,
  toDecimals,
} from "@mixto/widgets-kit/columns";
import { comparedValue, slotIndex, toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import {
  type FigureTone,
  type PlotFigure,
  type PlotHead,
  type PlotRoom,
  type PlotRow,
  type PlotSplit,
  splitOf,
  toneOf,
} from "@mixto/widgets-kit/plot-columns";
import type { MarginsChoice, SeriesPart } from "@mixto/widgets-kit/series";
import type { Differences } from "./options";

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

/** What `part` is compared with: the period of the query first, and then the quiet lines. */
export function contrastsOf(
  main: WidgetResult,
  part: SeriesPart,
  quiet: readonly SeriesPart[],
  period: { readonly name: string; readonly lead: string } | null,
  comparable: Writers["comparable"],
): readonly Contrast[] {
  const own = measureOf(main, part.slot, part.position);
  const field = main.slots[part.slot]?.[part.position] ?? "";
  const found: Contrast[] = [];
  const values = main.rows.map((_, row) => comparedValue(main, row, field));
  if (period && values.some((value) => toNumber(value) !== null)) {
    found.push({ key: "comparison", ...period, position: null, column: own.column, values });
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
  /** Of the rows that have both: with some missing on either side, the rest is not compared. */
  readonly pair: { readonly value: unknown; readonly base: unknown } | null;
  /** Whether some row of the figure has nothing to be compared with. */
  readonly partial: boolean;
}

/** The total of a line, or its last value when it has none: an average is not added up. */
export function summaryOf(
  { column, values }: Measure,
  contrast: Measure | null,
  how: "total" | "last",
): Summary | null {
  const last = values.findLastIndex((value) => toNumber(value) !== null);
  if (last < 0) return null;
  if (how === "last" || !canTotal(column)) {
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
  const pair = contrast ? gatherPair(column, values, contrast.values, all) : null;
  const both = pair !== null && toNumber(pair.value) !== null ? pair : null;
  return {
    value: gather(column, values, all),
    row: null,
    pair: both,
    partial:
      both !== null &&
      values.some(
        (value, row) => toNumber(value) !== null && toNumber(contrast?.values[row]) === null,
      ),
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
}

export function rowShape(
  column: WidgetColumn | undefined,
  form: ValueForm,
  figures: readonly unknown[],
  { currency, locale }: FormatEnvironment,
): RowShape {
  const largest = figures.reduce<number>((top, v) => Math.max(top, Math.abs(toNumber(v) ?? 0)), 0);
  const shape = chartShape(column, form, largest);
  if (shape?.kind === "number" && shape.unit !== undefined) {
    return { shape: { ...shape, unit: undefined }, unit: shape.unit };
  }
  if (shape?.kind !== "currency") return { shape, unit: undefined };
  const own = shape.currency ?? currency;
  if (own === undefined) return { shape, unit: undefined };
  const decimals = shape.decimals ?? (shape.compact ? null : currencyDecimals(own));
  return {
    shape: { kind: "number", decimals, compact: shape.compact },
    unit: currencySign(own, locale),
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
}

export interface FiguresAsked {
  readonly lines: readonly ShownLine[];
  /** Of the only line there is; with several, none. */
  readonly contrasts: readonly Contrast[];
  readonly chosen: Contrast | null;
  readonly choose: (key: string) => void;
  readonly differences: Differences;
  /** The row of each line with its values. */
  readonly showValues: boolean;
  readonly columnDays: ColumnDays;
  /** Those of the percentages; `null`, none. */
  readonly changeDecimals: number | null;
  readonly goodWhen: GoodWhen;
  readonly form: ValueForm;
  readonly keys: readonly unknown[];
  readonly axis: WidgetColumn | undefined;
  /** What a person wrote for the names and for what is after the last column. */
  readonly margins: Pick<MarginsChoice, "left" | "right">;
}

/** The texts of the rows, in the language of the screen. */
export interface FigureTexts {
  readonly difference: string;
  readonly versus: (name: string) => string;
  /** A name whose figures go in percentage points. */
  readonly inPoints: (name: string) => string;
  readonly choose: (name: string) => string;
}

export interface FiguresView {
  readonly split: PlotSplit;
  readonly groups: readonly ColumnGroup[];
  readonly heads: readonly PlotHead[];
  readonly corner: string | null;
  readonly above: readonly PlotRow[];
  readonly below: readonly PlotRow[];
}

/** The heads of the columns: a day by its number, and the rest as it is written on an axis. */
export function headsOf(
  { keys, axis }: Pick<FiguresAsked, "keys" | "axis">,
  groups: readonly ColumnGroup[],
  write: Writers,
  locale: string,
  daily = dayByDay(keys),
  /** The first day of a column over the last one, when one beside the other does not fit. */
  piled = false,
): { readonly heads: readonly PlotHead[]; readonly corner: string | null } {
  const text = write.of(axis);
  const said = (key: unknown) => text(key === "" ? null : key);
  if (axis?.type !== "date" || keys.some((key) => typeof key !== "string" || key === "")) {
    return {
      heads: groups.map(({ from }) => ({ text: said(keys[from]), full: said(keys[from]) })),
      corner: null,
    };
  }
  const calendar = calendarWriter(locale);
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
      corner: calendar.months(first, last),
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
      corner: calendar.months(first, last),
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

function rowsOf(
  asked: FiguresAsked,
  groups: readonly ColumnGroup[],
  write: Writers,
  environment: FormatEnvironment,
  t: FigureTexts,
): Pick<FiguresView, "above" | "below"> {
  const { lines, contrasts, chosen, choose, differences, goodWhen, form } = asked;
  const row = (
    column: WidgetColumn | undefined,
    figures: readonly unknown[],
    toneAt: (at: number) => FigureTone | undefined,
    // The amounts of a difference are written as what they are the difference of.
    { withSign = false, like = figures }: { withSign?: boolean; like?: readonly unknown[] } = {},
  ) => {
    const { shape, unit } = rowShape(column, form, like, environment);
    const text = write.inShape(withSign ? signed(shape) : shape);
    return {
      unit,
      figures: figures.map(
        (value, at): PlotFigure => ({
          text: toNumber(value) === null ? NOTHING : text(value),
          tone: toNumber(value) === null ? "quiet" : toneAt(at),
        }),
      ),
    };
  };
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
      ...row(
        line.column,
        groups.map((group) => gather(line.column, values, group)),
        // What has not happened yet is not said as loud as what has.
        (at) => (part[at] ? "quiet" : undefined),
      ),
    };
  });
  const [line, another] = lines;
  if (!line || another || contrasts.length === 0 || differences === "none") {
    return { above, below: [] };
  }
  const pairsOf = (contrast: Contrast) =>
    groups.map((group) => gatherPair(line.column, line.values, contrast.values, group));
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
  const below: PlotRow[] = [];
  if (differences === "both" && chosen && !inPoints) {
    below.push({ key: "difference", name: t.difference, ...amounts(chosen), strong: true });
  }
  for (const contrast of contrasts) {
    const name = t.versus(contrast.name);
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
      figures: changes.map(({ change, text }) => ({
        text: change === null ? NOTHING : text,
        tone: contrast.key === chosen?.key ? toneOf(change, goodWhen) : "quiet",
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
  const { keys, axis, lines } = asked;
  // An instant has no column of its own: how far one is from another is what a time axis says.
  if (axis?.type === "datetime" || lines.length === 0 || room.width === 0) return null;
  const { locale } = environment;
  const known = new Map<readonly ColumnGroup[], ReturnType<typeof rowsOf>>();
  const rows = (groups: readonly ColumnGroup[]) => {
    const found = known.get(groups) ?? rowsOf(asked, groups, write, environment, t);
    known.set(groups, found);
    return found;
  };
  const daily = axis?.type === "date" && dayByDay(keys);
  const gathers = lines.every((line) => canGather(line.column));
  // The names do not depend on how many rows go together: they are measured with any of them.
  const all = rows(keys.map((_, at) => ({ from: at, to: at })));
  const split = splitOf(
    room,
    [
      ...[...all.above, ...all.below].map(
        ({ name, unit, swatch }) => `${swatch ? "—— " : ""}${name}${unit ? ` ${unit}` : ""}`,
      ),
      ...beside,
    ],
    asked.margins,
  );
  const headsIn = (given: readonly ColumnGroup[], piled: boolean) =>
    headsOf(asked, given, write, locale, daily, piled);
  const fitted = (piled: boolean) =>
    fitGroups({
      count: keys.length,
      width: room.width - split.start - split.end,
      sizes: sizesOf(daily, gathers, asked.columnDays, keys.length),
      widest: (given) => {
        const { above, below } = rows(given);
        const { heads } = headsIn(given, piled);
        return given.map((_, at) =>
          Math.max(
            room.widthOf(heads[at]?.text ?? ""),
            room.widthOf(heads[at]?.over ?? ""),
            ...[...above, ...below].map((row) => room.widthOf(row.figures[at]?.text ?? "")),
          ),
        );
      },
    });
  const inOneLine = fitted(false);
  const groups = inOneLine ?? fitted(true);
  if (!groups) return null;
  return { split, groups, ...headsIn(groups, inOneLine === null), ...rows(groups) };
}
