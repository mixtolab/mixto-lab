/**
 * The zones of a value and what they say of it (ADR 0376): in which one it is, whether that is where
 * it has to be and, if it is not, how far it is from getting back. They know nothing of what the
 * value is about: any of them may be good, one, several or none.
 */
import type { GoodWhen } from "@mixto/widgets-kit/choices";

/** What it means to be in a zone. */
export const STATES = ["good", "watch", "bad"] as const;
export type State = (typeof STATES)[number];

/** More zones than these are not told apart in the width of a card. */
export const MAX_ZONES = 6;

/** A zone as it is written by hand. The lowest one starts nowhere: it is everything under the next. */
export interface ZoneAsked {
  readonly name: string;
  readonly from: number | null;
  readonly is: State;
}

export type Called = "name" | "range" | "goal";

export interface Zone {
  /** What tells it apart from the others: two may start in the same place. */
  readonly key: string;
  readonly name: string;
  /** How it is spoken of: by the name it was given or, without one, as the range or as the goal. */
  readonly called: Called;
  readonly is: State;
  /** Where it starts: `-Infinity`, open below; `Infinity`, it is never reached. */
  readonly from: number;
  /** It starts right after its limit and not at it: the limit still belongs to the one before. */
  readonly after: boolean;
}

/** The names of the zones that have none of their own, by the side of the good one they are on. */
export interface ZoneNames {
  /** What the good one is of. */
  readonly of: Exclude<Called, "name">;
  readonly good: string;
  readonly low: string;
  readonly lower: string;
  readonly high: string;
  readonly higher: string;
  readonly other: (number: number) => string;
}

export interface Judged {
  /** The place of its zone. */
  readonly at: number;
  readonly zone: Zone;
  /** There is a good zone to be in. Without one, nothing is out of its range. */
  readonly known: boolean;
  readonly off: boolean;
  /** How far it is past the edge of the nearest good zone: over it, or under it with a minus. */
  readonly out: number;
  /** The edge of that zone; `null` while it is in a good one. */
  readonly edge: number | null;
  /** It is over the good zone, and not under it. */
  readonly over: boolean;
  /** The good zone it is in, or the nearest one. */
  readonly home: Zone | null;
}

const isGood = (zone: Pick<Zone, "is"> | undefined) => zone?.is === "good";

/** The names of all of them, with their own or by their side. */
function named(zones: readonly Omit<Zone, "key" | "called">[], names: ZoneNames): readonly Zone[] {
  const first = zones.findIndex(isGood);
  const last = zones.findLastIndex(isGood);
  const nameAt = (at: number) => {
    if (first < 0) return names.other(at + 1);
    if (at < first) return at === first - 1 ? names.low : names.lower;
    if (at > last) return at === last + 1 ? names.high : names.higher;
    return isGood(zones[at]) ? names.good : names.other(at + 1);
  };
  return zones.map((zone, at) => ({
    ...zone,
    key: String(at),
    called: zone.name.trim() === "" ? names.of : "name",
    name: zone.name.trim() || nameAt(at),
  }));
}

/**
 * The zones written by hand, from the lowest. The one without a start is the lowest; if all of them
 * have one, the first is still open below. One more without a start is not placed yet, and of two
 * that start in the same place only the last one counts.
 */
export function zonesByHand(asked: readonly ZoneAsked[], names: ZoneNames): readonly Zone[] {
  const open = asked.find(({ from }) => from === null);
  const placed = asked
    .filter((zone): zone is ZoneAsked & { from: number } => zone.from !== null)
    .sort((a, b) => a.from - b.from)
    .filter((zone, at, all) => all[at + 1]?.from !== zone.from);
  const all = open ? [open, ...placed] : placed;
  if (all.length < 2) return [];
  return named(
    all.map(({ name, is, from }, at) => ({
      name,
      is,
      from: at === 0 || from === null ? Number.NEGATIVE_INFINITY : from,
      after: false,
    })),
    names,
  );
}

/** What each zone is when nobody says it: the good one is in the middle, or on the side that is good. */
function stateIn(at: number, limits: number, goodWhen: GoodWhen): State {
  if (limits === 1) return (at === 0) === (goodWhen === "down") ? "good" : "watch";
  if (at === 1) return "good";
  return at > 2 ? "bad" : "watch";
}

