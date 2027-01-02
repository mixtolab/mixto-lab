/**
 * What the 100 % bars draw, read from the result. There are two ways of bringing the series: with
 * the `series` slot (a dimension: each of its values is a series, with the first measure) or
 * without it (each measure of `values` is a series). Rows that repeat category and series are added
 * up. Only what is greater than zero composes; a negative value does not enter and is counted in
 * `negatives`, to say it. What goes past the cap of bars or series is gathered into «Otros».
 *
 * A bar is only 100 % of something if its parts add up to it (ADR 0403): with the series slot the
 * source says so, and `apart` is that they do not. The bars past the cap are only gathered when the
 * same series adds up over several bars; if not, they are counted in `over`.
 *
 * A segment is chosen (ADR 0205) only if a single row draws it: `rows` says which. A segment that
 * adds several rows, or one of «Otros», has no row to declare.
 */
import type { WidgetColumn, WidgetData } from "@mixto/widgets";
import { toNumber } from "@mixto/widgets-kit/numbers";
import {
  capParts,
  cell,
  partKey,
  slotColumn,
  slotSize,
  valuesAsTheyGo,
} from "@mixto/widgets-kit/parts";
import { wholeOf } from "@mixto/widgets-kit/wholes";

export interface Category {
  /** The dimension value; in the «Otros» bar it is not used. */
  readonly name: unknown;
  readonly rest: boolean;
}

export interface Series {
  /** The value of the series dimension, or the name of the measure. */
  readonly name: unknown;
  /** The name is that of a measure column, not a dimension value. */
  readonly fromMeasure: boolean;
  readonly rest: boolean;
  /**
   * The measure column it adds: with the series slot, the first measure; without it, its own. Its
   * value is written with it. In «Otros», that of the first series it gathers.
   */
  readonly column: WidgetColumn | undefined;
  /**
   * Per category, in their order: the added value. Its share of the bar is calculated by the layer
   * on drawing (ADR 0204), against the category total.
   */
  readonly values: readonly number[];
  /**
   * Per category, in their order: the row of `main.rows` that draws that segment, if it is a single
   * one, or `null` (it adds several, there is none or it is of «Otros»).
   */
  readonly rows: readonly (number | null)[];
  /** The place of its measure in the `values` slot: with the series slot, the first. */
  readonly measure: number;
}

export interface PercentBarsModel {
  readonly categoryColumn: WidgetColumn | undefined;
  /** The column of the series dimension; without the slot, `undefined`. */
  readonly seriesColumn: WidgetColumn | undefined;
  readonly categories: readonly Category[];
  readonly series: readonly Series[];
  /** Negative values that entered no bar. */
  readonly negatives: number;
  /** The parts of a bar do not add up to it: there is no 100 % to draw. */
  readonly apart: boolean;
  /** The bars past the cap that are not drawn, because nothing tells their figure together. */
  readonly over: number;
}

interface Sums {
  readonly name: unknown;
  readonly fromMeasure: boolean;
  readonly column: WidgetColumn | undefined;
  readonly measure: number;
  /** Category key → sum. */
  readonly byCategory: Map<string, number>;
  /** Category key → the rows that add something there. */
  readonly rowsByCategory: Map<string, number[]>;
}

