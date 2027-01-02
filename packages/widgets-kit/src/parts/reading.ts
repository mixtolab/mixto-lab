/**
 * The parts of something, read from a result (ADR 0193, 0403 and 0404): what each one is worth now,
 * what it was worth before, and what was there and is not any more. It says nothing of how they are
 * drawn: a donut, a bar or a map of areas read them the same.
 */
import type { WidgetColumn, WidgetData, WidgetResult } from "@mixto/widgets";
import { decimalsIn, toDecimals } from "../columns";
import { comparedValue, comparisonPending, toNumber } from "../numbers";
import {
  cell,
  gatheredIn,
  partKey,
  placeIn,
  type SlotColumn,
  slotColumn,
  slotSize,
  valuesAsTheyGo,
} from "../parts";
import { type WholeKind, wholeOf } from "../wholes";

/** A figure as it arrived, which is how it is written, and as a number. */
export interface Amount {
  readonly raw: unknown;
  readonly value: number | null;
}
export const NOTHING: Amount = { raw: null, value: null };
const amountOf = (raw: unknown): Amount => ({ raw: raw ?? null, value: toNumber(raw) });

export interface Part {
  /** What tells it apart from the others, whatever the order they go in. */
  readonly key: string;
  /** The value of the dimension as it arrived; in what gathers several it is not used. */
  readonly name: unknown;
  /** `rest`: it gathers several. `gone`: what there was before and is not there now. */
  readonly kind: "part" | "rest" | "gone";
  readonly now: Amount;
  readonly before: Amount;
  /** The row of the result it is chosen with; `null`, it is of several or of none. */
  readonly row: number | null;
  /** How many parts it gathers. */
  readonly count: number;
  /** Its place among those that arrived: it gives it its color, whatever the order they go in. */
  readonly place: number;
  /** Where its name goes, if its model says an order for them that is not that of the letters. */
  readonly goes?: number | undefined;
}

/** What is inside a part, when there is a second dimension. */
export interface Inner {
  readonly key: string;
  /** The key of the part it is in. */
  readonly of: string;
  readonly name: unknown;
  readonly now: Amount;
  readonly before: Amount;
  readonly row: number;
}

export interface Reading {
  readonly main: WidgetResult;
  readonly category: WidgetColumn | undefined;
  readonly measure: WidgetColumn | undefined;
  readonly within: WidgetColumn | undefined;
  /** The parts can be added up, and they give the whole. */
  readonly adds: boolean;
  /** Each part has a share: they add up, and none is below zero. */
  readonly shares: boolean;
  readonly kind: WholeKind;
  /** There is something to compare with. */
  readonly compares: boolean;
  readonly pending: boolean;
  readonly whole: { readonly now: Amount; readonly before: Amount };
  /** What has size, now or before, from the largest. */
  readonly parts: readonly Part[];
  /** What is below zero: it is in the whole, and it is not drawn. */
  readonly below: readonly Part[];
  /** What the result had already gathered. */
  readonly rest: Part | null;
  /** What was there before, all together: nobody knows its names. */
  readonly gone: Part | null;
  /** Rows that say nothing: without a value or at zero. */
  readonly skipped: number;
  readonly inner: readonly Inner[];
  /**
   * The same as it came, with what has no size in it too: for whoever draws what each one moved, and
   * not how much it is (ADR 0443). What went from twenty to zero moved as much as what came from it.
   * All of it makes `whole`, which is what the source says: what it cut and did not gather is in `rest`.
   */
  readonly arrived: {
    readonly whole: { readonly now: Amount; readonly before: Amount };
    readonly gone: Part | null;
    readonly parts: readonly Part[];
    readonly rest: Part | null;
    readonly inner: readonly Inner[];
  };
}

/** What a sum in floating point may be off by, as a share of what was added. */
const NOISE = 1e-9;

/** With the decimals of what is added; a single one goes as it arrived. */
export function addUp(amounts: readonly Amount[]): Amount {
  const known = amounts.filter(({ value }) => value !== null);
  const [first] = known;
  if (first === undefined) return NOTHING;
  if (known.length === 1) return first;
  const sum = known.reduce((all, { value }) => all + (value ?? 0), 0);
  const value = toDecimals(sum, decimalsIn(known.map(({ raw }) => raw)));
  return { raw: value, value };
}

