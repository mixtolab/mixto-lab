/**
 * The hoop, in pixels from its middle. Each part takes the larger of what it is worth now and what
 * it was worth before: what it had is soft, what came is strong and what went away is an empty,
 * dashed stretch. So the hoop says what moved it, and not only how it is split.
 *
 * What does not add up has no share of anything: its parts are as wide as each other, each one as
 * far out as its figure, and a dashed line is the figure of all of them.
 */
import { coordinate, placed } from "@mixto/widgets-kit/outline";
import { halfOf, type Part, type Reading } from "@mixto/widgets-kit/parts/reading";
import type { Shape, Thickness } from "./options";
import type { HoopSize } from "./sizes";

export type Form = Exclude<Shape, "auto">;

/** How thick the hoop is, as a share of its radius. */
const THICK: Readonly<Record<Thickness, number>> = { thin: 0.22, medium: 0.34, thick: 0.46 };
/** Where the parts of what does not add up start. */
const INNER: Readonly<Record<Thickness, number>> = { thin: 0.58, medium: 0.46, thick: 0.34 };
const SMALL = 190;
/** Around it, for the outline of a part. */
export const AROUND = 4;
const ROUND = 2.5;
const AIR = 3;
/** What is written in a part needs this thickness and this length. */
const WRITES = { thick: 29, long: 38 } as const;
/** Under this, a stretch is not seen. */
const SEEN = 0.75;
/** Where in a whole circle what is written goes. */
const WRITTEN_AT = 0.68;
const TURN = Math.PI * 2;

const point = (radius: number, angle: number): string =>
  placed({ x: radius * Math.sin(angle), y: -radius * Math.cos(angle) });

/** A stretch of the hoop, with the air it leaves at its ends and its corners a little round. */
export function slice(
  inner: number,
  outer: number,
  from: number,
  to: number,
  air: number,
  round = 0,
): string {
  const margin = air / 2;
  const arc = (radius: number, way: 0 | 1, [a, b]: readonly [number, number]) =>
    `A${coordinate(radius)} ${coordinate(radius)} 0 ${b - a > Math.PI ? 1 : 0} ${way} `;
  if (to - from > TURN - 1e-6) {
    const hoop = (radius: number, way: 0 | 1) =>
      `M${point(radius, 0)}${arc(radius, way, [0, TURN])}${point(radius, Math.PI)}${arc(radius, way, [0, TURN])}${point(radius, 0)}Z`;
    return hoop(outer, 1) + (inner > 1 ? hoop(inner, 0) : "");
  }
  // Its two ends go straight, as far from where it starts at one radius as at another.
  const start = (radius: number) => from + margin / radius;
  const end = (radius: number) => to - margin / radius;
  const long = end(outer) - start(outer);
  if (long <= 0) return "";
  const corner = Math.min(round, (outer - inner) / 2, (long * outer) / 2);
  const out: readonly [number, number] = [
    start(outer) + corner / outer,
    end(outer) - corner / outer,
  ];
  const edge = [
    `M${point(outer - corner, start(outer - corner))}`,
    `Q${point(outer, start(outer))} ${point(outer, out[0])}`,
    `${arc(outer, 1, out)}${point(outer, out[1])}`,
    `Q${point(outer, end(outer))} ${point(outer - corner, end(outer - corner))}`,
  ].join("");
  const middle = (from + to) / 2;
  if (inner <= 2) {
    const tip = Math.min(outer - corner, margin / Math.max(Math.sin((to - from) / 2), 0.2));
    return `${edge}L${point(tip, middle)}Z`;
  }
  const short = end(inner) - start(inner);
  // Too narrow to have an edge inside: both ends meet.
  if (short <= 0) return `${edge}L${point(inner, middle)}Z`;
  const fold = Math.min(corner, (short * inner) / 2);
  const into: readonly [number, number] = [start(inner) + fold / inner, end(inner) - fold / inner];
  return [
    edge,
    `L${point(inner + fold, end(inner + fold))}`,
    `Q${point(inner, end(inner))} ${point(inner, into[1])}`,
    `${arc(inner, 0, into)}${point(inner, into[0])}`,
    `Q${point(inner, start(inner))} ${point(inner + fold, start(inner + fold))}Z`,
  ].join("");
}

/** What is painted of a part. */
export interface Piece {
  readonly part: Part;
  /** From 0 to 1 of the turn: where it starts, its middle and where it ends. */
  readonly from: number;
  readonly at: number;
  readonly to: number;
  readonly had: string;
  readonly added: string;
  readonly lost: string;
  /** Around what is there, when it is pointed at. */
  readonly outline: string;
  readonly touch: string;
  /** Where its figure can be written, if it can. */
  readonly label: { readonly x: number; readonly y: number } | null;
  readonly strong: boolean;
}

export interface Hoop {
  readonly form: Form;
  readonly width: number;
  readonly height: number;
  /** The class that makes it that wide. */
  readonly box: string;
  /** The radius of the hole; 0, there is none. */
  readonly hole: number;
  readonly pieces: readonly Piece[];
  /** The line of the whole, for what does not add up. */
  readonly line: string | null;
  /**
   * The middle line of the whole turn, which opens the hoop when it arrives. It is drawn with a
   * stroke of a space unit: `scale` is what makes it cover the hoop.
   */
  readonly sweep: { readonly d: string; readonly scale: number; readonly length: number };
}

const figure = (value: number | null): number => Math.max(0, value ?? 0);

/** How thick the hoop is for a side; what is written in it needs its own. */
const thicknessOf = (side: number, thickness: Thickness, writes: boolean): number => {
  const own = thickness === "medium" && side < SMALL ? THICK.medium - 0.02 : THICK[thickness];
  return writes ? Math.max(own, THICK.thick) : own;
};

