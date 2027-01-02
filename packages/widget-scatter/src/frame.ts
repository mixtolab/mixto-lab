/**
 * Where everything goes in the drawing (ADR 0413): from where to where each axis goes, its figures,
 * and the place of each point, in pixels. A few that are so far that the others would end up
 * together do not stretch the axis: they go at the edge, each one with its name and its figure.
 */
import { toDecimals } from "@mixto/widgets-kit/columns";
import type { AxisScale, ScatterOptions } from "./options";
import { type Point, placing, type Reading, type Usual } from "./read";
import type { Sayer } from "./say";

export type Edge = "top" | "bottom" | "left" | "right";
export type Box = readonly [left: number, top: number, right: number, bottom: number];

/** A point where it is drawn. */
export interface Mark {
  readonly point: Point;
  readonly x: number;
  readonly y: number;
  /** It is farther than where the drawing ends, on that side. */
  readonly edge: Edge | null;
}

/** What is written beside one that is over the drawing or under it, and on which side of it. */
export interface Lane {
  readonly name: string;
  readonly figure: string;
  readonly before: boolean;
}

export interface Tick {
  readonly at: number;
  readonly text: string;
}

export interface Frame {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly across: (u: number) => number;
  readonly up: (v: number) => number;
  /** What place of its axis is at a pixel. */
  readonly back: (x: number) => number;
  readonly marks: readonly Mark[];
  readonly lanes: ReadonlyMap<number, Lane>;
  readonly xTicks: readonly Tick[];
  readonly yTicks: readonly Tick[];
}

/** Over the drawing, what the vertical axis is of; under it, the figures of the other and its name. */
export const HEAD = 24;
export const FOOT = 40;
const LINE = 16;
/** Between the figures of the axis and the drawing. */
const AXIS_AIR = 8;
const AIR = 14;
const CORNER_AIR = 30;
/** Where the ones at the sides go, apart from the others. */
const SIDE_LANE = 20;
const MARK_AIR = 9;

/** With fewer, there is nothing to tell a far one from. */
const ENOUGH = 20;
const MOST_FAR = 8;
const FAR_SHARE = 0.04;
/** How much of the drawing each one that leaves has to give back to the others, and all of them. */
const WORTH_EACH = 0.035;
const WORTH = 0.25;

/** From where to where an axis is drawn, without the few that would stretch it for all the others. */
export function reach(values: readonly number[]): readonly [from: number, to: number] {
  const sorted = [...values].sort((a, b) => a - b);
  const count = sorted.length;
  const at = (index: number) => sorted[index] ?? 0;
  const whole = at(count - 1) - at(0);
  const all = [at(0), at(count - 1)] as const;
  if (count < ENOUGH || whole === 0) return all;
  const most = Math.min(MOST_FAR, Math.floor(count * FAR_SHARE));
  let best = { gain: 0, given: 0, range: all as readonly [number, number] };
  for (let low = 0; low <= most; low += 1) {
    for (let high = 0; high <= most - low; high += 1) {
      const range = [at(low), at(count - 1 - high)] as const;
      const given = 1 - (range[1] - range[0]) / whole;
      const gain = given - WORTH_EACH * (low + high);
      if (gain > best.gain) best = { gain, given, range };
    }
  }
  return best.given >= WORTH ? best.range : all;
}

interface Step {
  readonly at: number;
  readonly value: number;
}

/** The round figures of an axis, more or less as many as asked. */
export function stepsOf(from: number, to: number, count: number, scale: AxisScale): Step[] {
  if (scale === "times") {
    const parts = to - from > 2.2 ? [1, 3] : [1, 2, 5];
    const all: Step[] = [];
    for (let power = Math.floor(from); power <= Math.ceil(to); power += 1) {
      for (const part of parts) {
        const value = toDecimals(part * 10 ** power, Math.max(0, -power));
        const at = Math.log10(value);
        if (at >= from && at <= to) all.push({ at, value });
      }
    }
    if (all.length < 3) {
      return stepsOf(10 ** from, 10 ** to, count, "even").flatMap(({ value }) =>
        value > 0 ? [{ at: Math.log10(value), value }] : [],
      );
    }
    const every = Math.ceil(all.length / (count + 1));
    return all.filter((_, at) => at % every === 0);
  }
  const rough = (to - from) / Math.max(1, count);
  if (!(rough > 0)) return [{ at: from, value: from }];
  const power = Math.floor(Math.log10(rough));
  const lead = rough / 10 ** power;
  const step = (lead < 1.5 ? 1 : lead < 3.5 ? 2 : lead < 7.5 ? 5 : 10) * 10 ** power;
  const found: Step[] = [];
  for (let at = Math.ceil(from / step - 1e-9); at * step <= to + step * 1e-6; at += 1) {
    const value = toDecimals(at * step, Math.max(0, -power)) || 0;
    found.push({ at: value, value });
  }
  return found;
}

