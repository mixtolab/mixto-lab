/**
 * What the scatter knows before drawing it (ADR 0193 and 0413): one point per row that brings its
 * two measures, what is usual among them and which ones go out of it. A row without either of the
 * two is not drawn, nor is one at zero or under it on an axis that goes by times; past the cap of
 * points those that follow are not drawn either. Each of the three is counted, so that it is said.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { toNumber } from "@mixto/widgets-kit/numbers";
import { capParts, cell, partKey, slotColumn, valuesAsTheyGo } from "@mixto/widgets-kit/parts";
import type { AxisScale, Band, Line, Quadrant, ScatterOptions, Star } from "./options";
import {
  averageOf,
  curved,
  type Expected,
  fences,
  grainOf,
  medianOf,
  type Place,
  ranksOf,
  straight,
  type Together,
  together,
} from "./usual";

/** `-1`: under what is usual; `1`: over it. */
export type Side = -1 | 0 | 1;
export type Axis = "x" | "y";

export interface Point extends Place {
  /** Its place among the points. */
  readonly at: number;
  /** The row of `main.rows` that draws it (ADR 0205). */
  readonly row: number;
  /** As it is written. Without a column of names, by its number. */
  readonly name: string;
  /** Its place among the groups; -1 without them. */
  readonly group: number;
  readonly x: number;
  readonly y: number;
  /** As they came: a long one is written without losing any digit. */
  readonly raw: Readonly<Record<Axis, unknown>>;
  /** The place of each measure among all of them, from the highest. */
  readonly rank: Readonly<Record<Axis, number>>;
  readonly off: Side;
  /** How far out it is, for as wide as what is usual is: to say first the farthest. */
  readonly far: number;
  /** What was expected of it and how far it is from it; `null` if nothing is expected. */
  readonly expected: number | null;
  readonly gap: number | null;
  /** In the center: on which side of it each measure is, and with which of them it goes out more. */
  readonly out: Readonly<Record<Axis, Side>>;
  readonly by: Axis;
  readonly corner: Quadrant | null;
}

export interface PointGroup {
  readonly name: string;
  /** Those past the cap, as one. */
  readonly rest: boolean;
  readonly points: readonly Point[];
}

/** What is usual for some of them: for all, or for those of a group. */
export interface Usual {
  readonly group: number | null;
  /** From where to where they go across. */
  readonly from: number;
  readonly to: number;
  /** What is expected and how far from it is still usual; `null`, it is a box. */
  readonly follow: {
    readonly at: Expected;
    readonly low: number;
    readonly high: number;
    readonly bends: boolean;
    /** How much it goes up by each step across, from one end to the other. */
    readonly slope: number;
  } | null;
  readonly box: Readonly<Record<Axis, readonly [from: number, to: number]>> | null;
}

/** What was asked for, or why it is not said: there are too few of them (`few`). */
export type Kind = "follow" | "center" | "corners" | "none" | "few";

export interface Reading {
  readonly columns: Readonly<Record<Axis | "label" | "group", WidgetColumn | undefined>>;
  readonly kind: Kind;
  readonly points: readonly Point[];
  readonly groups: readonly PointGroup[];
  readonly usual: readonly Usual[];
  readonly ties: Together | null;
  /** The middle one of each measure. */
  readonly typical: Readonly<Record<Axis, number>>;
  /** Where each axis is split, or `null` if it is not. */
  readonly cut: Readonly<Record<Axis, number | null>>;
  /** How many points fall in each quadrant; `null` without both lines. */
  readonly counts: Readonly<Record<Quadrant, number>> | null;
  /** Rows without either of their two measures. */
  readonly skipped: number;
  /** Points that an axis by times has no place for. */
  readonly unplaced: number;
  /** Points that went past the cap and are not drawn. */
  readonly hidden: number;
}

/** How each thing is called, already written. */
export interface Names {
  readonly label: (value: unknown) => string;
  readonly group: (value: unknown) => string;
  readonly numbered: (number: number) => string;
  readonly others: string;
}

/** How an axis places a value, and what value is at a place. */
export const placing: Readonly<
  Record<
    AxisScale,
    { readonly to: (value: number) => number; readonly from: (at: number) => number }
  >
> = {
  even: { to: (value) => value, from: (at) => at },
  times: { to: Math.log10, from: (at) => 10 ** at },
};

