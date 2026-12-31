/**
 * What is known of a ranking (ADR 0366): the place of each one, how many places it moved, where half
 * of the total is and what changed the most. It comes from the figures and from the order they
 * arrived in, never from what they are about. What cannot be known with the rows at hand is not said.
 */
import type { WidgetResult } from "@mixto/widgets";
import { canTotal, gather } from "@mixto/widgets-kit/columns";
import { amountOf, type Measure } from "@mixto/widgets-kit/figures";
import { toNumber } from "@mixto/widgets-kit/numbers";

export interface Entry {
  /** Its row in the result. */
  readonly at: number;
  /** From 1, in the order it arrived. */
  readonly place: number;
  /** How many places it went up since what it is compared with; `null` if it cannot be known. */
  readonly moved: number | null;
  readonly value: number | null;
  readonly base: number | null;
  /** How much it changed, without more decimals than its figures. */
  readonly amount: number | null;
  /** What it and all those before it make of the total. */
  readonly reached: number | null;
}

export interface Ranking {
  readonly entries: readonly Entry[];
  /** From the highest, from the lowest, or in an order that is not that of the value. */
  readonly order: "down" | "up" | null;
  /** Every name of the data is here, one by one. */
  readonly whole: boolean;
  /** All of it, when it can be added up and nothing of it is missing. */
  readonly total: number | null;
  /** Each one is a part of the total: it adds up, and none is under zero. */
  readonly parts: boolean;
  /** How many of the first ones make half of the total; 0 if that says nothing. */
  readonly half: number;
  /** How many there are, also those that did not arrive one by one. */
  readonly count: number;
  readonly below: number;
  /** What changed the most, for more or for less. */
  readonly mover: Entry | null;
  readonly highest: Entry | null;
  readonly lowest: Entry | null;
}

const orderOf = (values: readonly (number | null)[]): Ranking["order"] => {
  const known = values.filter((value) => value !== null);
  // What has no value goes at the end, or the order is not that of the value.
  if (known.length < 2 || values.slice(0, known.length).includes(null)) return null;
  const goes = (ordered: (before: number, after: number) => boolean) =>
    known.every((value, at) => at === 0 || ordered(known[at - 1] ?? value, value));
  if (goes((before, after) => before >= after)) return "down";
  return goes((before, after) => before <= after) ? "up" : null;
};

/** The place each one had, in the same order; those that were even stay as they are now. */
function placesBefore(
  bases: readonly (number | null)[],
  order: "down" | "up",
): ReadonlyMap<number, number> {
  const sign = order === "down" ? -1 : 1;
  const sorted = bases
    .map((base, at) => ({ base, at }))
    .filter((one): one is { base: number; at: number } => one.base !== null)
    .sort((a, b) => sign * (a.base - b.base) || a.at - b.at);
  return new Map(sorted.map(({ at }, place) => [at, place + 1]));
}

const most = (entries: readonly Entry[], sizeOf: (entry: Entry) => number | null): Entry | null =>
  entries.reduce<Entry | null>((best, entry) => {
    const size = sizeOf(entry);
    if (size === null) return best;
    const before = best === null ? null : sizeOf(best);
    return before === null || size > before ? entry : best;
  }, null);

export function rankingOf(main: WidgetResult, own: Measure, base: Measure | null): Ranking {
  const rows = main.rows.map((_, at) => at).filter((at) => at !== main.restRow);
  const values = rows.map((at) => toNumber(own.values[at]));
  const bases = rows.map((at) => (base ? toNumber(base.values[at]) : null));
  const count = Math.max(main.rowsBeforeLimit, rows.length);
  const whole = !main.truncated && main.restRow === null && count === rows.length;
  const order = orderOf(values);
  const all = !main.truncated && (whole || main.restRow !== null);
  const total =
    all && canTotal(own.column)
      ? toNumber(gather(own.column, own.values, { from: 0, to: own.values.length - 1 }))
      : null;
  const parts =
    total !== null &&
    total > 0 &&
    own.values.every((value) => {
      const part = toNumber(value);
      return part !== null && part >= 0;
    });
  // Someone who was not here could have been over it: places are only told with all of them.
  const compared = bases.every((one, at) => one !== null || values[at] === null);
  const before = whole && order !== null && compared ? placesBefore(bases, order) : null;
  let reached = 0;
  const entries = rows.map((at, index): Entry => {
    const value = values[index] ?? null;
    reached += value ?? 0;
    const was = before?.get(index);
    return {
      at,
      place: index + 1,
      moved: was === undefined || value === null ? null : was - (index + 1),
      value,
      base: bases[index] ?? null,
      amount: amountOf(value, bases[index]),
      reached: parts && total !== null ? reached / total : null,
    };
  });
  const half =
    parts && order === "down" ? entries.findIndex((entry) => (entry.reached ?? 0) >= 0.5) + 1 : 0;
  const known = entries.filter(({ value }) => value !== null);
  const moves = entries.filter(({ amount }) => amount !== null && amount !== 0);
  return {
    entries,
    order,
    whole,
    total,
    parts,
    // That one of one, or all of them, make half is not a finding.
    half: half > 0 && half < entries.length ? half : 0,
    count,
    // Of all of them it is only said what is known of all of them.
    below: whole ? known.filter(({ value }) => (value ?? 0) < 0).length : 0,
    mover: whole && moves.length > 1 ? most(moves, ({ amount }) => Math.abs(amount ?? 0)) : null,
    highest: whole ? most(known, ({ value }) => value) : null,
    lowest: whole ? most(known, ({ value }) => -(value ?? 0)) : null,
  };
}

/** The same rows by how much they changed, from what grew the most; without a change, at the end. */
export const byChange = (
  entries: readonly Entry[],
  changeOf: (entry: Entry) => number | null,
): readonly Entry[] =>
  [...entries].sort((a, b) => {
    const [one, other] = [changeOf(a), changeOf(b)];
    if (one === null || other === null) return Number(one === null) - Number(other === null);
    return other - one || a.place - b.place;
  });
