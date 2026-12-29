/**
 * What the donut draws, read from the result: one part per row, in the order it arrives. Only what
 * is greater than zero has size: a row without a value, at zero or negative is not drawn and is
 * counted in `skipped`, to say it. What goes past the cap of parts is gathered into a single one,
 * «Otros», together with the «rest» row the shape engine already brings.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { capParts, cell, positive, slotColumn } from "@mixto/widgets-kit/parts";

export interface Slice {
  /** The dimension value, as it arrived; in the part that gathers the others it is not used. */
  readonly name: unknown;
  readonly value: number;
  /**
   * The value as it arrived, if the part is a single row: it is written without going through
   * `Number`.
   */
  readonly raw: unknown;
  /** Its share of the total, from 0 to 1. */
  readonly share: number;
  /** It is «Otros»: what went past the cap and the «rest» of the shape engine. */
  readonly rest: boolean;
  /**
   * The row of `main.rows` it draws, if it is a single one (ADR 0205): with it, it is chosen.
   * «Otros» gathers several, or is the engine's «rest», which is not a value of the dimension: it
   * has no row.
   */
  readonly row: number | null;
}

export interface DonutModel {
  readonly categoryColumn: WidgetColumn | undefined;
  readonly valueColumn: WidgetColumn | undefined;
  readonly slices: readonly Slice[];
  readonly total: number;
  /** The total as it arrived, when it is a single row. */
  readonly rawTotal: unknown;
  /** Rows that are not drawn: without a value, at zero or negative. */
  readonly skipped: number;
}

interface Part {
  readonly name: unknown;
  readonly value: number;
  readonly raw: unknown;
  readonly rest: boolean;
  readonly row: number;
}

export function readDonut(main: WidgetResult, maxSlices: number): DonutModel {
  const category = slotColumn(main, "category");
  const value = slotColumn(main, "value");
  const own: Part[] = [];
  const rest: Part[] = [];
  let skipped = 0;
  main.rows.forEach((row, index) => {
    const raw = cell(row, value);
    const size = positive(raw);
    if (size === null) {
      skipped += 1;
      return;
    }
    const part = {
      name: cell(row, category),
      value: size,
      raw,
      rest: index === main.restRow,
      row: index,
    };
    (part.rest ? rest : own).push(part);
  });
  // The engine's «rest» takes a place: its own is cut one place earlier.
  const capped = capParts(own, maxSlices, rest.length > 0);
  const merged = [...capped.over, ...rest];
  const total = [...capped.kept, ...merged].reduce((sum, part) => sum + part.value, 0);
  const slices: Slice[] = capped.kept.map((part) => ({
    ...part,
    share: part.value / total,
  }));
  if (merged.length > 0) {
    const value = merged.reduce((sum, part) => sum + part.value, 0);
    slices.push({
      name: null,
      value,
      raw: merged.length === 1 ? merged[0]?.raw : value,
      share: value / total,
      rest: true,
      row: null,
    });
  }
  const only = slices.length === 1 ? slices[0] : undefined;
  return {
    categoryColumn: category.column,
    valueColumn: value.column,
    slices,
    total,
    rawTotal: only ? only.raw : total,
    skipped,
  };
}