/**
 * The zones between some limits that come with the data, from the lowest. A limit that did not come
 * leaves its side open: «up to 200» has no zone under it. What reaches a limit is still on its good
 * side. `null` without any limit, or if they do not go from the lowest to the highest.
 */
export function zonesBetween(
  limits: readonly (number | null)[],
  asked: readonly Pick<ZoneAsked, "name" | "is">[],
  goodWhen: GoodWhen,
  names: ZoneNames,
): readonly Zone[] | null {
  const known = limits.filter((limit) => limit !== null);
  if (known.length === 0) return null;
  if (known.some((limit, at) => limit < (known[at - 1] ?? Number.NEGATIVE_INFINITY))) return null;
  const first = limits.findIndex((limit) => limit !== null);
  const is = (at: number) => asked[at]?.is ?? stateIn(at, limits.length, goodWhen);
  return named(
    Array.from({ length: limits.length + 1 }, (_, at) => {
      const limit = limits[at - 1] ?? null;
      return {
        name: asked[at]?.name ?? "",
        is: is(at),
        from:
          at === 0
            ? Number.NEGATIVE_INFINITY
            : (limit ?? (at - 1 < first ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY)),
        after: at > 0 && is(at - 1) === "good" && is(at) !== "good",
      };
    }),
    names,
  );
}

/** In which zone a value is, and how far it is from where it has to be. */
export function judge(zones: readonly Zone[], value: number): Judged | null {
  const at = zones.findLastIndex(({ from, after }) => (after ? value > from : value >= from));
  const zone = zones[at];
  if (!zone) return null;
  const inside = isGood(zone);
  const below = zones.findLastIndex((one, place) => place < at && isGood(one));
  const above = zones.findIndex((one, place) => place > at && isGood(one));
  const ways = [
    { to: below, edge: zones[below + 1]?.from },
    { to: above, edge: zones[above]?.from },
  ].flatMap(({ to, edge }) =>
    to >= 0 && edge !== undefined && Number.isFinite(edge)
      ? [{ to, edge, far: Math.abs(value - edge) }]
      : [],
  );
  const [first, second] = ways;
  const way = first && second && second.far < first.far ? second : first;
  const off = !inside && way !== undefined;
  return {
    at,
    zone,
    known: inside || off,
    off,
    out: off && way ? value - way.edge : 0,
    edge: off && way ? way.edge : null,
    over: off && way ? way.to < at : false,
    home: inside ? zone : ((way && zones[way.to]) ?? null),
  };
}

/** Where each zone starts, of those that start somewhere. */
export const edgesOf = (zones: readonly Zone[]): readonly number[] =>
  zones.map(({ from }) => from).filter(Number.isFinite);

/** The air over and under the figures, as a part of what a zone takes. */
const AIR = 0.12;

/**
 * From where to where they are drawn. The zones at the ends have no other end: each one takes `tip`
 * times what those inside take, unless a figure goes further. It does not go under zero with nothing
 * under it, nor over the whole of a share.
 */
export function spanOf(
  edges: readonly number[],
  values: readonly number[],
  {
    tip = 1,
    share = false,
    atLeast = null,
  }: {
    readonly tip?: number;
    readonly share?: boolean;
    /** Up to where whoever builds the page wants to see, even if no figure gets there. */
    readonly atLeast?: number | null;
  } = {},
): readonly [number, number] {
  const sorted = [...edges].sort((a, b) => a - b);
  const [low, high] = [sorted[0], sorted.at(-1)];
  const [least, most] = [Math.min(...values), Math.max(...values)];
  const [bottom, top] = [low ?? least, high ?? most];
  // Without two limits to say how much one takes, what the figures move says it.
  const inner =
    low !== undefined && high !== undefined && high > low
      ? (high - low) / (new Set(sorted).size - 1)
      : Math.max(Math.abs(bottom), most - least) || 1;
  const pad = (values.length > 1 && low === undefined ? most - least || inner : inner) * AIR;
  const from = Math.min(low === undefined ? bottom : bottom - inner * tip, least - pad);
  const to = Math.max(high === undefined ? top : top + inner * tip, most + pad);
  return [
    least >= 0 && bottom >= 0 ? Math.max(0, from) : from,
    Math.max(share && most <= 1 && top <= 1 ? Math.min(1, to) : to, atLeast ?? from),
  ];
}
