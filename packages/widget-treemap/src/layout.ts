/**
 * The map, in pixels (ADR 0442). Each rectangle takes the larger of what it is worth now and what it
 * was worth: what it had is soft, what came is strong and what went away is an empty, dashed band, always
 * at the bottom, so that they are compared with each other. What is too small to say its name goes
 * under one title with the others that are, and it is still seen in there.
 */
import { block, lineOf } from "@mixto/widgets-kit/outline";
import type { Words } from "@mixto/widgets-kit/parts/ink";
import {
  type Amount,
  addUp,
  halfOf,
  type Inner,
  leftOf,
  NOTHING,
  type Part,
  type Reading,
} from "@mixto/widgets-kit/parts/reading";
import type { Room } from "@mixto/widgets-kit/parts/room";
import type { Sayer } from "@mixto/widgets-kit/parts/say";
import { insideOf, nameIn, titleIn, type Written } from "./inside";
import { type FigureKey, MAX_ITEMS, type TreemapOptions } from "./options";
import { type Box, squared } from "./squares";

/** In pixels: between two rectangles, between two that are inside a part, and between two parts. */
const AIR = 3;
const INNER_AIR = 2;
const PART_AIR = 8;
const ROUND = 3;
/** What the title of a part takes, and the least that is left under it. */
const TITLE = 20;
const UNDER_TITLE = 12;
const LEAST_TITLE = 36;
/** What goes before the title of what is opened: it goes back. */
export const BACK = 14;
/** Of a band: what is drawn, and how little of it is almost nothing. */
const SEEN = 1.5;
const ALMOST = 0.5;
/** An empty band that is lower than this has no inside: it is a dashed line. */
const LINE = 3;
const AROUND = 1.5;
/** Under this nobody points at a rectangle: the last ones go together. */
const LEAST_SIDE = 4;
/** How much wider than tall they come out. The one that leaves the fewest without a name is taken. */
const WIDE = [1.7, 1.2, 2.5, 4] as const;
/** What is more than this of everything is not one of the others: it stays, even without its name. */
const MOST_GATHERED = 0.1;

/** One of the things that take a place: a part, what is inside one, or what is left of them. */
export interface Item {
  readonly key: string;
  /** The part it is in, when it is not one itself. */
  readonly of: Part | null;
  readonly name: string;
  /** As a part: what it is worth, its row and what its color is known by. */
  readonly one: Part;
  /** What it takes, when nobody knows what it is worth. */
  readonly size?: number;
}

export interface Tile {
  readonly item: Item;
  readonly box: Box;
  /** From its own corner. */
  readonly had: string;
  readonly added: string;
  readonly lost: string;
  readonly outline: string;
  readonly words: readonly Words[];
  /** It is one of those that make half of the whole. */
  readonly strong: boolean;
}

/** Some of them under one title: those of a part, or the ones that were gathered. */
export interface Region {
  readonly part: Part;
  readonly box: Box;
  readonly outline: string;
  /** Without room for it there is none. */
  readonly title: readonly Words[];
  /** Its name is read whole. */
  readonly whole: boolean;
}

export interface MapLayout {
  readonly tiles: readonly Tile[];
  readonly regions: readonly Region[];
  /** What was opened, over its own. */
  readonly head: Region | null;
  /** The ones that go under «Others». */
  readonly gathered: readonly Item[];
}

export interface MapAsked {
  readonly reading: Reading;
  readonly chosen: TreemapOptions;
  readonly say: Sayer;
  readonly letters: Room["letters"];
  readonly width: number;
  readonly height: number;
  readonly opened: Opened;
}

/** What is being looked at closer: what is inside a part, and the ones that were gathered of it. */
export interface Opened {
  readonly part: string | null;
  /** How many times the ones that were gathered were opened. */
  readonly deeper: number;
}
export const ALL_OF_IT: Opened = { part: null, deeper: 0 };

const NOWHERE: Box = { x: 0, y: 0, width: 0, height: 0 };
/** The air between two of them comes out of each one. */
const less = (box: Box, air: number): Box => ({
  ...box,
  width: Math.max(0, box.width - air),
  height: Math.max(0, box.height - air),
});

/** What went away from it: an empty band or, when it is too low to have an inside, a line. */
const lostIn = ({ width, height }: Box, edge: number): string =>
  height - edge < LINE
    ? lineOf([
        { x: 0, y: (edge + height) / 2 },
        { x: width, y: (edge + height) / 2 },
      ])
    : block(0.5, width - 0.5, edge + 0.5, height - 0.5, {
        top: edge < 0.01 ? ROUND : 0,
        bottom: ROUND,
      });

