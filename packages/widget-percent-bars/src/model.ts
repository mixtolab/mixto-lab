/**
 * Lo que las barras al 100 % dibujan, leído del resultado. Hay dos formas de traer las series:
 * con la ranura `series` (una dimensión: cada valor suyo es una serie, con la primera medida) o
 * sin ella (cada medida de `values` es una serie). Las filas que repiten categoría y serie se
 * suman: una composición es aditiva. Solo compone lo mayor que cero; un valor negativo no entra
 * y se cuenta en `negatives`, para decirlo. Lo que pasa del tope de barras o de series se junta
 * en «Otros».
 *
 * Un tramo se elige (ADR 0205) solo si lo dibuja una sola fila: `rows` dice cuál. Un tramo que suma
 * varias filas, o uno de «Otros», no tiene fila que declarar.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { toNumber } from "@mixto/widgets-kit/numbers";
import { capParts, cell, partKey, slotColumn, slotSize } from "@mixto/widgets-kit/parts";

export interface Category {
  /** El valor de la dimensión; en la barra de «Otros» no se usa. */
  readonly name: unknown;
  readonly rest: boolean;
}

export interface Series {
  /** El valor de la dimensión de series, o el nombre de la medida. */
  readonly name: unknown;
  /** El nombre es el de una columna de medida, no un valor de dimensión. */
  readonly fromMeasure: boolean;
  readonly rest: boolean;
  /**
   * La columna de medida que suma: con la ranura de series, la primera medida; sin ella, la suya.
   * Con ella se escribe su valor. En «Otros», la de la primera serie que junta.
   */
  readonly column: WidgetColumn | undefined;
  /**
   * Por categoría, en su orden: el valor sumado. Su parte de la barra la calcula la capa al
   * dibujar (ADR 0204), contra el total de la categoría.
   */
  readonly values: readonly number[];
  /**
   * Por categoría, en su orden: la fila de `main.rows` que dibuja ese tramo, si es una sola, o
   * `null` (suma varias, no hay ninguna o es de «Otros»).
   */
  readonly rows: readonly (number | null)[];
  /** El lugar de su medida en la ranura `values`: con la ranura de series, la primera. */
  readonly measure: number;
}

export interface PercentBarsModel {
  readonly categoryColumn: WidgetColumn | undefined;
  /** La columna de la dimensión de series; sin la ranura, `undefined`. */
  readonly seriesColumn: WidgetColumn | undefined;
  readonly categories: readonly Category[];
  readonly series: readonly Series[];
  /** Valores negativos que no entraron a ninguna barra. */
  readonly negatives: number;
}

interface Sums {
  readonly name: unknown;
  readonly fromMeasure: boolean;
  readonly column: WidgetColumn | undefined;
  readonly measure: number;
  /** Llave de categoría → suma. */
  readonly byCategory: Map<string, number>;
  /** Llave de categoría → las filas que suman algo ahí. */
  readonly rowsByCategory: Map<string, number[]>;
}

export function readPercentBars(
  main: WidgetResult,
  maxCategories: number,
  maxSeries: number,
): PercentBarsModel {
  const category = slotColumn(main, "category");
  const split = slotColumn(main, "series");
  const measures = Array.from({ length: slotSize(main, "values") }, (_, i) =>
    slotColumn(main, "values", i),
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
    if (split.index >= 0) {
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

  // Las barras: las que caben, y lo demás sumado en una.
  const bars = capParts([...categories.entries()], maxCategories);
  const slots: { name: unknown; rest: boolean; keys: string[] }[] = bars.kept.map(
    ([key, name]) => ({
      name,
      rest: false,
      keys: [key],
    }),
  );
  if (bars.over.length > 0) {
    slots.push({ name: null, rest: true, keys: bars.over.map(([key]) => key) });
  }
  const valuesOf = (sums: readonly Sums[]) =>
    slots.map((slot) =>
      slot.keys.reduce(
        (sum, key) => sum + sums.reduce((all, one) => all + (one.byCategory.get(key) ?? 0), 0),
        0,
      ),
    );
  /** La fila de cada tramo de una serie propia: la barra de «Otros» no tiene. */
  const rowsOf = (sums: Sums) =>
    slots.map((slot) => {
      const [key] = slot.keys;
      const rows = !slot.rest && key !== undefined ? sums.rowsByCategory.get(key) : undefined;
      return rows?.length === 1 ? (rows[0] ?? null) : null;
    });
  const stacked = capParts([...series.values()], maxSeries);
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
  };
}