const clamp = (value: number, from: number, to: number) => Math.max(from, Math.min(to, value));

/** Room over and under what follows them, so that the band is seen: up to a part of the drawing. */
function withBand(
  [from, to]: readonly [number, number],
  [left, right]: readonly [number, number],
  usual: readonly Usual[],
  points: readonly Point[],
  scale: AxisScale,
): readonly [number, number] {
  let [low, high] = [from, to];
  const lowest = points.reduce((min, { v }) => Math.min(min, v), Number.POSITIVE_INFINITY);
  // What is never under zero is not given an axis that says it could be.
  const floor = lowest >= 0 && scale === "even" ? 0 : Number.NEGATIVE_INFINITY;
  for (const { follow, ...own } of usual) {
    if (!follow) continue;
    const more = (to - from) * 0.3;
    const sides = [left, right].map((u) => follow.at(clamp(u, own.from, own.to)));
    const [under, over] = [Math.min(...sides) + follow.low, Math.max(...sides) + follow.high];
    low = Math.max(Math.min(floor, low), Math.min(low, Math.max(under, from - more)));
    high = Math.max(high, Math.min(over, to + more));
  }
  return [low, high];
}

/** One that is nowhere but at a place has an axis around it. */
const opened = ([from, to]: readonly [number, number]): readonly [number, number] => {
  if (from !== to) return [from, to];
  const around = Math.abs(from) * 0.2 || 1;
  return [from - around, to + around];
};

/** A name without its end, so that it fits with its figure. */
export function cutTo(
  name: string,
  width: number,
  widthOf: (text: string) => number,
  least = 4,
): string {
  if (widthOf(name) <= width) return name;
  const letters = [...name];
  let short = name;
  while (letters.length > least && widthOf(short) > width) {
    letters.pop();
    short = `${letters.join("").trimEnd()}…`;
  }
  return short;
}

interface Asked {
  readonly reading: Reading;
  readonly chosen: Pick<ScatterOptions, "far" | "xScale" | "yScale">;
  readonly say: Sayer;
  readonly width: number;
  readonly height: number;
  /** Where what is written starts. */
  readonly inset: number;
  /** The drawing goes on to the list beside it; if not, it ends where the cell does. */
  readonly toEdge: boolean;
  readonly widthOf: (text: string) => number;
}

/** How much taller the others have to end up for the far ones to be out of their place. */
const WORTH_LANES = 1.3;

/**
 * The far ones over the drawing and under it take a line each. When those lines leave the others no
 * taller than the whole axis would, each one goes in its place.
 */
export function frameOf(asked: Asked): Frame {
  const apart = frameWith(asked, asked.chosen.far);
  if (!apart.marks.some(({ edge }) => edge === "top" || edge === "bottom")) return apart;
  const whole = frameWith(asked, "stretch");
  const tall = (frame: Frame) => frame.up(0) - frame.up(1);
  return tall(apart) >= tall(whole) * WORTH_LANES ? apart : whole;
}

