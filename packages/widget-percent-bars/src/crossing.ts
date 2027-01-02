/**
 * Each bar and how much of it each part is (ADR 0441): its share now, its share before and how far
 * it is from that of all the bars. Only what is above zero makes a bar; what the source knows of a
 * bar and no part says goes with the ones that were gathered.
 */
import type { WidgetResult } from "@mixto/widgets";
import { comparedValue, toNumber } from "@mixto/widgets-kit/numbers";
import { cell, partKey, placeIn, slotColumn } from "@mixto/widgets-kit/parts";
import { type Amount, type Arranged, addUp, type Reading } from "@mixto/widgets-kit/parts/reading";
import type { BarsOrder } from "./options";
import type { Shaped } from "./shape";

const NOTHING: Amount = { raw: null, value: null };
const ZERO: Amount = { raw: 0, value: 0 };
const amountOf = (raw: unknown): Amount => ({ raw: raw ?? null, value: toNumber(raw) });
const sizeOf = ({ value }: Amount): number => Math.max(0, value ?? 0);

/** A part in a bar. */
export interface Cell {
  readonly key: string;
  /** The key of its part, as it is drawn: one that was gathered is in the rest. */
  readonly of: string;
  readonly now: Amount;
  readonly before: Amount;
  /** The row of the cells it is chosen with; `null`, it is of several. */
  readonly row: number | null;
  /** How much of its bar it is, and how much it was; `null`, it is not known. */
  readonly share: number | null;
  readonly was: number | null;
}

export interface Bar {
  readonly key: string;
  readonly kind: "bar" | "rest" | "whole";
  readonly name: unknown;
  /** How many bars it gathers. */
  readonly count: number;
  readonly place: number;
  /** Where its name goes, if its model says an order for them that is not that of the letters. */
  readonly goes?: number | undefined;
  /** What it makes the 100 % of. */
  readonly size: number;
  /** One for each part that is drawn, in its order. */
  readonly cells: readonly Cell[];
}

interface Raw {
  readonly name: unknown;
  readonly place: number;
  readonly parts: Map<string, { now: Amount[]; before: Amount[]; rows: number[] }>;
  now: Amount | null;
  before: Amount | null;
  /** The result had already gathered it. */
  readonly rest: boolean;
}

export interface Crossing {
  readonly bars: readonly Bar[];
  /** The bars the last one gathers, when it can be opened. */
  readonly hidden: readonly Bar[];
  /** What each part is of everything. `null`: it is not known. */
  readonly whole: Bar | null;
}

/** What the source knows of a bar and none of its parts says. */
function leftOf(all: Amount | null, told: readonly Amount[]): Amount {
  if (all?.value === null || all === null) return ZERO;
  const less = told.map(({ raw, value }) => ({ raw, value: value === null ? null : -value }));
  const left = addUp([all, ...less]);
  const size = told.reduce((sum, { value }) => sum + Math.abs(value ?? 0), Math.abs(all.value));
  return (left.value ?? 0) <= 1e-9 * size ? ZERO : left;
}

