/**
 * Which column of a table finds its rows in another one (ADR 0391). What decides is how many rows
 * are found, and the names only settle what the rows leave even: with short codes (1, 2, 3…) two
 * tables are found the same. Nothing here reads anything: the facts of each column and the count are
 * given.
 */
import type { DatasetColumnType } from "@mixto/core";

export interface JoinColumn {
  readonly name: string;
  readonly label: string | null;
  readonly type: DatasetColumnType;
}

/** What is known of a column without comparing it with any other. */
export interface ColumnFacts {
  readonly filled: number;
  readonly distinct: number;
  /** The lowest and the highest value of a column of numbers. */
  readonly range?: { readonly from: number; readonly to: number } | undefined;
}

export interface JoinSide {
  readonly id: string;
  readonly name: string;
  readonly columns: readonly JoinColumn[];
  /** By column; `null` if the table does not fit in one reading and only its names are known. */
  readonly facts: ReadonlyMap<string, ColumnFacts> | null;
}

/** A column of the side with many rows and the one that tells the rows of the other apart. */
export interface LikelyPair {
  readonly many: { readonly side: string; readonly column: string };
  readonly one: { readonly side: string; readonly column: string };
  readonly named: Named;
  /** Whether finding the values says something on its own. */
  readonly telling: boolean;
}

/** How much the names say: nothing, that they have something in common, or that it is that one. */
export type Named = 0 | 1 | 2;

/** What a code or a name is written with. Dates join by the calendar of the model, not by a pair. */
const KEYS: Readonly<Partial<Record<DatasetColumnType, "text" | "number">>> = {
  text: "text",
  integer: "number",
};

/** With fewer, that all of them are found says nothing. */
const TELLING_VALUES = 3;
/** Part of the whole numbers between the lowest and the highest that are there: 1, 2, 3… are all. */
const DENSE = 0.5;
/** How much of the rows has to be found to offer it. */
export const ENOUGH = 0.6;

const wordsOf = (name: string): string[] =>
  name
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The same word, or the same one in singular and plural, without knowing the language: one goes on
 * after the other (estación, estaciones), or only the end changes (city, cities; regione, regioni).
 */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  const more = long.length - short.length;
  if (short.length < 3 || more > 3) return false;
  let common = 0;
  while (common < short.length && short[common] === long[common]) common += 1;
  if (common === short.length) return true;
  return common >= 3 && common === short.length - 1 && (more >= 2 || common >= 5);
}

const namedIn = (words: readonly string[], others: readonly string[]): boolean =>
  words.some((word) => word.length > 2 && others.some((other) => sameWord(word, other)));

/**
 * How much the names say that `from` looks up `to`. That two columns are called the same says it,
 * unless each one tells apart the rows of its own table: an `id` in both is each one's own.
 */
export function namesFit(
  from: { readonly table: string; readonly column: string },
  to: { readonly table: string; readonly column: string },
  ownKey: boolean,
): Named {
  const column = wordsOf(from.column);
  const key = wordsOf(to.column);
  const same = column.length === key.length && column.every((word, at) => word === key[at]);
  const names = namedIn(column, wordsOf(to.table));
  if (names && !(ownKey && namedIn(column, wordsOf(from.table)))) return 2;
  if (same) return ownKey ? 1 : 2;
  return namedIn(column, key) ? 1 : 0;
}

/** Each row with a value has one of its own. */
const tellsRows = (facts: ColumnFacts | undefined): boolean =>
  facts !== undefined && facts.filled > 0 && facts.distinct === facts.filled;

const apart = (a: ColumnFacts["range"], b: ColumnFacts["range"]): boolean =>
  a !== undefined && b !== undefined && (a.to < b.from || b.to < a.from);

function telling(kind: "text" | "number", one: ColumnFacts | undefined): boolean {
  if (one === undefined || one.distinct < TELLING_VALUES) return false;
  if (kind === "text") return true;
  const { range } = one;
  return range !== undefined && one.distinct / (range.to - range.from + 1) < DENSE;
}