const sizeOf = ({ value }: Amount): number => Math.max(0, value ?? 0);

const itemOf = (one: Part, name: string): Item => ({ key: one.key, of: null, name, one });

/** What is inside a part, and what its figure has that none of them says. */
function insidePart(
  reading: Reading,
  part: Part,
  say: Sayer,
  words: { left: string },
): readonly Item[] {
  const own = reading.inner
    .filter(({ of }) => of === part.key)
    .sort((a, b) => sizeOf(b.now) - sizeOf(a.now) || sizeOf(b.before) - sizeOf(a.before));
  const asPart = (inner: Inner): Part => ({
    key: inner.key,
    name: inner.name,
    kind: "part",
    now: inner.now,
    before: inner.before,
    row: inner.row,
    count: 1,
    place: part.place,
  });
  const items = own.map(
    (inner): Item => ({
      key: inner.key,
      of: part,
      name: say.inner(inner),
      one: asPart(inner),
    }),
  );
  if (!reading.adds) return items;
  const now = leftOf(
    part.now,
    own.map((one) => one.now),
  );
  const before = leftOf(
    part.before,
    own.map((one) => one.before),
  );
  if (sizeOf(now) + sizeOf(before) === 0) return items;
  const isGone = sizeOf(now) === 0;
  const left: Part = {
    ...part,
    key: `${part.key} left`,
    kind: isGone ? "gone" : "rest",
    now: isGone ? { raw: 0, value: 0 } : now,
    before,
    row: null,
  };
  return [
    ...items,
    { key: left.key, of: part, name: isGone ? say.name(left) : words.left, one: left },
  ];
}

/** All of them, as parts. */
function allOf({ parts, rest, gone }: Reading, say: Sayer): readonly Item[] {
  const all = [...parts, ...(rest ? [rest] : []), ...(gone ? [gone] : [])];
  return all.map((one) => itemOf(one, say.name(one)));
}

/** Several as one: of what does not add up, only how many they are. */
function together(items: readonly Item[], adds: boolean, key: string): Part {
  const of = (amount: (part: Part) => Amount) =>
    adds || items.length === 1 ? addUp(items.map(({ one }) => amount(one))) : NOTHING;
  return {
    key,
    name: null,
    kind: "rest",
    now: of(({ now }) => now),
    before: of(({ before }) => before),
    row: null,
    count: items.reduce((sum, { one }) => sum + one.count, 0),
    place: items[0]?.one.place ?? 0,
  };
}