/** The parts of each bar, as they arrived. */
function rawBars(
  cells: WidgetResult,
  bars: WidgetResult | null,
  gathered: readonly number[],
  fills: boolean,
): ReadonlyMap<string, Raw> {
  const [by, part, value] = ["within", "category", "value"].map((slot) => slotColumn(cells, slot));
  const field = cells.slots.value?.[0] ?? "";
  const raws = new Map<string, Raw>();
  cells.rows.forEach((row, index) => {
    // Of what was cut by its two dimensions nobody knows its bar nor its part.
    if (index === cells.restRow || !by || !part || !value) return;
    const rest = gathered.includes(index);
    const key = rest ? "rest" : partKey(cell(row, by));
    const raw: Raw = raws.get(key) ?? {
      name: cell(row, by),
      place: raws.size,
      parts: new Map(),
      now: null,
      before: null,
      rest,
    };
    raws.set(key, raw);
    const of = partKey(cell(row, part));
    const one = raw.parts.get(of) ?? { now: [], before: [], rows: [] };
    raw.parts.set(of, one);
    const before = amountOf(comparedValue(cells, index, field));
    one.now.push(amountOf(cell(row, value)));
    one.before.push(fills && before.value === null ? ZERO : before);
    one.rows.push(index);
  });
  if (bars) {
    const [name, told] = [slotColumn(bars, "within"), slotColumn(bars, "value")];
    bars.rows.forEach((row, index) => {
      const key = partKey(cell(row, name));
      const raw = raws.get(key) ?? {
        name: cell(row, name),
        place: raws.size,
        parts: new Map(),
        now: null,
        before: null,
        rest: false,
      };
      raws.set(key, raw);
      raw.now = amountOf(cell(row, told));
      const before = amountOf(comparedValue(bars, index, bars.slots.value?.[0] ?? ""));
      raw.before = fills && before.value === null ? ZERO : before;
    });
  }
  return raws;
}

/** The shares of some figures of a same bar. */
function sharesOf(amounts: readonly Amount[], known: boolean): readonly (number | null)[] {
  const all = amounts.reduce((sum, amount) => sum + sizeOf(amount), 0);
  return amounts.map((amount) => (known && all > 0 ? sizeOf(amount) / all : null));
}

/** What a part is gathered from: itself, or those that have no name of their own. */
type Members = readonly { readonly key: string; readonly of: readonly string[] }[];
const membersOf = ({ shown, hidden }: Arranged): Members =>
  shown
    .filter(({ kind }) => kind !== "gone")
    .map(({ key, kind }) => ({ key, of: kind === "rest" ? hidden.map((one) => one.key) : [key] }));

function barOf(
  key: string,
  raws: readonly Raw[],
  members: Members,
  { kind, compares }: { kind: Bar["kind"]; compares: boolean },
): Bar {
  const sum = (of: readonly string[], when: "now" | "before") =>
    addUp(raws.flatMap(({ parts }) => of.flatMap((one) => parts.get(one)?.[when] ?? [])));
  const every = (when: "now" | "before") =>
    raws.flatMap(({ parts }) => [...parts.values()].flatMap((one) => one[when]));
  const told = (when: "now" | "before") =>
    raws.every((raw) => raw[when] !== null) ? addUp(raws.map((raw) => raw[when] ?? ZERO)) : null;
  const left = {
    now: leftOf(told("now"), every("now")),
    before: leftOf(told("before"), every("before")),
  };
  const found = members.map(({ key: of, of: own }) => {
    const rows = raws.flatMap(({ parts }) => own.flatMap((one) => parts.get(one)?.rows ?? []));
    const more = (when: "now" | "before") =>
      of === "rest" && left[when] !== ZERO ? addUp([sum(own, when), left[when]]) : sum(own, when);
    return {
      key: `${key} ${of}`,
      of,
      now: more("now"),
      before: compares ? more("before") : NOTHING,
      row: kind === "bar" && of !== "rest" && rows.length === 1 ? (rows[0] ?? null) : null,
    };
  });
  const now = sharesOf(
    found.map((one) => one.now),
    true,
  );
  const was = sharesOf(
    found.map((one) => one.before),
    compares,
  );
  const [first] = raws;
  return {
    key,
    kind,
    name: first?.name,
    count: raws.length,
    place: first?.place ?? 0,
    size: found.reduce((all, one) => all + sizeOf(one.now), 0),
    cells: found.map((one, at) => ({ ...one, share: now[at] ?? null, was: was[at] ?? null })),
  };
}

