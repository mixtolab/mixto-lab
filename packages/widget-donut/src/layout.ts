/**
 * How the donut takes its room: the hoop and its table side by side, one over the other, or with
 * what is inside the parts in a third column. What does not fit goes out in order: first what
 * another column already says, then a little of the hoop, then the names take two lines, and at the
 * end the smallest parts are gathered into one.
 */

import { linesOf, needs, type Planned, widthOf } from "@mixto/widgets-kit/parts/columns";
import { MAX_PARTS } from "@mixto/widgets-kit/parts/options";
import {
  arrange,
  type Inner,
  insideOf,
  type Order,
  type Part,
  type Reading,
} from "@mixto/widgets-kit/parts/reading";
import type { Room } from "@mixto/widgets-kit/parts/room";
import { CUT, HEAD, lowest, type RowSize, rowFor } from "@mixto/widgets-kit/parts/rows";
import type { Sayer } from "@mixto/widgets-kit/parts/say";
import { AROUND, type Form, type Hoop, hoopOf } from "./hoop";
import type { DonutOptions } from "./options";
import { sizeFor } from "./sizes";

/** From how wide the cell is each way of sharing it goes. */
const WIDE = 740;
const BESIDE = 440;
/** With less than this the whole does not fit in the middle: first goes out what can be spared. */
const COMFORT = { wide: 148, beside: 140, tight: 108, over: 0, alone: 0 } as const;
/** A table alone does not need more than this to be read. */
const TABLE = 560;
/** Under this height a whole hoop leaves no room in its middle: half of it does. */
const LOW = 150;
const HALF_GAINS = 1.1;
/**
 * In the space unit: between the hoop and its table, before the first name, around a mark, after the
 * name of what was gathered and between what is one over the other.
 */
const GAP = {
  beside: 3.5,
  wide: 5,
  start: 1.5,
  mark: 5.5,
  sign: 3.5,
  head: 2,
  facts: 2.5,
} as const;
/** What is drawn of each side at most and at least, in pixels. */
const SIDES = {
  wide: [112, 196],
  beside: [104, 216],
  tight: [72, 150],
  over: [94, 196],
  alone: [72, 320],
} as const;
/** How much of the width the hoop can take beside a table. */
const SHARE = { donut: 0.4, half: 0.44 } as const;
/** How many parts a hoop without a table has: more would be lines and not parts. */
const ALONE = 12;
const MIN_ROWS = 3;
/** What is inside goes under the parts only with this many lines. */
const MIN_INNER = 2;
const MAX_BELOW = 10;
/** In the space unit: a name that needs more than this in two lines is cut, and no figure leaves. */
const LONG_NAME = 50;
/** What is said under the hoop: two lines each, with the air before it. */
const FACT_AIR = 1.5;
/** In the space unit: what is said beside a hoop that is over its table. */
const FACT_WIDE = 23;
/** Under this a hoop has no room for the whole in its middle, and one that goes alone has it. */
const ROOMY = 124;

export type Mode = keyof typeof SIDES;

export interface Layout {
  readonly mode: Mode;
  readonly hoop: Hoop;
  readonly columns: readonly Planned[];
  readonly shown: readonly Part[];
  readonly hidden: readonly Part[];
  /** How many of them go in the first table; the rest, in the one beside it. */
  readonly first: number;
  readonly row: RowSize;
  /** With very little height, the head of the table is only for whoever does not see it. */
  readonly headed: boolean;
  readonly inner: readonly Inner[];
  /** The ones that are inside say which part they are in. */
  readonly says: boolean;
  readonly innerAt: "below" | "beside" | null;
  /** The table is taller than its room. */
  readonly scrolls: boolean;
  /** Where what stands out is said: in the line of the title, beside the hoop or under it. */
  readonly factsAt: "title" | "beside" | "under";
  /** How many of them fit beside it or under it. */
  readonly factsFit: number;
  /** Some name does not fit whole. */
  readonly cuts: boolean;
}