export function layoutMap(asked: MapAsked): MapLayout {
  const { reading, chosen, say, letters, width, height, opened } = asked;
  const words = { left: chosen.restName.trim() || say.t("others") };
  const most = Math.min(chosen.maxParts ?? MAX_ITEMS, MAX_ITEMS);
  const moves = chosen.says === "change" && reading.compares;
  const half =
    chosen.says === "half" || (chosen.says === "change" && !reading.compares)
      ? new Set(halfOf(reading).map(({ key }) => key))
      : null;
  const areaOf = ({ one, size }: Item) =>
    size ?? Math.max(sizeOf(one.now), moves ? sizeOf(one.before) : 0);
  const saidOf = (keys: readonly { readonly says: FigureKey }[], part: Part): readonly Written[] =>
    keys
      // What is gone is worth nothing: how much it was is what is said of it.
      .filter(({ says }) => part.kind !== "gone" || says !== "value")
      .map(({ says }) => say.cell(says, part))
      .filter(({ text }) => text !== "");

  /** Where what came or went away starts: what it had goes over it. */
  const edgeOf = (item: Item, { height: tall }: Box): number => {
    const size = areaOf(item);
    const change = moves ? Math.abs(sizeOf(item.one.now) - sizeOf(item.one.before)) : 0;
    const band = size > 0 && item.size === undefined ? (change / size) * tall : 0;
    return band < ALMOST ? tall : tall - Math.min(tall, Math.max(SEEN, band));
  };
  const isRead = (item: Item, box: Box) =>
    nameIn(item.name, { ...box, edge: edgeOf(item, box) }, letters);

  const tileOf = (item: Item, own: Box): Tile => {
    const { one, of } = item;
    const edge = edgeOf(item, own);
    const rose = sizeOf(one.now) > sizeOf(one.before);
    const piece = (from: number, to: number) =>
      to - from < 0.01
        ? ""
        : block(0, own.width, from, to, {
            top: from < 0.01 ? ROUND : 0,
            bottom: to > own.height - 0.01 ? ROUND : 0,
          });
    return {
      item,
      box: own,
      had: piece(0, edge),
      added: rose ? piece(edge, own.height) : "",
      lost: rose || edge === own.height ? "" : lostIn(own, edge),
      outline: block(-AROUND, own.width + AROUND, -AROUND, own.height + AROUND, {
        top: ROUND + 1,
        bottom: ROUND + 1,
      }),
      words:
        item.name === ""
          ? []
          : insideOf(item.name, saidOf(chosen.figures, one), { ...own, edge }, letters),
      strong: half?.has((of ?? one).key) ?? false,
    };
  };

  /**
   * One after another in a box; the ones past the cap, or that nobody could point at, go together. What
   * is already under «Others» does not say it again (`isRest`).
   */
  const placedIn = (
    items: readonly Item[],
    box: Box,
    wide: number,
    most: number,
    isRest: boolean,
  ): readonly Tile[] => {
    const grown = { ...box, width: box.width + INNER_AIR, height: box.height + INNER_AIR };
    const upTo = (count: number): readonly Item[] => {
      const tail = items.slice(count);
      const [first] = tail;
      if (tail.length < 2 || !first) return items;
      const one = together(tail, reading.adds, "tail");
      const size = tail.reduce((sum, item) => sum + areaOf(item), 0);
      // Its figure may not be known: it takes what each of them takes.
      const name = isRest ? "" : say.name(one);
      return [
        ...items.slice(0, count),
        { key: `${first.key} tail`, of: first.of, name, one, size },
      ];
    };
    let own = items.length > most ? upTo(most - 1) : items;
    for (let turn = 0; turn < items.length; turn += 1) {
      const boxes = squared(own.map(areaOf), grown, wide).map((at) => less(at, INNER_AIR));
      const small = boxes.findIndex(({ width, height }) => Math.min(width, height) < LEAST_SIDE);
      if (small < 0 || small >= own.length - 1) {
        return own.map((item, at) => tileOf(item, boxes[at] ?? NOWHERE));
      }
      own = upTo(small);
    }
    return [];
  };

  /** In the way in which more of them say what they are called. */
  const placed = (
    items: readonly Item[],
    box: Box,
    cap = most,
    isRest = false,
  ): readonly Tile[] => {
    const named = (tiles: readonly Tile[]) => tiles.filter(({ words }) => words.length > 0).length;
    const [first = [], ...others] = WIDE.map((wide) => placedIn(items, box, wide, cap, isRest));
    return others.reduce((one, other) => (named(other) > named(one) ? other : one), first);
  };

  const regionOf = (
    part: Part,
    box: Box,
    figures: readonly Written[],
    name: string,
    before = 0,
  ): Region => ({
    part,
    box,
    whole: box.height >= TITLE + UNDER_TITLE && letters.caption.widthOf(name) <= box.width - before,
    outline: block(-AROUND, box.width + AROUND, -AROUND, box.height + AROUND, {
      top: ROUND + 1,
      bottom: ROUND + 1,
    }),
    title:
      box.width >= LEAST_TITLE && box.height >= TITLE + UNDER_TITLE
        ? titleIn(name, figures, box.width, before, letters)
        : [],
  });
  const under = ({ box, title }: Region): Box =>
    title.length === 0
      ? box
      : { ...box, y: box.y + TITLE, height: Math.max(0, box.height - TITLE) };

  /** With the ones that do not say their name under a single title. */
  const gathering = (items: readonly Item[], box: Box, key: string) => {
    const kept = items.filter(({ one }) => one.kind !== "gone");
    const gone = items.filter(({ one }) => one.kind === "gone");
    const grown = { ...box, width: box.width + AIR, height: box.height + AIR };
    /** The first `count` of them on their own, and the rest in one place. */
    const split = (count: number, wide: number) => {
      const others = kept.slice(count);
      const shown = [...kept.slice(0, count), ...gone];
      const sizes = shown.map(areaOf);
      if (others.length > 0) {
        sizes.splice(
          count,
          0,
          others.reduce((sum, item) => sum + areaOf(item), 0),
        );
      }
      const boxes = squared(sizes, grown, wide).map((at) => less(at, AIR));
      const [at] = others.length > 0 ? boxes.splice(count, 1) : [];
      const part = together(others, reading.adds, key);
      const region = at ? regionOf(part, at, saidOf(chosen.titles, part), say.name(part)) : null;
      return { count, wide, others, shown, boxes, region };
    };
    type Split = ReturnType<typeof split>;
    /** How many say what they are called; two that read the same do not. */
    const readIn = ({ shown, boxes }: Split, stops: boolean): number => {
      const read = new Map<string, string>();
      let count = 0;
      // The smallest ones are the first that do not.
      for (let at = shown.length - 1; at >= 0; at -= 1) {
        const [item, own] = [shown[at], boxes[at]];
        if (!item || !own) continue;
        const name = isRead(item, own)?.lines.join(" ");
        const isTold = name !== undefined && (read.get(name) ?? item.name) === item.name;
        if (isTold) read.set(name, item.name);
        if (isTold || item.one.kind === "gone") count += 1;
        else if (stops) return 0;
      }
      return count;
    };
    const total = kept.reduce((sum, item) => sum + areaOf(item), 0);
    const first = kept.length <= most ? kept.length : Math.max(1, most - 1);
    /** As few of them gathered as it takes for the others to say their name. */
    const gathered = (wide: number): readonly Split[] => {
      for (let count = first; count > 0; count -= 1) {
        const last = count < first ? kept[count] : undefined;
        if (last && areaOf(last) > MOST_GATHERED * total) return [];
        // Only one of them is not «others»: it would be the same with another name.
        if (kept.length - count === 1) continue;
        const one = split(count, wide);
        if (one.region && !one.region.whole) continue;
        if (readIn(one, true) === one.shown.length) return [one];
      }
      return [];
    };
    const found = chosen.gather ? WIDE.flatMap(gathered) : [];
    const [start, ...ways] = found.length > 0 ? found : WIDE.map((wide) => split(first, wide));
    const worth = (one: Split) => (found.length > 0 ? one.count : readIn(one, false));
    if (!start) return { tiles: [], regions: [], gathered: [] };
    const best = ways.reduce((one, other) => (worth(other) > worth(one) ? other : one), start);
    const { region, shown, boxes, others } = best;
    // All of them together are as many as were asked for.
    const left = Math.max(1, most - kept.length + others.length);
    const tiles = shown.map((item, at) => tileOf(item, boxes[at] ?? NOWHERE));
    return {
      tiles: region ? [...tiles, ...placed(others, under(region), left, true)] : tiles,
      regions: region ? [region] : [],
      gathered: others,
    };
  };

  const surface: Box = { x: 0, y: 0, width, height };
  const all = allOf(reading, say);
  const inside = reading.within
    ? (reading.parts.find(({ key }) => key === opened.part) ?? null)
    : null;

  if (reading.within && !inside) {
    const grown = { ...surface, width: width + PART_AIR, height: height + PART_AIR };
    const boxes = squared(all.map(areaOf), grown, WIDE[0]).map((at) => less(at, PART_AIR));
    const regions: Region[] = [];
    const tiles = all.flatMap((item, index) => {
      const box = boxes[index] ?? NOWHERE;
      const { one } = item;
      // What was gathered or is gone has nothing inside that is known: it is one rectangle.
      if (one.kind !== "part") return [tileOf(item, box)];
      const region = regionOf(one, box, saidOf(chosen.titles, one), item.name);
      regions.push(region);
      return placed(insidePart(reading, one, say, words), under(region));
    });
    return { tiles, regions, head: null, gathered: [] };
  }

  // Going closer: first to what is inside a part, and then to the ones that did not say their name.
  let level = inside ? insidePart(reading, inside, say, words) : all;
  let deeper = 0;
  const closer = { ...surface, y: TITLE, height: height - TITLE };
  while (deeper < opened.deeper) {
    const box = inside || deeper > 0 ? closer : surface;
    const { gathered } = gathering(level, box, "rest");
    if (gathered.length === 0) break;
    level = gathered;
    deeper += 1;
  }
  const key = deeper === 0 ? "rest" : `rest ${deeper}`;
  // As the title that was touched to get here.
  const from = deeper > 1 ? `rest ${deeper - 1}` : "rest";
  const part = deeper > 0 ? together(level, reading.adds, from) : inside;
  if (!part) return { ...gathering(level, surface, key), head: null };
  const head = regionOf(part, surface, saidOf(chosen.titles, part), say.name(part), BACK);
  return { ...gathering(level, under(head), key), head };
}
