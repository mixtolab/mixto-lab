/**
 * What arrives, put as the parts of something (ADR 0441). Split once, they are those of a single bar;
 * split again, by another dimension or in several measures, each one is a bar with its own. However
 * they come, from here on a part is a part: its name, its figure and the one before.
 */
import type { WidgetColumn, WidgetComparison, WidgetData, WidgetResult } from "@mixto/widgets";
import { columnLabel } from "@mixto/widgets-kit/name";
import { toNumber } from "@mixto/widgets-kit/numbers";
import {
  cell,
  gatheredIn,
  partKey,
  type SlotColumn,
  slotColumn,
  slotSize,
} from "@mixto/widgets-kit/parts";
import type { Source } from "@mixto/widgets-kit/parts/view";
import { wholeOf } from "@mixto/widgets-kit/wholes";

/** `one`: a bar, and its stretches are the parts. `several`: one for each value of the category. */
export interface Shaped {
  readonly kind: "one" | "several";
  /** What each part is over all the bars: with a single one, it is what is drawn. */
  readonly parts: WidgetData;
  /** What each part is in each bar, with the bar in the slot `within`. */
  readonly cells: WidgetResult | null;
  /** What each bar is, when the source said it. */
  readonly bars: WidgetResult | null;
  /** Of which row and which field of what arrived each row of the cells is. */
  readonly sourceOf: (row: number) => Source;
  /** The same of those of `parts`; without it, they are not rows of what arrived. */
  readonly partSource: ((row: number) => Source) | undefined;
  /** The rows of the cells that are of the bar the result had already gathered. */
  readonly gathered: readonly number[];
  /** And how many bars that one gathers. */
  readonly cutBars: number;
  /** What is known of the parts over all the bars can be added up from them. */
  readonly gathers: boolean;
  /** What is known of each part over all the bars is right. */
  readonly totals: boolean;
  /** The parts of a bar do not add up to it: there is no 100 % to draw. */
  readonly apart: boolean;
  /** Its measures: in two currencies there is no bar. */
  readonly measures: readonly (WidgetColumn | undefined)[];
}

/** What a column made here is called: no column of a page can be called like this. */
const MEASURE = "#measure";
const FIGURE = "#figure";

type Renamed = Readonly<Record<string, string>>;
/** The same rows with each slot called as a part needs it. */
function renamed(result: WidgetResult, names: Renamed): WidgetResult {
  const slots = Object.entries(names).flatMap(([to, from]) => {
    const fields = result.slots[from];
    return fields === undefined || fields.length === 0 ? [] : [[to, fields.slice(0, 1)] as const];
  });
  return { ...result, slots: Object.fromEntries(slots) };
}

/** Each measure of a row in a row of its own. They add up because somebody put them side by side. */
function measuresAsRows(result: WidgetResult, nameOf: (at: number) => string): WidgetResult {
  const fields = result.slots.values ?? [];
  const columns = fields.map((_, at) => slotColumn(result, "values", at));
  const category = result.slots.category ?? [];
  const { comparison } = result;
  const [first] = columns;
  return {
    ...result,
    columns: [
      ...result.columns,
      { name: MEASURE, type: "text", role: "dimension" },
      {
        ...(first?.column ?? { type: "decimal", role: "measure" }),
        name: FIGURE,
        label: undefined,
        agg: "sum",
        divided: undefined,
      } as WidgetColumn,
    ],
    rows: result.rows.flatMap((row) =>
      columns.map((column, at) => [...row, nameOf(at), cell(row, column)]),
    ),
    slots: { category: [MEASURE], within: category, value: [FIGURE] },
    restRow: null,
    rowsBeforeLimit: result.rowsBeforeLimit * columns.length,
    comparison: comparison && beforeAsRows(comparison, fields),
  };
}