export interface Asked {
  readonly reading: Reading;
  readonly chosen: DonutOptions;
  readonly say: Sayer;
  readonly room: Room;
  /** The space unit of the theme, in pixels. */
  readonly unit: number;
  /** In every way the table can be written, from the one that says the most. */
  readonly choices: readonly (readonly Planned[])[];
  /** The order a person asked for by touching a head. */
  readonly order: Order;
  /** What was gathered is open. */
  readonly open: boolean;
  /** The part that was chosen: what is inside is only its own. */
  readonly chosenPart: string | null;
}

/**
 * In a low cell, half a hoop when its middle is larger than that of a whole one. And when the names
 * do not fit beside it, the one that leaves them whole under it.
 */
export function layoutOf(asked: Asked): Layout {
  const { shape } = asked.chosen;
  const isLow = asked.room.height < LOW;
  const first = layoutWith(asked, shape === "auto" ? "donut" : shape);
  if (!first.cuts && (shape !== "auto" || !isLow || first.mode === "over")) return first;
  const ways = [
    ...(shape === "auto" ? [layoutWith(asked, "half")] : []),
    ...(shape === "auto" && first.cuts ? [layoutWith(asked, "half", SIDES.tight[0])] : []),
    layoutWith(asked, shape === "auto" ? "donut" : shape, SIDES.tight[0]),
  ];
  if (first.cuts) return ways.find(({ cuts }) => !cuts) ?? first;
  const [half] = ways;
  return half && !half.cuts && half.hoop.hole >= HALF_GAINS * first.hoop.hole ? half : first;
}