/** What the whole has and none of its parts says; nothing, if the whole is not known. */
export function leftOf(whole: Amount, parts: readonly Amount[]): Amount {
  if (whole.value === null) return NOTHING;
  const less = parts.map(({ raw, value }) => ({ raw, value: value === null ? null : -value }));
  const left = addUp([whole, ...less]);
  const size = parts.reduce((sum, { value }) => sum + Math.abs(value ?? 0), Math.abs(whole.value));
  return Math.abs(left.value ?? 0) <= NOISE * size ? { raw: 0, value: 0 } : left;
}

const sizeOf = ({ value }: Amount): number => Math.max(0, value ?? 0);

interface Row extends Omit<Inner, "key"> {
  readonly rest: boolean;
}

/** The rows of a result with what they were worth before; `fills`, one without it was worth zero. */
function rowsOf(
  result: WidgetResult,
  field: string,
  at: { readonly name: SlotColumn; readonly value: SlotColumn; readonly within?: SlotColumn },
  fills: boolean,
): readonly Row[] {
  return result.rows.map((row, index) => {
    const rest = index === result.restRow;
    const before = amountOf(comparedValue(result, index, field));
    return {
      of: partKey(cell(row, at.name)),
      name: at.within ? cell(row, at.within) : cell(row, at.name),
      now: amountOf(cell(row, at.value)),
      before: fills && !rest && before.value === null ? { raw: 0, value: 0 } : before,
      row: index,
      rest,
    };
  });
}

/**
 * `comparable`: whether the figure and the one it is compared with are of the same thing. Two amounts
 * in two currencies have no difference.
 */