const TIMES: Readonly<Record<Band, number>> = { narrow: 1, medium: 1.5, wide: 2.5 };
/** A curve is drawn only if the band is that much narrower with it: a line says it with less. */
const WORTH_BENDING = 0.88;
/** With fewer, a curve follows each one of them. */
const ENOUGH_TO_BEND = 30;
/** How many different places across there have to be to say what each one makes expect. */
const ENOUGH_ACROSS = 3;

/** The quadrant of a point: on a line it counts above or to the right. */
export function quadrantOf(x: number, y: number, xCut: number, yCut: number): Quadrant {
  if (y >= yCut) return x >= xCut ? "topRight" : "topLeft";
  return x >= xCut ? "bottomRight" : "bottomLeft";
}

/** Where an axis is split. Without points, the average and the median do not exist. */
export function cutAt(values: readonly number[], line: Line, value: number | null): number | null {
  if (line === "none") return null;
  if (line === "value") return value;
  if (values.length === 0) return null;
  return line === "median" ? medianOf(values) : averageOf(values);
}

type Draft = { -readonly [Key in keyof Point]: Point[Key] };

const spreadOf = (values: readonly number[]): number => {
  const [low, high] = fences(values, 0);
  return high - low;
};

/** Says of each point how far it is from what was expected, and gives back what was. */
function follow(
  points: readonly Draft[],
  { shape, band, yScale }: Pick<ScatterOptions, "shape" | "band" | "yScale">,
): NonNullable<Usual["follow"]> {
  const grain = grainOf(points.map(({ v }) => v));
  const awayFrom = (at: Expected) =>
    points.map(({ u, v }) => {
      const away = v - at(u);
      return Math.abs(away) <= grain ? 0 : away;
    });
  const line = straight(points);
  let at = line.at;
  let bends = false;
  if (shape === "curve" || (shape === "auto" && points.length >= ENOUGH_TO_BEND)) {
    const curve = curved(points);
    if (
      shape === "curve" ||
      spreadOf(awayFrom(curve)) < spreadOf(awayFrom(line.at)) * WORTH_BENDING
    ) {
      at = curve;
      bends = true;
    }
  }
  const away = awayFrom(at);
  const [low, high] = fences(away, TIMES[band]);
  points.forEach((point, index) => {
    const from = away[index] ?? 0;
    point.expected = placing[yScale].from(at(point.u));
    point.gap = from === 0 ? 0 : point.y - point.expected;
    point.off = from > high ? 1 : from < low ? -1 : 0;
    point.far = Math.abs(from) / (high - low || 1);
  });
  const across = points.map(({ u }) => u);
  const [from, to] = [Math.min(...across), Math.max(...across)];
  return { at, low, high, bends, slope: bends ? (at(to) - at(from)) / (to - from) : line.slope };
}

/** The same with the place where most of them are: each measure on its own. */
function center(points: readonly Draft[], band: Band): NonNullable<Usual["box"]> {
  const x = fences(
    points.map(({ u }) => u),
    TIMES[band],
  );
  const y = fences(
    points.map(({ v }) => v),
    TIMES[band],
  );
  const beyond = (value: number, [from, to]: readonly [number, number]) =>
    (value > to ? value - to : value < from ? value - from : 0) / (to - from || 1);
  for (const point of points) {
    const [across, up] = [beyond(point.u, x), beyond(point.v, y)];
    point.out = { x: Math.sign(across) as Side, y: Math.sign(up) as Side };
    point.by = Math.abs(up) >= Math.abs(across) ? "y" : "x";
    const most = point.by === "y" ? up : across;
    point.off = Math.sign(most) as Side;
    point.far = Math.abs(most);
  }
  return { x, y };
}

const ends = (points: readonly Place[]) => {
  const across = points.map(({ u }) => u);
  return { from: Math.min(...across), to: Math.max(...across) };
};