/** `low`: how small it can be over its table. */
function layoutWith(asked: Asked, form: Form, low: number = SIDES.over[0]): Layout {
  const { reading, chosen, say, room, unit, order, open, chosenPart } = asked;
  const { width, height, inset, letters } = room;
  const { adds, below, compares } = reading;
  const row = lowest(chosen.rows);
  const rowHeight = row.units * unit;
  const head = HEAD.units * unit;
  const cut = below.length === 0 ? 0 : CUT.units * unit + below.length * rowHeight;
  const within = chosen.showWithin && chosen.showList ? reading.inner.length : 0;
  // With a single part, what is inside is all there is to say.
  const nested = within > 1;
  const text = width - 2 * inset;

  const look = {
    thickness: chosen.thickness,
    writes: chosen.showShares,
    moves: chosen.says === "change" && compares,
    halves:
      adds &&
      reading.parts.length > 1 &&
      (chosen.says === "half" || (chosen.says === "change" && !compares)),
  };
  const isMain = !chosen.showList;
  const drawingOf = (side: number) => (form === "half" ? side / 2 + AROUND : side);
  // The smallest one is what is left to do for the names: there the head of the table is not seen.
  const seen = low < SIDES.over[0] ? 0 : head;
  const isTall = height >= drawingOf(low) + GAP.head * unit + seen + MIN_ROWS * rowHeight + cut;
  const mark = chosen.mark === "none" ? 0 : GAP.mark * unit;
  const takes = (columns: readonly Planned[]) => mark + widthOf(columns, unit);
  const every = asked.choices;
  // What a figure alone does not say: what changed or, with nothing to compare, how much it is.
  const tells = ({ key }: Planned) => key === (compares ? "change" : "share");
  const telling = every.filter((columns) => columns.some(tells) || !every[0]?.some(tells));
  const besideOf = (side: number) => text - side - (GAP.beside + GAP.start) * unit;
  /** Beside a small hoop every name takes one line, without losing what changed. */
  const isShort = () => {
    const longest = Math.max(...reading.parts.map((part) => needs(say.name(part), 1, letters.row)));
    return telling.some((columns) => longest + takes(columns) <= besideOf(SIDES.tight[0]));
  };
  const mode: Mode = isMain
    ? "alone"
    : width >= WIDE
      ? "wide"
      : width >= BESIDE
        ? "beside"
        : isTall && !isShort()
          ? "over"
          : "tight";

  const sized = (side: number) => sizeFor(side, unit).side;
  const sideOf = (): number => {
    const [smallest, most] = SIDES[mode];
    const least = mode === "over" ? low : smallest;
    const tall = form === "half" ? 2 * (height - AROUND) : height;
    const grown = form === "half" ? most * 1.35 : most;
    if (mode === "alone") return Math.max(least, Math.min(tall, text, grown));
    const share = mode === "over" ? text : width * SHARE[form === "half" ? "half" : "donut"];
    const scale = { auto: 1, small: 0.8, large: 1.25 }[chosen.size];
    return Math.max(Math.min(least, tall), Math.min(tall, share, grown) * Math.min(scale, 1));
  };
  // How many lines fit, with a head and without it.
  const over = mode === "over";
  const all = reading.parts.length + (reading.rest ? 1 : 0) + (reading.gone ? 1 : 0);
  const fits = (left: number) => Math.floor((left - cut) / rowHeight);
  const hoopMost = sized(sideOf());
  const sideIn = (tall: number) => (form === "half" ? 2 * (tall - AROUND) : tall);
  const overRoom = (side: number) => height - drawingOf(side) - GAP.head * unit;
  const listRoom = over ? overRoom(Math.min(hoopMost, low)) : height;
  const headed = fits(listRoom - head) >= Math.min(MIN_ROWS, all) || fits(listRoom) === 0;
  const headRoom = headed ? head : 0;
  const capacity = Math.max(1, fits(listRoom - headRoom));
  const continues = mode === "wide" && !nested && all > capacity;

  // The names: which columns and which hoop leave them room.
  const tables = mode === "wide" && (nested || continues) ? 2 : 1;
  const tableOf = (side: number) => {
    if (over || isMain) return text;
    if (mode !== "wide") return besideOf(side);
    const left = text - side - GAP.wide * unit;
    // The first of two ends before the edge of the cell, with the same air it starts with.
    const each = (left + inset - GAP.wide * unit) / 2 - Math.max(inset, GAP.start * unit);
    return (tables === 2 ? each : Math.min(left, TABLE)) - GAP.start * unit;
  };
  const least = Math.min(hoopMost, sized(over ? low : SIDES[mode][0]));
  const comfort = Math.max(least, Math.min(hoopMost, sized(COMFORT[mode])));
  const pick = (choices: readonly (readonly Planned[])[], needed: number) => {
    for (const low of comfort === least ? [least] : [comfort, least]) {
      for (const columns of choices) {
        const taken = needed + takes(columns);
        if (taken > tableOf(low)) continue;
        // The largest hoop that leaves them room.
        for (let side = hoopMost; side > low; side = sized(side - unit)) {
          if (taken <= tableOf(side)) return { columns, side };
        }
        return { columns, side: low };
      }
    }
    return null;
  };
  /** With so many lines: what is drawn, with which columns and how tall it is. */
  const attempt = (limit: number) => {
    const { shown, hidden } = arrange(reading, { limit, order, nameOf: say.name });
    // What was gathered is a button that opens: it takes one line, with its sign.
    const names = [...shown, ...below].map((part) => ({
      name: say.name(part),
      opens: part.kind === "rest" && hidden.length > 0,
    }));
    const neededIn = (lines: 1 | 2) =>
      Math.max(
        ...names.map(({ name, opens }) =>
          opens
            ? needs(name, 1, letters.row) + GAP.sign * unit
            : lines === 1
              ? needs(name, 1, letters.row)
              : Math.min(LONG_NAME * unit, needs(name, 2, letters.row)),
        ),
      );
    const tallOf = ({ columns, side }: { columns: readonly Planned[]; side: number }) => {
      const free = tableOf(side) - takes(columns);
      const two = names.filter(
        ({ name, opens }) => !opens && linesOf(name, free, letters.row) === 2,
      ).length;
      return two * Math.max(0, 2 * letters.row.line + unit - rowHeight);
    };
    const made = (choices: readonly (readonly Planned[])[], lines: 1 | 2) => {
      const found = pick(choices, neededIn(lines));
      return found && { ...found, more: tallOf(found) };
    };
    const room = listRoom - headRoom - cut - shown.length * rowHeight;
    const twoLines = made(telling, 2);
    const last = { columns: every.at(-1) ?? [], side: least };
    // What changed is worth two lines of a name, as long as no part goes out because of it.
    const found =
      made(telling, 1) ??
      (twoLines && twoLines.more <= room ? twoLines : null) ??
      made(every, 1) ??
      twoLines ??
      made(every, 2);
    return { shown, hidden, found: found ?? { ...last, more: tallOf(last) }, cuts: !found };
  };
  const limitOf = () => {
    if (open) return Number.POSITIVE_INFINITY;
    if (isMain) return chosen.maxParts ?? ALONE;
    return chosen.maxParts ?? (continues ? Math.min(2 * capacity, MAX_PARTS) : capacity);
  };
  const isFixed = open || isMain || chosen.maxParts !== null || continues;
  let tried = attempt(limitOf());
  for (let limit = limitOf() - 1; limit > 0 && !isFixed; limit -= 1) {
    const { shown, found } = tried;
    if (shown.length * rowHeight + found.more + cut <= listRoom - headRoom) break;
    tried = attempt(limit);
  }
  const { shown, hidden, found, cuts } = tried;

  const factTall = letters.caption.line + letters.row.line + FACT_AIR * unit;
  // A whole circle has no middle: what it is a part of is said under it, and has its place.
  const kept = form === "pie" && chosen.showTotal ? GAP.facts * unit + factTall : 0;

  // Over its table, the hoop grows with what the lines leave free.
  const lines = shown.length + below.length;
  const tall = shown.length * rowHeight + found.more;
  const grown =
    over && !nested
      ? Math.max(
          found.side < hoopMost ? found.side : least,
          Math.min(
            hoopMost,
            sized(sideIn(height - GAP.head * unit - headRoom - cut - tall - kept)),
          ),
        )
      : over
        ? least
        : found.side;
  // What is said of them goes beside it, or under it when it takes the whole width.
  const factsIn = (left: number) => Math.max(0, Math.floor(left / factTall));
  const underIt = height - drawingOf(grown) - GAP.facts * unit;
  const underAlone = underIt - GAP.head * unit - headRoom - cut - tall;
  const sharing = Math.min(grown, sized(text - (GAP.beside + FACT_WIDE) * unit));
  const isAlone =
    over && grown >= ROOMY && (sharing < ROOMY || (sharing < grown && factsIn(underAlone) > 1));
  const side = over && !isAlone ? Math.max(sharing, least) : grown;
  const factsFit = isAlone
    ? factsIn(underAlone)
    : over
      ? factsIn(drawingOf(side) + FACT_AIR * unit)
      : mode === "tight"
        ? factsIn(underIt)
        : 0;
  const factsUnder = isAlone && factsFit > 0 ? GAP.facts * unit + factsFit * factTall : 0;
  const bodyRoom = (over ? overRoom(side) : height) - headRoom - factsUnder;
  const first = continues ? Math.max(capacity, Math.ceil(shown.length / 2)) : shown.length;
  const inTable = continues ? first : lines;

  // What is inside: beside the table when there is a third column, or under it in what is left.
  const innerAt = nested ? (mode === "wide" ? "beside" : "below") : null;
  const spare =
    innerAt === "beside"
      ? Math.floor((height - head) / rowHeight)
      : Math.min(MAX_BELOW, Math.floor((bodyRoom - cut - tall - CUT.units * unit) / rowHeight));
  const inner =
    innerAt === null || open || spare < MIN_INNER
      ? []
      : insideOf(reading, chosenPart, chosen.withinOrder).slice(
          0,
          Math.min(chosen.withinRows ?? spare, spare),
        );

  const hasInner = inner.length > 0 && innerAt === "below";
  const size = hasInner
    ? row
    : rowFor(
        chosen.rows,
        innerAt === "beside" ? Math.max(inTable, inner.length) : inTable,
        bodyRoom - (below.length ? CUT.units * unit : 0) - (continues ? 0 : found.more),
        unit,
      );
  const used =
    inTable * size.units * unit +
    (continues ? 0 : found.more) +
    (below.length ? CUT.units * unit : 0) +
    (hasInner ? CUT.units * unit + inner.length * rowHeight : 0);
  return {
    mode,
    factsAt: over && !isAlone ? "beside" : factsFit > 0 ? "under" : "title",
    factsFit,
    cuts,
    hoop: hoopOf(reading, shown, { ...look, form, size: sizeFor(side, unit) }),
    columns: found.columns,
    shown,
    hidden,
    first,
    row: size,
    headed,
    inner,
    says: chosenPart === null && reading.parts.length > 1,
    innerAt: inner.length > 0 ? innerAt : null,
    scrolls: used > bodyRoom + 1,
  };
}