export function readParts(
  data: WidgetData,
  comparable: (...columns: readonly (WidgetColumn | undefined)[]) => boolean,
): Reading {
  const { main } = data;
  const told = wholeOf(data, "whole", "value");
  const category = slotColumn(main, "category");
  const value = slotColumn(main, "value");
  const nested = slotSize(main, "within") > 0;
  const within = nested ? slotColumn(main, "within") : undefined;
  const field = main.slots.value?.[0] ?? "";
  const all = data.wholes?.whole ?? null;
  const byPart = nested ? (data.wholes?.parts ?? null) : null;

  const wholeBefore = amountOf(all && comparedValue(all, 0, field));
  const against = comparisonField(main);
  const known =
    wholeBefore.value !== null ||
    main.rows.some((_, row) => toNumber(comparedValue(main, row, field)) !== null);
  const compares =
    known &&
    (against === undefined ||
      comparable(
        value.column,
        main.columns.find(({ name }) => name === against),
      ));
  const fills = compares && told.adds;

  const rows = rowsOf(
    main,
    field,
    { name: category, value, ...(within ? { within } : {}) },
    fills,
  ).map((row) => (compares ? row : { ...row, before: NOTHING }));
  const own = rows.filter(({ rest }) => !rest);
  const engine = rows.find(({ rest }) => rest);

  // With a second dimension, a part is what the source says of it, or what its rows add up to.
  const groups = new Map<string, Row[]>();
  for (const row of own) {
    const group = groups.get(row.of);
    if (group) group.push(row);
    else groups.set(row.of, [row]);
  }
  const figures = byPart
    ? new Map(
        rowsOf(
          byPart,
          field,
          { name: slotColumn(byPart, "category"), value: slotColumn(byPart, "value") },
          fills,
        ).map((row) => [row.of, compares ? row : { ...row, before: NOTHING }]),
      )
    : null;
  const goes = placeIn(category.column);
  // With two dimensions the rows go by the other one: whichever part comes first says nothing (ADR 0462).
  const keys = within ? [...valuesAsTheyGo(main, category, within).keys()] : [...groups.keys()];
  const arrived = keys.flatMap((key) => {
    const group = groups.get(key);
    return group ? [[key, group] as const] : [];
  });
  const found = arrived.map(([key, [first, ...others]], place): Part => {
    const gathered = first === undefined ? [] : [first, ...others];
    const figure = figures?.get(key);
    const [now, before] = figure
      ? [figure.now, figure.before]
      : told.adds || gathered.length === 1
        ? [addUp(gathered.map((row) => row.now)), addUp(gathered.map((row) => row.before))]
        : [NOTHING, NOTHING];
    const row = first?.row ?? null;
    const name = row === null ? null : cell(main.rows[row] ?? [], category);
    return {
      key,
      name,
      goes: goes?.(name),
      kind: "part",
      now,
      before,
      row,
      count: 1,
      place,
    };
  });

  const isBelow = ({ now }: Part) => (now.value ?? 0) < 0;
  const below = told.adds ? found.filter(isBelow) : [];
  const parts = found
    .filter((part) => !isBelow(part) && sizeOf(part.now) + sizeOf(part.before) > 0)
    .sort((a, b) => sizeOf(b.now) - sizeOf(a.now) || sizeOf(b.before) - sizeOf(a.before));
  const now = told.adds ? addUp(rows.map((row) => row.now)) : amountOf(told.figure);
  const beforeAll = (): Amount => {
    if (!compares) return NOTHING;
    if (wholeBefore.value !== null) return wholeBefore;
    // It was asked for and did not come: what is gone is not known, and its sum would hide it.
    if (data.wholes?.whole === null) return NOTHING;
    return told.adds ? addUp(rows.map((row) => row.before)) : NOTHING;
  };
  const whole = { now, before: beforeAll() };

  const named = found.map((part) => part.before);
  // Of what was cut by its two dimensions, part is in the parts the source told: it is what is left.
  const cut = figures !== null && told.adds;
  const rest: Part | null = engine
    ? {
        key: "rest",
        name: null,
        kind: "rest",
        now: cut
          ? leftOf(
              now,
              found.map((part) => part.now),
            )
          : engine.now,
        // What is not told of it is what is left, and then nobody can say what is gone.
        before:
          !fills || (engine.before.value !== null && !cut)
            ? engine.before
            : leftOf(whole.before, named),
        row: null,
        count: gatheredIn(main),
        place: groups.size,
      }
    : null;
  const inside = nested
    ? own.map(({ rest: _rest, ...row }) => ({ ...row, key: `${row.of} ${partKey(row.name)}` }))
    : [];
  const left = fills ? leftOf(whole.before, rest ? [...named, rest.before] : named) : NOTHING;
  const gone: Part | null =
    (left.value ?? 0) === 0
      ? null
      : {
          key: "gone",
          name: null,
          kind: "gone",
          now: { raw: 0, value: 0 },
          before: left,
          row: null,
          count: 1,
          place: groups.size + 1,
        };

  /** The rows may be only some of all: then what they lack is not gone, it was not told. */
  const arrivedWhole = (): Pick<Reading["arrived"], "whole" | "rest" | "gone"> => {
    const all = data.wholes?.whole;
    const source =
      all && told.adds ? amountOf(cell(all.rows[0] ?? [], slotColumn(all, "value"))) : NOTHING;
    const seen = [...found.map((part) => part.now), ...(rest ? [rest.now] : [])];
    const lacks = leftOf(source, seen);
    const both = { now: source.value === null ? whole.now : source, before: whole.before };
    if ((lacks.value ?? 0) === 0) return { whole: both, rest, gone };
    const cutRows = main.rowsBeforeLimit - main.rows.length;
    return {
      whole: both,
      rest: {
        key: "rest",
        name: null,
        kind: "rest",
        now: rest ? addUp([rest.now, lacks]) : lacks,
        before: leftOf(whole.before, named),
        row: null,
        count: (rest?.count ?? 0) + Math.max(rest ? 0 : 1, cutRows),
        place: groups.size,
      },
      gone: null,
    };
  };

  return {
    main,
    category: category.column,
    measure: value.column,
    within: within?.column,
    adds: told.adds,
    shares: told.adds && below.length === 0 && (now.value ?? 0) > 0,
    kind: told.kind,
    compares,
    pending: comparisonPending(main),
    whole,
    parts,
    below,
    rest: rest && sizeOf(rest.now) + sizeOf(rest.before) > 0 ? rest : null,
    gone,
    skipped: found.length - parts.length - below.length,
    inner: inside.filter((row) => sizeOf(row.now) + sizeOf(row.before) > 0),
    arrived: { parts: found, inner: inside, ...arrivedWhole() },
  };
}

