/**
 * Which columns the table has, how wide each one is and which go out when there is no room. And how
 * much room a name needs: a word is never cut because of a figure.
 */
import type { ColumnKey } from "./options";
import type { Letter } from "./room";
import type { Compared, Written } from "./say";

/** A table says what each of its columns is called and what goes in each of its places. */
export interface Tells<Key extends string = ColumnKey, One = Compared> {
  readonly head: (column: Key) => string;
  readonly brief: (column: Key) => string;
  readonly cell: (column: Key, one: One) => Written;
}

export interface Planned<Key extends string = ColumnKey> {
  readonly key: Key;
  readonly head: string;
  /** It says the same over it as the one before: they go under a single head. */
  readonly joins: boolean;
  /** What it needs, without what goes before it. */
  readonly width: number;
}

/** What goes before each column, in the space unit: that of a class of the table. */
const AIR = 2.5;
/** The two that are ordered by touching their head: it says so beside it. */
export const SORTED_BY = { value: true, change: true } as const;
const ARROW = " ↓";
/** What each one can spare: what is said again by another goes out first. */
const SPARED: readonly ColumnKey[] = ["percent", "share", "before", "change"];

interface Told<Key> {
  readonly key: Key;
  /** With its dates, and without them. */
  readonly heads: readonly [string, string];
  readonly width: number;
}

/**
 * The columns that were chosen and have something to say, in every way they can be written: from the
 * one that says the most to the one that takes the least.
 */
export function planned<Key extends string = ColumnKey, One = Compared>(
  chosen: readonly { readonly says: Key; readonly name: string }[],
  lines: readonly One[],
  say: Tells<Key, One>,
  letters: { readonly row: Letter; readonly small: Letter; readonly caption: Letter },
  unit: number,
  /** What goes out first when there is no room, and what is ordered by touching its head. */
  spared: readonly string[] = SPARED,
  sorted: readonly string[] = Object.keys(SORTED_BY),
): readonly (readonly Planned<Key>[])[] {
  const told = chosen.flatMap(({ says, name }): Told<Key>[] => {
    const texts = lines.map((one) => say.cell(says, one).text);
    if (texts.every((text) => text === "")) return [];
    // The figure of now is written a little stronger than the others.
    const letter = says === "value" ? letters.small : letters.row;
    const width = Math.ceil(Math.max(...texts.map(letter.widthOf)));
    return [{ key: says, heads: [name || say.head(says), name || say.brief(says)], width }];
  });
  return lighter(told, spared).flatMap((columns) => {
    const ways = ([0, 1] as const).map((way) =>
      withHeads(columns, way, letters.caption, unit, sorted),
    );
    return columns.every(({ heads: [long, short] }) => long === short) ? ways.slice(0, 1) : ways;
  });
}

/** The same table with fewer columns each time, the one that says the most last. */
function lighter<Key>(
  columns: readonly Told<Key>[],
  spared: readonly string[],
): readonly (readonly Told<Key>[])[] {
  const steps = [columns];
  let left = columns;
  for (const key of spared) {
    const next = left.filter((column) => column.key !== key);
    if (next.length === left.length || next.length === 0) continue;
    left = next;
    steps.push(left);
  }
  return steps;
}

/** A head that is wider than what is under it takes its room from the first of its columns. */
function withHeads<Key extends string>(
  columns: readonly Told<Key>[],
  way: 0 | 1,
  letter: Letter,
  unit: number,
  sorted: readonly string[],
): readonly Planned<Key>[] {
  const made = columns.map(({ key, heads, width }, at) => {
    const head = heads[way];
    return { key, head, joins: at > 0 && columns[at - 1]?.heads[way] === head, width };
  });
  return made.map((column, at) => {
    if (column.joins) return column;
    const after = made.slice(at + 1).findIndex(({ joins }) => !joins);
    const group = made.slice(at, after < 0 ? undefined : at + 1 + after);
    const sorts = sorted.includes(column.key) ? letter.widthOf(ARROW) : 0;
    const spare = widthOf(group, unit) - AIR * unit;
    const more = Math.max(0, Math.ceil(letter.widthOf(column.head) + sorts) - spare);
    return { ...column, width: column.width + more };
  });
}

/** What all of them take, with the air before each one. */
export const widthOf = (columns: readonly Pick<Planned, "width">[], unit: number): number =>
  columns.reduce((sum, { width }) => sum + width + AIR * unit, 0);

/** In pixels: a browser rounds the places of a table, and a name on its edge would be cut. */
const EDGE = 2;

/** The least width with which a name takes one line, or two, without cutting any of its words. */
export function needs(name: string, lines: 1 | 2, letter: Letter): number {
  const whole = Math.ceil(letter.widthOf(name)) + EDGE;
  if (lines === 1) return whole;
  const words = name.split(/\s+/);
  const ways = words.slice(1).map((_, at) => {
    const [first, second] = [words.slice(0, at + 1), words.slice(at + 1)];
    const widths = [first, second].map((some) => letter.widthOf(some.join(" ")));
    return Math.ceil(Math.max(...widths)) + EDGE;
  });
  return Math.min(whole, ...ways);
}

/** In how many lines it is written in that width: more than two are cut. */
export const linesOf = (name: string, width: number, letter: Letter): 1 | 2 =>
  letter.widthOf(name) <= width ? 1 : 2;
