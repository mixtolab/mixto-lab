/**
 * The parts of a composition or relationship chart (ADR 0193): reading the column of a slot,
 * grouping by the value of a dimension, keeping what can be drawn and gathering what goes past a
 * cap. No value is written here: that belongs to `numbers.ts`.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { slotIndex, toNumber } from "./numbers";

export interface SlotColumn {
  /** The place of the column in each row, or -1 if the slot does not bring that field. */
  readonly index: number;
  readonly column: WidgetColumn | undefined;
}

/** The column a field of a slot takes. */
export function slotColumn(result: WidgetResult, slot: string, position = 0): SlotColumn {
  const index = slotIndex(result, slot, position);
  return { index, column: result.columns[index] };
}

/** How many fields a slot brings. */
export function slotSize(result: WidgetResult, slot: string): number {
  return result.slots[slot]?.length ?? 0;
}

/** How many parts the «rest» row of the engine gathers: as many as it cut, and not one. */
export const gatheredIn = ({ rows, rowsBeforeLimit }: WidgetResult): number =>
  Math.max(1, rowsBeforeLimit - (rows.length - 1));

/** The value of a row in a column; `undefined` if the slot is not there. */
export function cell(row: readonly unknown[], at: SlotColumn): unknown {
  return at.index < 0 ? undefined : row[at.index];
}

/** A number greater than zero, or `null`: the only thing that has size in a composition. */
export function positive(value: unknown): number | null {
  const number = toNumber(value);
  return number !== null && number > 0 ? number : null;
}

/**
 * The key of a dimension value for grouping: two values are the same part only if they are of the
 * same type and are written the same (`1` and `"1"` are not; `null` is a part of its own).
 */
export function partKey(value: unknown): string {
  return value === null || value === undefined ? "null" : `${typeof value}:${String(value)}`;
}

/**
 * Where each value of a column goes, if its model says an order for them (ADR 0462): Monday before Friday.
 * `null` if it says none. A value it does not name goes last.
 */
export function placeIn(column: WidgetColumn | undefined): ((value: unknown) => number) | null {
  const { ordered } = column ?? {};
  if (ordered === undefined) return null;
  const places = new Map(ordered.map((value, at) => [partKey(value), at]));
  return (value) => places.get(partKey(value)) ?? places.size;
}

/**
 * The values of one of the two dimensions of a result, each once, as they come. The rows go by one of the
 * two, and for the other the first to appear says nothing of its order: what opens first on a Sunday would
 * go ahead of the Monday. Its model says it, unless the rows were asked for in another way.
 */
export function valuesAsTheyGo(
  { rows }: WidgetResult,
  at: SlotColumn,
  beside: SlotColumn,
): ReadonlyMap<string, unknown> {
  const place = placeIn(at.column);
  const found = new Map<string, unknown>();
  const others = new Set<string>();
  /** Each value comes in one go: the rows may go by it. */
  let [own, other] = [true, true];
  let [up, down] = [false, false];
  let before: { readonly key: string; readonly other: string; readonly place: number } | null =
    null;
  for (const row of rows) {
    const value = cell(row, at);
    const now = {
      key: partKey(value),
      other: partKey(cell(row, beside)),
      place: place?.(value) ?? 0,
    };
    if (!found.has(now.key)) found.set(now.key, value);
    else if (before?.key !== now.key) own = false;
    if (!others.has(now.other)) others.add(now.other);
    else if (before?.other !== now.other) other = false;
    if (before?.other === now.other) {
      if (now.place > before.place) up = true;
      if (now.place < before.place) down = true;
    }
    before = now;
  }
  // They go by this one: it comes as it was asked for. Or they go by something else, neither way.
  if (place === null || (own && !other) || (up && down)) return found;
  if (own && !up && !down) return found;
  const turn = down ? -1 : 1;
  return new Map([...found].sort(([, a], [, b]) => (place(a) - place(b)) * turn));
}

export interface Capped<T> {
  /** What is drawn as is, in the order it arrived. */
  readonly kept: readonly T[];
  /** What went past the cap: whoever draws gathers it into a single part («Otros») or counts it. */
  readonly over: readonly T[];
}

/**
 * Leaves at most `limit` parts in sight. If there are more, the first `limit - 1` stay and the rest
 * goes in `over`, to be gathered into one: that way more than `limit` are never drawn. With `limit`
 * less than 1 none is left. `merged` says that the gathering part already exists (the «rest» of the
 * shape engine) and takes its place even if nothing goes past the cap.
 */
export function capParts<T>(parts: readonly T[], limit: number, merged = false): Capped<T> {
  const room = Math.max(0, Math.floor(limit));
  if (!merged && parts.length <= room) return { kept: parts, over: [] };
  const keep = Math.max(0, room - 1);
  return { kept: parts.slice(0, keep), over: parts.slice(keep) };
}

/** An integer of an option within its limits, or the factory one. */
export function intOf(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

/**
 * A short text of an option, as it arrived, or `null`. An empty or all-space text is a text:
 * whoever draws it asks with `written` whether it says something.
 */
export function textOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

/** The text if it says something, or `null`. */
export function written(text: string | null): string | null {
  return text !== null && text.trim().length > 0 ? text : null;
}

/** A finite number of an option, or `null`. */
export function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