export function readPercentBars(
  data: WidgetData,
  maxCategories: number,
  maxSeries: number,
): PercentBarsModel {
  const { main } = data;
  const category = slotColumn(main, "category");
  const split = slotColumn(main, "series");
  const measures = Array.from({ length: slotSize(main, "values") }, (_, i) =>
    slotColumn(main, "values", i),
  );
  const divided = split.index >= 0;
  /** What is drawn adds up over several bars: each series on its own. */
  const by = divided ? "series" : null;
  const gathers = (divided ? measures.slice(0, 1) : measures).every(
    (_, position) => wholeOf(data, "series", "values", { by, position }).adds,
  );
  const categories = new Map<string, unknown>();
  const series = new Map<string, Sums>();
  let negatives = 0;
  const add = (
    key: string,
    name: unknown,
    from: { measure: boolean; column: WidgetColumn | undefined; index: number },
    at: string,
    raw: unknown,
    row: number,
  ) => {
    const found = series.get(key) ?? {
      name,
      fromMeasure: from.measure,
      column: from.column,
      measure: from.index,
      byCategory: new Map<string, number>(),
      rowsByCategory: new Map<string, number[]>(),
    };
    series.set(key, found);
    const number = toNumber(raw);
    if (number !== null && number < 0) negatives += 1;
    const size = number !== null && number > 0 ? number : 0;
    found.byCategory.set(at, (found.byCategory.get(at) ?? 0) + size);
    if (size > 0) found.rowsByCategory.set(at, [...(found.rowsByCategory.get(at) ?? []), row]);
  };
  for (const [index, row] of main.rows.entries()) {
    const name = cell(row, category);
    const at = partKey(name);
    if (!categories.has(at)) categories.set(at, name);
    if (divided) {
      const first = measures[0];
      const value = cell(row, split);
      if (first) {
        const from = { measure: false, column: first.column, index: 0 };
        add(partKey(value), value, from, at, cell(row, first), index);
      }
    } else {
      measures.forEach((measure, i) => {
        const from = { measure: true, column: measure.column, index: i };
        add(`measure:${i}`, measure.column?.name ?? null, from, at, cell(row, measure), index);
      });
    }
  }

  // The bars: those that fit, and the rest added into one.
  const bars = capParts([...categories.entries()], maxCategories);
  const slots: { name: unknown; rest: boolean; keys: string[] }[] = bars.kept.map(
    ([key, name]) => ({
      name,
      rest: false,
      keys: [key],
    }),
  );
  if (bars.over.length > 0 && gathers) {
    slots.push({ name: null, rest: true, keys: bars.over.map(([key]) => key) });
  }
  const valuesOf = (sums: readonly Sums[]) =>
    slots.map((slot) =>
      slot.keys.reduce(
        (sum, key) => sum + sums.reduce((all, one) => all + (one.byCategory.get(key) ?? 0), 0),
        0,
      ),
    );
  /** The row of each segment of a series of its own: the «Otros» bar has none. */
  const rowsOf = (sums: Sums) =>
    slots.map((slot) => {
      const [key] = slot.keys;
      const rows = !slot.rest && key !== undefined ? sums.rowsByCategory.get(key) : undefined;
      return rows?.length === 1 ? (rows[0] ?? null) : null;
    });
  const order = divided ? [...valuesAsTheyGo(main, split, category).keys()] : [...series.keys()];
  const stacked = capParts(
    order.flatMap((key) => series.get(key) ?? []),
    maxSeries,
  );
  const drawn: Series[] = stacked.kept.map((sums) => ({
    name: sums.name,
    fromMeasure: sums.fromMeasure,
    column: sums.column,
    rest: false,
    values: valuesOf([sums]),
    rows: rowsOf(sums),
    measure: sums.measure,
  }));
  if (stacked.over.length > 0) {
    drawn.push({
      name: null,
      fromMeasure: false,
      column: stacked.over[0]?.column,
      rest: true,
      values: valuesOf(stacked.over),
      rows: slots.map(() => null),
      measure: stacked.over[0]?.measure ?? 0,
    });
  }
  return {
    categoryColumn: category.column,
    seriesColumn: split.column,
    categories: slots.map((slot) => ({
      name: slot.name,
      rest: slot.rest,
    })),
    series: drawn,
    negatives,
    // Two measures of the same row are what whoever built it puts side by side. Two rows of one bar
    // are parts of it only if the source says the same of both together.
    apart: divided
      ? !wholeOf(data, "bars", "values", { by: "category" }).adds
      : categories.size < main.rows.length && !gathers,
    over: gathers ? 0 : bars.over.length,
  };
}
