/**
 * Looking at some of the rows of a table (ADR 0392): what was chosen of each column in its drawing,
 * and which rows meet all of it. It is said in values and not in bars: it is the same when other rows
 * are read, and the source understands it.
 */
import type { DatasetColumnType } from "@mixto/core";
import { isLess, type PieceUnit, placeOf } from "./column-pieces";
import type { ColumnSketch } from "./column-sketch";
import { LOOKED_TEXT_MAX, type RowLookDto } from "./looks-api";
import { cellsOf, type TableRows } from "./table-rows";

/** What was chosen of one column, by its place: its name may repeat. */
export interface Look {
  readonly at: number;
  readonly unit: PieceUnit | null;
  readonly of: RowLookDto;
}

type Stretch = Extract<RowLookDto, { kind: "stretch" }>;

const isOrdered = (type: DatasetColumnType): type is Stretch["type"] =>
  !["text", "boolean", "json", "binary"].includes(type);

/** What some bars of a column say, one after the other. */
export function lookAt(
  at: number,
  { name, type }: { readonly name: string; readonly type: DatasetColumnType },
  sketch: ColumnSketch,
  [first, last]: readonly [number, number],
): Look | null {
  const column = name;
  if (sketch.kind === "range" && isOrdered(type)) {
    const from = sketch.edges[first];
    if (from === undefined) return null;
    const to = sketch.edges[last + 1] ?? sketch.end;
    return { at, unit: sketch.unit, of: { kind: "stretch", column, type, from, to } };
  }
  if (sketch.kind === "values" && (type === "text" || type === "boolean")) {
    const values = sketch.top.slice(first, last + 1).map((one) => one.value);
    if (values.length === 0 || values.some((one) => one.length > LOOKED_TEXT_MAX)) return null;
    return { at, unit: null, of: { kind: "values", column, type, values } };
  }
  return null;
}

/** With one more bar of the same column, or without it if it was there. `null`: nothing is left. */
export function withBar(look: Look, sketch: ColumnSketch, bar: number): Look | null {
  const { of } = look;
  if (of.kind === "values" && sketch.kind === "values") {
    const value = sketch.top[bar]?.value;
    if (value === undefined) return look;
    const values = of.values.includes(value)
      ? of.values.filter((one) => one !== value)
      : [...of.values, value];
    return values.length === 0 ? null : { ...look, of: { ...of, values } };
  }
  if (of.kind !== "stretch" || sketch.kind !== "range") return look;
  // A stretch has no holes: it reaches up to there.
  const chosen = barsOf(look, sketch);
  const all = [...chosen, bar];
  return lookAt(look.at, { name: of.column, type: of.type }, sketch, [
    Math.min(...all),
    Math.max(...all),
  ]);
}

/** Whether a value is among what was chosen. */
function meets(of: RowLookDto): (value: unknown) => boolean {
  if (of.kind === "values") {
    const values = new Set(of.values);
    return (value) => value !== null && value !== undefined && values.has(String(value));
  }
  const { from, to, type } = of;
  const first = placeOf(from, type) ?? Number.NEGATIVE_INFINITY;
  const last = placeOf(to, type) ?? Number.POSITIVE_INFINITY;
  return (value) => {
    const place = placeOf(value, type);
    if (place === null || place < first || place > last) return false;
    if (place === first && isLess(value, from)) return false;
    return place < last || isLess(value, to);
  };
}

/** Which bars of a column are inside what was chosen of it. */
export function barsOf({ of }: Look, sketch: ColumnSketch): readonly number[] {
  const inside = meets(of);
  const starts: readonly unknown[] =
    sketch.kind === "range"
      ? sketch.edges
      : sketch.kind === "values"
        ? sketch.top.map((one) => one.value)
        : [];
  return starts.flatMap((start, bar) => (inside(start) ? [bar] : []));
}

/**
 * What each date with time brings in the rows that are seen: an instant or the time of a clock. Looking for some of
 * them in the whole table is asked with it, because its columns alone do not say it. One without a value is left out.
 */
export function datetimesSeen(
  table: Pick<TableRows, "columns" | "rows" | "own">,
): Record<string, "instant" | "wall"> {
  return Object.fromEntries(
    table.columns.flatMap(({ name, type }, at) => {
      if (type !== "datetime") return [];
      const cells = cellsOf(table, at);
      const first = table.rows.findIndex((_, row) => typeof cells(row) === "string");
      if (first < 0) return [];
      return [[name, String(cells(first)).endsWith("Z") ? "instant" : "wall"] as const];
    }),
  );
}

/** The place of each row that meets everything that was chosen. */
export function rowsLooked(
  table: Pick<TableRows, "columns" | "rows" | "own">,
  looks: readonly Look[],
): Uint32Array {
  const tests = looks.map(({ at, of }) => ({ cells: cellsOf(table, at), inside: meets(of) }));
  const found = new Uint32Array(table.rows.length);
  let count = 0;
  for (let row = 0; row < table.rows.length; row += 1) {
    if (!tests.every(({ cells, inside }) => inside(cells(row)))) continue;
    found[count] = row;
    count += 1;
  }
  return found.subarray(0, count);
}

export const sameLook = (one: Look, other: Look): boolean =>
  one.at === other.at && JSON.stringify(one.of) === JSON.stringify(other.of);

/** What is being looked at with one thing chosen of a column: the last one that was said of it. */
export const withLook = (looks: readonly Look[], at: number, next: Look | null): Look[] => {
  const was = looks.findIndex((one) => one.at === at);
  if (was === -1) return next === null ? [...looks] : [...looks, next];
  return looks.flatMap((one, index) => (index !== was ? [one] : next === null ? [] : [next]));
};