/** The radius of the hole of a hoop of that side: what goes in the middle has to fit in it. */
export function holeOf(side: number, { form, adds, thickness, writes }: Look): number {
  if (form === "pie") return 0;
  const radius = side / 2 - AROUND;
  return radius * (adds ? 1 - thicknessOf(side, thickness, writes) : INNER[thickness]);
}

interface Look {
  readonly form: Form;
  readonly adds: boolean;
  readonly thickness: Thickness;
  readonly writes: boolean;
}

export function hoopOf(
  reading: Reading,
  shown: readonly Part[],
  {
    size,
    moves,
    halves,
    ...look
  }: Omit<Look, "adds"> & {
    readonly size: HoopSize;
    /** It says what came and what went away. */
    readonly moves: boolean;
    /** It says which make half of the whole. */
    readonly halves: boolean;
  },
): Hoop {
  const { adds, whole } = reading;
  const { form, writes } = look;
  const { side, unit, box } = size;
  const isHalf = form === "half";
  const radius = side / 2 - AROUND;
  const hole = holeOf(side, { ...look, adds });
  const middle = (radius + hole) / 2;
  const [start, turn] = isHalf ? [-Math.PI / 2, Math.PI] : [0, TURN];
  const drawn = adds ? shown : shown.filter(({ now }) => now.value !== null);
  const isMoved = adds && moves && reading.compares;
  const sizeOf = ({ now, before }: Part) => {
    if (!adds) return 1;
    return isMoved ? Math.max(figure(now.value), figure(before.value)) : figure(now.value);
  };
  const all = drawn.reduce((sum, part) => sum + sizeOf(part), 0) || 1;
  const most = Math.max(...drawn.map(({ now }) => figure(now.value)), figure(whole.now.value), 0);
  const reach = (value: number) => hole + (most > 0 ? value / most : 0) * (radius - hole);
  const limit = reach(figure(whole.now.value));
  const strong = new Set(halves ? halfOf(reading).map(({ key }) => key) : []);
  const alone = drawn.length === 1;

  let angle = start;
  const pieces = drawn.map((part): Piece => {
    const from = angle;
    const taken = (sizeOf(part) / all) * turn;
    angle += taken;
    const to = angle;
    const long = taken * middle;
    const round = Math.min(ROUND, long / 5);
    const air = alone ? 0 : Math.min(adds ? AIR : AIR + 1, long * 0.3);
    const share = (at: number) => (at - start) / turn;
    const place = { from: share(from), at: share((from + to) / 2), to: share(to) };
    const now = figure(part.now.value);
    const label = (from: number, to: number, [low, high]: readonly [number, number]) => {
      const room = { thick: high - low, long: (to - from) * ((low + high) / 2) };
      if (!writes || room.thick < WRITES.thick || room.long < WRITES.long) return null;
      // A whole turn has its middle at the bottom, where nobody starts to read.
      const at = alone && !isHalf ? from + 0.5 : (from + to) / 2;
      const out = form === "pie" && adds ? high * WRITTEN_AT : (low + high) / 2;
      return { x: out * Math.sin(at), y: -out * Math.cos(at) };
    };
    const shared = { part, ...place, strong: strong.has(part.key) };
    const touch = slice(Math.max(hole - 6, 0), radius + AROUND, from, to, 0);
    const around = (high: number, end: number) =>
      slice(Math.max(hole - 2.5, 0), high + 2.5, from, end, alone ? 0 : air - 5);

    if (!adds) {
      const high = reach(now);
      const over = high > limit + 0.5;
      return {
        ...shared,
        had: slice(hole, over ? limit : high, from, to, air, round),
        added: over ? slice(hole, high, from, to, air, round) : "",
        lost: "",
        outline: around(Math.max(high, hole + 6), to),
        touch,
        label: label(from, to, [hole, over ? limit : high]),
      };
    }
    const at = (value: number) => from + (value / all) * turn;
    const end = at(now);
    const kept = isMoved ? at(Math.min(now, figure(part.before.value))) : end;
    const [came, went] = [(end - kept) * middle, (to - end) * middle];
    const grew = came > SEEN;
    const lostAir = Math.min(air, went * 0.3);
    return {
      ...shared,
      had:
        now > 0 ? slice(hole, radius, from, grew ? kept + air / 2 / middle : end, air, round) : "",
      // It starts a little before, under what was already there: there is no hole between the two.
      added: grew
        ? slice(hole, radius, Math.max(from, kept - (4 + air) / middle), end, air, round)
        : "",
      lost:
        went <= 1
          ? ""
          : went > 3.5
            ? slice(hole + 0.5, radius - 0.5, end, to, lostAir + 1, ROUND)
            : `M${point(hole + 1, (end + to) / 2)}L${point(radius - 1, (end + to) / 2)}`,
      outline: around(radius, alone ? to : Math.max(end, from + 3 / middle)),
      touch,
      label: label(from, kept, [hole, radius]),
    };
  });

  const wide = form === "pie" ? radius + 12 : radius - hole + 24;
  const scale = wide / unit;
  const opens = (form === "pie" ? wide / 2 : middle) / scale;
  /** A line along the turn, in two stretches: one alone cannot say a whole turn. */
  const along = (out: number) => {
    const arc = (to: number) => `A${coordinate(out)} ${coordinate(out)} 0 0 1 ${point(out, to)}`;
    return `M${point(out, start)}${arc(start + turn / 2)}${arc(start + turn - 1e-4)}`;
  };
  return {
    form,
    width: side,
    height: isHalf ? side / 2 + AROUND : side,
    box,
    hole,
    pieces,
    line: adds || limit <= hole ? null : along(limit),
    sweep: { d: along(opens), scale, length: opens * turn },
  };
}