/** What each part is of everything, from what is known of them over all the bars. */
function wholeBar({ shown }: Arranged, compares: boolean): Bar {
  const parts = shown.filter(({ kind }) => kind !== "gone");
  const now = sharesOf(
    parts.map((part) => part.now),
    true,
  );
  const was = sharesOf(
    parts.map((part) => part.before),
    compares,
  );
  return {
    key: "whole",
    kind: "whole",
    name: null,
    count: 1,
    place: -1,
    size: parts.reduce((all, part) => all + sizeOf(part.now), 0),
    cells: parts.map((part, at) => ({
      key: `whole ${part.key}`,
      of: part.key,
      now: part.now,
      before: part.before,
      row: null,
      share: now[at] ?? null,
      was: was[at] ?? null,
    })),
  };
}

export interface Ordered {
  /** How many bars there is room for, with the one that gathers the rest. */
  readonly limit: number;
  readonly order: Exclude<BarsOrder, "auto">;
  /** The part the bars are compared by. */
  readonly subject: string;
  readonly nameOf: (bar: Bar) => string;
}

/** The cell of a part in a bar. */
export const cellOf = (bar: Bar, part: string): Cell | undefined =>
  bar.cells.find(({ of }) => of === part);

export function crossed(
  { cells, bars: told, gathered, gathers, totals, cutBars }: Shaped,
  { compares, adds }: Reading,
  arranged: Arranged,
  { limit, order, subject, nameOf }: Ordered,
): Crossing {
  if (cells === null) return { bars: [], hidden: [], whole: null };
  const raws = rawBars(cells, told, gathered, compares && adds);
  const members = membersOf(arranged);
  const as = { kind: "bar", compares } as const;
  const goes = placeIn(slotColumn(cells, "within").column);
  const all = [...raws].map(([key, raw]) => ({
    raw,
    bar: { ...barOf(key, [raw], members, as), goes: goes?.(raw.name) },
  }));
  const own = all
    .filter(({ raw, bar }) => !raw.rest && bar.size > 0)
    .sort((a, b) => b.bar.size - a.bar.size || a.bar.place - b.bar.place);
  const engine = all.filter(({ raw, bar }) => raw.rest && bar.size > 0);
  const room = Math.max(1, limit);
  const fits = own.length + engine.length <= room;
  // As they come, the first ones are the ones that stay: two of a calendar are not its largest two.
  const ranked = order === "given" ? [...own].sort((a, b) => a.bar.place - b.bar.place) : own;
  const kept = fits ? ranked : ranked.slice(0, Math.max(1, room - 1));
  const over = ranked.slice(kept.length);
  const share = (bar: Bar) => cellOf(bar, subject)?.share ?? 0;
  const moved = (bar: Bar) => {
    const found = cellOf(bar, subject);
    return (found?.share ?? 0) - (found?.was ?? found?.share ?? 0);
  };
  const ways: Readonly<Record<Ordered["order"], (a: Bar, b: Bar) => number>> = {
    share: (a, b) => share(b) - share(a),
    least: (a, b) => share(a) - share(b),
    largest: (a, b) => b.size - a.size,
    smallest: (a, b) => a.size - b.size,
    given: (a, b) => a.place - b.place,
    name: (a, b) =>
      a.goes === undefined || b.goes === undefined
        ? nameOf(a).localeCompare(nameOf(b))
        : a.goes - b.goes,
    up: (a, b) => moved(b) - moved(a),
    down: (a, b) => moved(a) - moved(b),
  };
  const gatheredBars = [...over, ...engine];
  const rest = gatheredBars.length === 0 ? [] : [restOf(gatheredBars.map(({ raw }) => raw))];
  return {
    bars: [...kept.map(({ bar }) => bar).sort(ways[order]), ...rest],
    hidden: over.map(({ bar }) => bar),
    whole: totals ? wholeBar(arranged, compares) : null,
  };

  function restOf(raws: readonly Raw[]): Bar {
    const bar = barOf("rest", raws, members, { kind: "rest", compares });
    const count = over.length + (engine.length > 0 ? cutBars : 0);
    // What is not added up over several bars has no figure together: it is only told how many.
    if (gathers) return { ...bar, count };
    return { ...bar, count, size: 0, cells: [] };
  }
}