/** The measure it is compared with, when it is not another period. */
function comparisonField({ comparison }: WidgetResult): string | undefined {
  if (comparison === undefined || "failed" in comparison) return undefined;
  return comparison.against.kind === "measure" ? comparison.against.field : undefined;
}

/** How much it changed; `null`, there is nothing to compare it with. */
export const changeOf = ({ now, before }: Pick<Part, "now" | "before">): number | null =>
  before.value === null
    ? null
    : toDecimals((now.value ?? 0) - before.value, decimalsIn([now.raw ?? 0, before.raw]));

/** The largest ones that make half of the whole. Of what does not add up, none. */
export function halfOf({ adds, parts, rest }: Reading): readonly Part[] {
  if (!adds) return [];
  const all = [...parts, ...(rest ? [rest] : [])].reduce((sum, { now }) => sum + sizeOf(now), 0);
  let reached = 0;
  const making: Part[] = [];
  for (const part of parts) {
    if (reached >= all / 2) break;
    reached += sizeOf(part.now);
    making.push(part);
  }
  return reached >= all / 2 ? making : [];
}

/** What goes first: the largest, the smallest, as they come, by its name, or what changed the most. */
export const ORDERS = ["largest", "smallest", "given", "name", "up", "down"] as const;
export type Order = (typeof ORDERS)[number];

export interface Arranged {
  /** What is drawn and has a line, in its order. */
  readonly shown: readonly Part[];
  /** What a line gathers and can be opened. */
  readonly hidden: readonly Part[];
}

/**
 * The parts in their order, with no more than `limit` lines. What does not fit is gathered into one,
 * with what the result had already gathered; what is gone goes last.
 */
export function arrange(
  reading: Reading,
  { limit, order, nameOf }: { limit: number; order: Order; nameOf: (part: Part) => string },
): Arranged {
  const { adds, parts, rest, gone } = reading;
  const room = Math.max(1, limit - (gone ? 1 : 0));
  const all = parts.length + (rest ? 1 : 0) <= room;
  const kept = all ? parts : parts.slice(0, Math.max(1, room - 1));
  const hidden = parts.slice(kept.length);
  const change = (part: Part) => changeOf(part) ?? sizeOf(part.now);
  const ways: Readonly<Record<Order, (a: Part, b: Part) => number>> = {
    largest: (a, b) => sizeOf(b.now) - sizeOf(a.now),
    smallest: (a, b) => sizeOf(a.now) - sizeOf(b.now),
    given: (a, b) => a.place - b.place,
    name: (a, b) =>
      a.goes === undefined || b.goes === undefined
        ? nameOf(a).localeCompare(nameOf(b))
        : a.goes - b.goes,
    up: (a, b) => change(b) - change(a),
    down: (a, b) => change(a) - change(b),
  };
  const gathered = [...hidden, ...(rest ? [rest] : [])];
  // One that does not add up has no figure together: it is only told how many there are.
  const together = (of: (part: Part) => Amount) =>
    adds || gathered.length === 1 ? addUp(gathered.map(of)) : NOTHING;
  const others: readonly Part[] =
    gathered.length === 0
      ? []
      : [
          {
            key: "rest",
            name: null,
            kind: "rest",
            now: together(({ now }) => now),
            before: together(({ before }) => before),
            row: null,
            count: hidden.length + (rest?.count ?? 0),
            place: parts.length,
          },
        ];
  return { shown: [...[...kept].sort(ways[order]), ...others, ...(gone ? [gone] : [])], hidden };
}

/** What goes first among what is inside: what changed the most, or the largest. */
export const INNER_ORDERS = ["change", "value"] as const;
export type InnerOrder = (typeof INNER_ORDERS)[number];

/** What is inside, of a part or of all of them, in its order. */
export function insideOf(
  { inner, compares }: Reading,
  part: string | null,
  order: InnerOrder,
): readonly Inner[] {
  const size = (one: Inner) =>
    compares && order === "change" ? Math.abs(changeOf(one) ?? 0) : sizeOf(one.now);
  return inner
    .filter(({ of }) => part === null || of === part)
    .sort((a, b) => size(b) - size(a) || sizeOf(b.now) - sizeOf(a.now));
}