/** What each of them was worth; unless all of them are known, nobody knows how the bar was. */
function beforeAsRows(
  comparison: NonNullable<WidgetResult["comparison"]>,
  fields: readonly string[],
): WidgetResult["comparison"] {
  if ("failed" in comparison) return comparison;
  const places = fields.map((field) => comparison.measures.indexOf(field));
  if (places.includes(-1) || comparison.against.kind === "measure") return undefined;
  const values: WidgetComparison["values"] = comparison.values.flatMap((row) =>
    places.map((at) => [row[at] ?? null]),
  );
  return { ...comparison, measures: [FIGURE], values };
}

/** `name`: what a measure without a label is called. */
export function shapeOf(data: WidgetData, name: (number: number) => string): Shaped {
  const { main } = data;
  const count = slotSize(main, "values");
  const columns = Array.from({ length: count }, (_, at) => slotColumn(main, "values", at));
  const split = slotSize(main, "series") > 0;
  const wholes = data.wholes ?? {};
  const whole = (key: string) => (Object.hasOwn(wholes, key) ? wholes[key] : undefined);
  const given = (pairs: Readonly<Record<string, WidgetResult | null | undefined>>) => ({
    wholes: Object.fromEntries(
      Object.entries(pairs).flatMap(([key, one]) => (one === undefined ? [] : [[key, one]])),
    ),
  });
  const named = (result: WidgetResult | null | undefined, names: Renamed) =>
    result ? renamed(result, names) : result;
  const field = main.slots.values?.[0];
  const same = (row: number): Source => ({ row, field });

  if (split || count < 2) {
    const own: Renamed = { category: split ? "series" : "category", value: "values" };
    const cells = split ? renamed(main, { ...own, within: "category" }) : null;
    return {
      kind: split ? "several" : "one",
      parts: {
        main: cells ?? renamed(main, own),
        extra: {},
        ...given({
          whole: named(whole("whole"), own),
          ...(split ? { parts: named(whole("series"), own) } : {}),
        }),
      },
      cells,
      bars: split ? (named(whole("bars"), { within: "category", value: "values" }) ?? null) : null,
      sourceOf: same,
      partSource: split ? undefined : same,
      gathered: [],
      cutBars: 0,
      gathers: wholeOf(data, "series", "values", { by: split ? "series" : null }).adds,
      totals: true,
      apart: split && !wholeOf(data, "bars", "values", { by: "category" }).adds,
      measures: columns.slice(0, 1).map(({ column }) => column),
    };
  }

  const nameOf = (at: number) => columnLabel(columns[at]?.column, name(at + 1));
  const rows = measuresAsRows(main, nameOf);
  const all = whole("whole");
  const told = all && measuresAsRows({ ...all, slots: { values: all.slots.values ?? [] } }, nameOf);
  const gathers = columns.every(
    (_, position) => wholeOf(data, "series", "values", { position }).adds,
  );
  return {
    kind: "several",
    // What is not added up over several bars is the one the source told of all of them.
    parts: { main: told || rows, extra: {} },
    cells: rows,
    bars: null,
    sourceOf: (row) => ({
      row: Math.floor(row / count),
      field: main.slots.values?.[row % count],
    }),
    partSource: undefined,
    gathered: main.restRow === null ? [] : columns.map((_, at) => (main.restRow ?? 0) * count + at),
    cutBars: gatheredIn(main),
    gathers,
    totals: gathers || Boolean(told),
    // Two measures of a row are put side by side by whoever built it; two rows of a bar are not.
    apart: !gathers && repeats(main, slotColumn(main, "category")),
    measures: columns.map(({ column }) => column),
  };
}

/** Some bar comes in more than one row. */
const repeats = ({ rows }: WidgetResult, by: SlotColumn): boolean =>
  new Set(rows.map((row) => partKey(cell(row, by)))).size < rows.length;

/** How many figures are below zero: they are in no bar. */
export function belowZero({ rows, slots, columns }: WidgetResult): number {
  const places = (slots.values ?? []).map((field) =>
    columns.findIndex(({ name }) => name === field),
  );
  const own = slots.series?.length ? places.slice(0, 1) : places;
  return rows.reduce(
    (sum, row) => sum + own.filter((at) => (toNumber(row[at]) ?? 0) < 0).length,
    0,
  );
}
