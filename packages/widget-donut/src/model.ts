/**
 * What the donut draws, read from the result: one part per row, in the order it arrives. Only what
 * is greater than zero has size: a row without a value or at zero is not drawn and is counted in
 * `skipped`, to say it. One below zero is not drawn either, but it is part of the whole: it is in
 * its figure, and then no part has a share, because those drawn add up to more. What goes past the cap of parts is gathered into a single one,
 * «Otros», together with the «rest» row the shape engine already brings.
 *
 * When the rows do not add up to their whole (an average, a person counted twice), the figure of the
 * whole is the one the source gave, no part has a share, and what goes past the cap is counted in
 * `over`: nobody knows its figure (ADR 0403).
 */
import type { WidgetColumn, WidgetData } from "@mixto/widgets";
import { toNumber } from "@mixto/widgets-kit/numbers";
import { capParts, cell, gatheredIn, positive, slotColumn } from "@mixto/widgets-kit/parts";
import { type WholeKind, wholeOf } from "@mixto/widgets-kit/wholes";

export interface Slice {
  /** The dimension value, as it arrived; in the part that gathers the others it is not used. */
  readonly name: unknown;
  readonly value: number;
  /**
   * The value as it arrived, if the part is a single row: it is written without going through
   * `Number`.
   */
  readonly raw: unknown;
  /** Its share of the total, from 0 to 1; `null` if the drawn parts do not add up to it. */
  readonly share: number | null;
  /** How much of the ring it takes, from 0 to 1. */
  readonly turn: number;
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
  /** The drawn parts add up to the whole. */
  readonly adds: boolean;
  /** The figure of the whole, as it arrived when it is one; `null` if it is not known. */
  readonly whole: unknown;
  /** How that figure was put together: a total, an average… */
  readonly kind: WholeKind;
  /** The parts past the cap that are not drawn, because nothing tells their figure together. */
  readonly over: number;
  /** Rows that are not drawn and change nothing: without a value or at zero. */
  readonly skipped: number;
  /** What is below zero and is in the whole without being drawn: how many, and how much. */
  readonly below: Below;
}

/** The rows below zero of something that is added up. */
export interface Below {
  readonly count: number;
  /** What they add up to: zero or less. */
  readonly value: number;
}

interface Part {
  readonly name: unknown;
  readonly value: number;
  readonly raw: unknown;
  readonly rest: boolean;
  readonly row: number;
}

export function readDonut(data: WidgetData, maxSlices: number): DonutModel {
  const { main } = data;
  const told = wholeOf(data, "whole", "value");
  const category = slotColumn(main, "category");
  const value = slotColumn(main, "value");
  const own: Part[] = [];
  const rest: Part[] = [];
  let skipped = 0;
  let below: Below = { count: 0, value: 0 };
  main.rows.forEach((row, index) => {
    const raw = cell(row, value);
    const size = positive(raw);
    if (size === null) {
      const number = toNumber(raw) ?? 0;
      if (number < 0 && told.adds) {
        below = { count: below.count + 1, value: below.value + number };
      } else {
        skipped += 1;
      }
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
  // The engine's «rest» alone brings its own figure; gathered here with others, nobody knows it.
  const unknown = !told.adds && merged.length > 1;
  const drawn = unknown ? capped.kept : [...capped.kept, ...merged];
  const total = drawn.reduce((sum, part) => sum + part.value, 0);
  const adds = told.adds && below.count === 0;
  const sizeOf = (value: number) => ({
    turn: value / total,
    share: adds ? value / total : null,
  });
  const slices: Slice[] = capped.kept.map((part) => ({ ...part, ...sizeOf(part.value) }));
  if (merged.length > 0 && !unknown) {
    const value = merged.reduce((sum, part) => sum + part.value, 0);
    slices.push({
      name: null,
      value,
      raw: merged.length === 1 ? merged[0]?.raw : value,
      ...sizeOf(value),
      rest: true,
      row: null,
    });
  }
  const only = slices.length === 1 && below.count === 0 ? slices[0] : undefined;
  return {
    categoryColumn: category.column,
    valueColumn: value.column,
    slices,
    adds,
    whole: told.adds ? (only ? only.raw : total + below.value) : told.figure,
    kind: told.kind,
    over: unknown ? capped.over.length + (rest.length > 0 ? gatheredIn(main) : 0) : 0,
    skipped,
    below,
  };
}