export function readScatter(main: WidgetResult, chosen: ScatterOptions, names: Names): Reading {
  const columns = {
    x: slotColumn(main, "x"),
    y: slotColumn(main, "y"),
    label: slotColumn(main, "label"),
    group: slotColumn(main, "group"),
  };
  const [across, up] = [placing[chosen.xScale], placing[chosen.yScale]];
  const points: Draft[] = [];
  const byGroup = new Map<string, { readonly value: unknown; readonly points: Draft[] }>();
  let [skipped, unplaced, hidden] = [0, 0, 0];
  for (const [row, cells] of main.rows.entries()) {
    const raw = { x: cell(cells, columns.x), y: cell(cells, columns.y) };
    const [x, y] = [toNumber(raw.x), toNumber(raw.y)];
    if (x === null || y === null) {
      skipped += 1;
      continue;
    }
    if ((chosen.xScale === "times" && x <= 0) || (chosen.yScale === "times" && y <= 0)) {
      unplaced += 1;
      continue;
    }
    if (points.length >= chosen.maxPoints) {
      hidden += 1;
      continue;
    }
    const label = cell(cells, columns.label);
    const point: Draft = {
      at: points.length,
      row,
      name:
        row === main.restRow
          ? names.others
          : columns.label.index < 0 || label === null || label === undefined
            ? names.numbered(points.length + 1)
            : names.label(label),
      group: -1,
      x,
      y,
      u: across.to(x),
      v: up.to(y),
      raw,
      rank: { x: 0, y: 0 },
      off: 0,
      far: 0,
      expected: null,
      gap: null,
      out: { x: 0, y: 0 },
      by: "y",
      corner: null,
    };
    points.push(point);
    if (columns.group.index < 0) continue;
    const value = cell(cells, columns.group);
    const key = partKey(value);
    const group = byGroup.get(key) ?? { value, points: [] };
    byGroup.set(key, group);
    group.points.push(point);
  }

  // As they come, which is the order their model says for them if it says one (ADR 0462).
  const inOrder = [...valuesAsTheyGo(main, columns.group, columns.label).keys()];
  const capped = capParts(
    inOrder.flatMap((key) => byGroup.get(key) ?? []),
    chosen.maxGroups,
  );
  const groups: PointGroup[] = capped.kept.map((group) => ({
    name: names.group(group.value),
    rest: false,
    points: group.points,
  }));
  if (capped.over.length > 0) {
    groups.push({
      name: names.others,
      rest: true,
      points: capped.over.flatMap((group) => group.points),
    });
  }
  groups.forEach((group, at) => {
    for (const point of group.points as readonly Draft[]) point.group = at;
  });

  const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
  const [xRanks, yRanks] = [ranksOf(xs), ranksOf(ys)];
  points.forEach((point, at) => {
    point.rank = { x: xRanks[at] ?? 0, y: yRanks[at] ?? 0 };
  });

  const isEnough = (list: readonly Place[]) =>
    list.length >= chosen.least &&
    (chosen.normal === "center" || new Set(list.map(({ u }) => u)).size >= ENOUGH_ACROSS);
  const usual: Usual[] = [];
  let kind: Kind = chosen.normal;
  if (kind === "follow" || kind === "center") {
    const sets: readonly (readonly [number | null, readonly Draft[]])[] =
      chosen.whose === "group" && groups.length > 0
        ? groups.map((group, at) => [at, group.points as readonly Draft[]])
        : [[null, points]];
    for (const [group, list] of sets) {
      if (!isEnough(list)) continue;
      usual.push({
        group,
        ...ends(list),
        follow: kind === "follow" ? follow(list, chosen) : null,
        box: kind === "center" ? center(list, chosen.band) : null,
      });
    }
    if (usual.length === 0) kind = "few";
  }

  const cut =
    kind === "corners"
      ? { x: cutAt(xs, chosen.xLine, chosen.xValue), y: cutAt(ys, chosen.yLine, chosen.yValue) }
      : { x: null, y: null };
  let counts: Record<Quadrant, number> | null = null;
  if (cut.x !== null && cut.y !== null) {
    counts = { topRight: 0, topLeft: 0, bottomLeft: 0, bottomRight: 0 };
    for (const point of points) {
      point.corner = quadrantOf(point.x, point.y, cut.x, cut.y);
      counts[point.corner] += 1;
    }
  }

  return {
    columns: {
      x: columns.x.column,
      y: columns.y.column,
      label: columns.label.column,
      group: columns.group.column,
    },
    kind,
    points,
    groups,
    usual,
    ties: together(points),
    typical: { x: medianOf(xs), y: medianOf(ys) },
    cut,
    counts,
    skipped,
    unplaced,
    hidden,
  };
}

/** Whether a point is one of those the page is about: it goes out, or it is in the corner that matters. */
export const isLoud = (reading: Pick<Reading, "kind">, star: Star, point: Point): boolean =>
  reading.kind === "corners" ? point.corner !== null && point.corner === star : point.off !== 0;

/** Those, from the one that is farthest. In a corner, from the highest. */
export function loudOf(reading: Reading, star: Star): readonly Point[] {
  const loud = reading.points.filter((point) => isLoud(reading, star, point));
  return reading.kind === "corners"
    ? loud.sort((a, b) => b.v - a.v)
    : loud.sort((a, b) => b.far - a.far);
}