/** A pair in one way: `from` looks up `to`. `null` if it cannot be. */
function pairOf(
  from: { readonly side: JoinSide; readonly column: JoinColumn },
  to: { readonly side: JoinSide; readonly column: JoinColumn },
): LikelyPair | null {
  const kind = KEYS[from.column.type];
  if (kind === undefined || kind !== KEYS[to.column.type]) return null;
  const many = from.side.facts?.get(from.column.name);
  const one = to.side.facts?.get(to.column.name);
  // A column that is read and not summed up is kept from whoever asks.
  if (from.side.facts !== null && (many === undefined || many.filled === 0)) return null;
  if (to.side.facts !== null && !tellsRows(one)) return null;
  if (kind === "number" && apart(many?.range, one?.range)) return null;
  const named = namesFit(
    { table: from.side.name, column: from.column.name },
    { table: to.side.name, column: to.column.name },
    tellsRows(many),
  );
  return {
    many: { side: from.side.id, column: from.column.name },
    one: { side: to.side.id, column: to.column.name },
    named,
    telling: telling(kind, one),
  };
}

/**
 * The pairs worth counting between a table and others, the likeliest first. Of two that only differ
 * in which side looks up the other, the one the names say stays or, without it, that the table being
 * brought looks up the one that was there.
 */
export function likelyPairs(own: JoinSide, others: readonly JoinSide[]): LikelyPair[] {
  const found = others.flatMap((other) =>
    own.columns.flatMap((mine) =>
      other.columns.flatMap((theirs) => {
        const [out, back] = [
          pairOf({ side: own, column: mine }, { side: other, column: theirs }),
          pairOf({ side: other, column: theirs }, { side: own, column: mine }),
        ];
        const best = out !== null && (back === null || back.named <= out.named) ? out : back;
        // Without knowing what each one has, only a name is a reason to go and count.
        const blind = own.facts === null || other.facts === null;
        return best === null || (blind && best.named < 2) ? [] : [best];
      }),
    ),
  );
  return found.sort((a, b) => b.named - a.named || Number(b.telling) - Number(a.telling));
}

export interface Count {
  /** Rows of the side with many that were looked at. */
  readonly reviewed: number;
  /** Those found in the other table. */
  readonly matched: number;
}

export type CountedPair = LikelyPair & Count;

const shareOf = ({ matched, reviewed }: Count): number => (reviewed === 0 ? 0 : matched / reviewed);

/** Enough rows are found to offer it. */
export const fits = (count: Count): boolean => count.matched > 0 && shareOf(count) >= ENOUGH;

/** What is offered, the best first. */
export const offered = <T extends CountedPair>(pairs: readonly T[]): T[] =>
  pairs
    .filter(fits)
    .sort(
      (a, b) =>
        b.named - a.named ||
        Number(b.telling) - Number(a.telling) ||
        shareOf(b) - shareOf(a) ||
        b.matched - a.matched,
    );

/**
 * The one that can be proposed on its own: it says enough, and no other says the same of the same
 * column or of the same table. With a draw there is none, and the person chooses.
 */
export function proposed<T extends CountedPair>(pairs: readonly T[]): T | null {
  const [first, ...rest] = offered(pairs);
  if (first === undefined || (first.named < 2 && !first.telling)) return null;
  const sides = (pair: T) => [
    `${pair.many.side} ${pair.many.column}`,
    `${pair.one.side} ${pair.one.column}`,
  ];
  const between = (pair: T) => [pair.many.side, pair.one.side].sort().join(" ");
  const draws = rest.some(
    (one) =>
      one.named === first.named &&
      one.telling === first.telling &&
      shareOf(one) === shareOf(first) &&
      (between(one) === between(first) || sides(one).some((side) => sides(first).includes(side))),
  );
  return draws ? null : first;
}