function frameWith(
  { reading, chosen, say, width, height, inset, toEdge, widthOf }: Asked,
  upFar: ScatterOptions["far"],
): Frame {
  const { points, usual, cut, kind } = reading;
  const [us, vs] = [points.map(({ u }) => u), points.map(({ v }) => v)];
  const range = (
    values: readonly number[],
    split: number | null,
    scale: AxisScale,
    far: ScatterOptions["far"],
  ) => {
    const [from, to] = far === "edge" ? reach(values) : [Math.min(...values), Math.max(...values)];
    const line = split === null ? from : placing[scale].to(split);
    return Number.isFinite(line)
      ? ([Math.min(from, line), Math.max(to, line)] as const)
      : ([from, to] as const);
  };
  const [x0, x1] = opened(range(us, cut.x, chosen.xScale, chosen.far));
  const [y0, y1] = withBand(
    opened(range(vs, cut.y, chosen.yScale, upFar)),
    [x0, x1],
    usual,
    points,
    chosen.yScale,
  );

  const [top, bottom] = [HEAD, Math.max(HEAD + 40, height - FOOT)];
  const tall = bottom - top;
  const sideways = (at: number) => (at > x1 ? "right" : at < x0 ? "left" : null);
  const upright = (at: number) => (at > y1 ? "top" : at < y0 ? "bottom" : null);
  const edges = points.map(({ u, v }) => sideways(u) ?? upright(v));
  const over = (edge: Edge) => edges.some((one) => one === edge);

  const rows = Math.max(2, Math.round(tall / 62));
  const beyond = (y1 - y0) * 0.03;
  const ySteps = stepsOf(y0 - beyond, y1 + beyond, rows, chosen.yScale);
  const writeY = say.y.ticks(ySteps.map(({ value }) => value));
  const yTexts = ySteps.map(({ at, value }) => ({ at, text: writeY(value) }));
  const left = Math.ceil(
    inset + Math.max(0, ...yTexts.map(({ text }) => widthOf(text))) + AXIS_AIR,
  );
  const right = toEdge ? width : width - inset;
  const air = kind === "corners" ? CORNER_AIR : AIR;
  const start = left + air + (over("left") ? SIDE_LANE : 0);
  const span = Math.max(1, right - air - (over("right") ? SIDE_LANE : 0) - start);
  const across = (u: number) => start + ((u - x0) / (x1 - x0)) * span;
  const back = (x: number) => x0 + ((x - start) / span) * (x1 - x0);

  // Those over the drawing and under it go in lanes of their own, the farthest one outermost.
  const lanes = new Map<number, Lane>();
  const laneOf = new Map<number, number>();
  const lanesAt = (edge: "top" | "bottom"): number => {
    const taken: (readonly [number, number])[][] = [];
    const there = points
      .filter((_, at) => edges[at] === edge)
      .sort((a, b) => (edge === "top" ? b.v - a.v : a.v - b.v));
    for (const point of there) {
      const x = across(point.u);
      const figure = say.y.of(point);
      const room = Math.max(right - 12 - x, x - left - 12) - widthOf(` ${figure}`) - 8;
      const name = cutTo(point.name, room, widthOf);
      const wide = widthOf(`${name} ${figure}`) + 8;
      const sides = [
        { before: false, from: x - 7, to: x + 9 + wide },
        { before: true, from: x - 9 - wide, to: x + 7 },
      ].filter(({ from, to }) => from > left + 1 && to < right - 1);
      // Not before the last lane: the order says which one is farther.
      let lane = Math.max(0, taken.length - 1);
      let side: (typeof sides)[number] | undefined;
      for (; lane <= taken.length && !side; lane += 1) {
        side = sides.find(({ from, to }) =>
          (taken[lane] ?? []).every(([a, b]) => to < a || from > b),
        );
        if (side) break;
      }
      const put = side ?? { before: false, from: x - 7, to: x + 7 };
      const at = side ? lane : taken.length;
      const row = taken[at] ?? [];
      taken[at] = row;
      row.push([put.from, put.to]);
      laneOf.set(point.at, at);
      lanes.set(point.at, { name, figure, before: put.before });
    }
    return taken.length * LINE;
  };
  const [above, under] = [lanesAt("top"), lanesAt("bottom")];
  const low = bottom - air - under;
  const high = Math.max(1, tall - air * 2 - above - under);
  const up = (v: number) => low - ((v - y0) / (y1 - y0)) * high;

  const marks = points.map((point, at): Mark => {
    const edge = edges[at] ?? null;
    const lane = laneOf.get(point.at);
    return {
      point,
      edge,
      x: clamp(across(point.u), left + MARK_AIR, right - MARK_AIR),
      y:
        lane === undefined
          ? clamp(up(point.v), top + MARK_AIR, bottom - MARK_AIR)
          : edge === "top"
            ? top + 11 + lane * LINE
            : bottom - MARK_AIR - lane * LINE,
    };
  });

  // As many figures as fit without one over the next.
  const xStepsOf = (count: number) => {
    const steps = stepsOf(x0, x1, count, chosen.xScale);
    const write = say.x.ticks(steps.map(({ value }) => value));
    return steps.map(({ at, value }) => ({ at, text: write(value), x: across(at) }));
  };
  const fits = (steps: ReturnType<typeof xStepsOf>) =>
    steps.every(({ x, text }, at) => {
      const next = steps[at + 1];
      return !next || next.x - x >= (widthOf(text) + widthOf(next.text)) / 2 + AXIS_AIR;
    });
  let count = Math.max(1, Math.round((right - left) / 84));
  let xSteps = xStepsOf(count);
  while (count > 1 && !fits(xSteps)) {
    count -= 1;
    xSteps = xStepsOf(count);
  }

  return {
    width,
    height,
    left,
    right,
    top,
    bottom,
    across,
    up,
    back,
    marks,
    lanes,
    xTicks: fits(xSteps)
      ? xSteps.map(({ x, text }) => ({ at: x, text }))
      : xSteps.slice(0, 1).map(({ x, text }) => ({ at: x, text })),
    yTicks: yTexts
      .map(({ at, text }) => ({ at: up(at), text }))
      .filter(({ at }) => at > top + 2 && at <= bottom + 0.5),
  };
}
