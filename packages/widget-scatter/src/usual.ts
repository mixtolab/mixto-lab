/**
 * What is usual among many points with two measures each (ADR 0413), without anything of the screen:
 * the middle one, from where to where most of them are, whether the two measures go together and what
 * one makes expect of the other. Everything here stays where it is when a few of them are very far,
 * because those few are the ones it has to tell apart.
 */

/** A point in the scale of its axes: with one by times, its logarithm. */
export interface Place {
  readonly u: number;
  readonly v: number;
}
/** What is expected of the vertical axis at a place of the horizontal one. */
export type Expected = (u: number) => number;

const ascending = (values: readonly number[]) => [...values].sort((a, b) => a - b);

/** The value with a part (0 to 1) of the others under it. `NaN` without any. */
function quantile(sorted: readonly number[], part: number): number {
  const place = (sorted.length - 1) * part;
  const at = Math.floor(place);
  const from = sorted[at] ?? Number.NaN;
  const to = sorted[Math.min(at + 1, sorted.length - 1)] ?? from;
  return from + (to - from) * (place - at);
}

export const medianOf = (values: readonly number[]): number => quantile(ascending(values), 0.5);
export const averageOf = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/** How wide the half in the middle is for how far they are on average, with the usual bell. */
const HALF_BY_AVERAGE = 1.69;

/**
 * From where to where most are: the half in the middle, and so many times its width at each side.
 * When more than half say the same that width is nothing, and whatever else would be out: then it is
 * that of how far they are on average.
 */
export function fences(
  values: readonly number[],
  times: number,
): readonly [from: number, to: number] {
  const sorted = ascending(values);
  const [low, high] = [quantile(sorted, 0.25), quantile(sorted, 0.75)];
  const middle = quantile(sorted, 0.5);
  const width =
    high - low || HALF_BY_AVERAGE * averageOf(values.map((value) => Math.abs(value - middle)));
  return [low - times * width, high + times * width];
}

/** What a calculation may leave of these values without it meaning anything. */
export const grainOf = (values: readonly number[]): number =>
  values.reduce((most, value) => Math.max(most, Math.abs(value)), 0) * 1e-9;

/** The golden ratio: going by it, the places are spread out and never fall in step with anything. */
const GOLDEN = (Math.sqrt(5) - 1) / 2;
/**
 * Some of them, always the same ones: comparing all of them with all of them takes too long with
 * many. Not one of every so many: of rows that repeat (a day of the week, a group after another) it
 * would take the same one of each turn.
 */
const some = <T>(values: readonly T[], most: number): readonly T[] => {
  if (values.length <= most) return values;
  const taken = new Set(
    Array.from({ length: most }, (_, at) => Math.floor(((at * GOLDEN) % 1) * values.length)),
  );
  return values.filter((_, at) => taken.has(at));
};
const COMPARED = 700;
const SLOPES = 400;

export interface Together {
  /** The higher one of them is, the higher the other. */
  readonly up: boolean;
  /** In what part of the pairs: a half is as if nothing tied them. */
  readonly share: number;
}

/** Of each two points, in how many both measures go the same way. `null`: nothing to compare. */
export function together(points: readonly Place[]): Together | null {
  const compared = some(points, COMPARED);
  let same = 0;
  let other = 0;
  compared.forEach((a, at) => {
    for (const b of compared.slice(at + 1)) {
      const way = (a.u - b.u) * (a.v - b.v);
      if (way > 0) same += 1;
      else if (way < 0) other += 1;
    }
  });
  const count = same + other;
  return count === 0 ? null : { up: same >= other, share: Math.max(same, other) / count };
}

export interface Straight {
  readonly slope: number;
  readonly at: Expected;
}

/** The line a few far ones do not move: the middle slope of those between each two (Theil–Sen). */
export function straight(points: readonly Place[]): Straight {
  const taken = some(points, SLOPES);
  const slopes: number[] = [];
  taken.forEach((a, at) => {
    for (const b of taken.slice(at + 1)) if (b.u !== a.u) slopes.push((b.v - a.v) / (b.u - a.u));
  });
  const slope = slopes.length === 0 ? 0 : medianOf(slopes);
  const start = medianOf(points.map(({ u, v }) => v - slope * u));
  return { slope, at: (u) => slope * u + start };
}

const SPAN = 0.6;
const STEPS = 32;
const TURNS = 3;
/** With more, the curve is the same and it takes longer. */
const CURVED = 1500;

/**
 * The curve they follow: at each place, the line of those that are near it, which counts less those
 * that end up far from it (robust LOESS).
 */
export function curved(points: readonly Place[]): Expected {
  const near = [...some(points, CURVED)].sort((a, b) => a.u - b.u);
  const count = near.length;
  const take = Math.min(count, Math.max(6, Math.ceil(count * SPAN)));
  const from = near[0]?.u ?? 0;
  const span = (near[count - 1]?.u ?? from) - from || 1;
  const grain = grainOf(near.map(({ v }) => v));
  const places = Array.from({ length: STEPS + 1 }, (_, at) => from + (span * at) / STEPS);
  let trust = near.map(() => 1);
  let known: readonly number[] = [];
  const lookAt = (u: number): number => {
    const far = near.map((point) => Math.abs(point.u - u));
    const reach = (ascending(far)[take - 1] ?? 0) * 1.0001 || 1;
    let [w, su, sv, uu, uv] = [0, 0, 0, 0, 0];
    near.forEach((point, at) => {
      const part = (far[at] ?? 0) / reach;
      if (part >= 1) return;
      const weight = (1 - part ** 3) ** 3 * (trust[at] ?? 0);
      // From the place it is looked at: with large figures (a year, an amount) it loses nothing.
      const away = point.u - u;
      w += weight;
      su += weight * away;
      sv += weight * point.v;
      uu += weight * away * away;
      uv += weight * away * point.v;
    });
    const spread = w * uu - su * su;
    return Math.abs(spread) < 1e-12 * (w * uu || 1) ? sv / (w || 1) : (uu * sv - su * uv) / spread;
  };
  const read: Expected = (u) => {
    const place = ((u - from) / span) * STEPS;
    const at = Math.max(0, Math.min(STEPS - 1, Math.floor(place)));
    const start = known[at] ?? 0;
    return start + ((known[at + 1] ?? start) - start) * (place - at);
  };
  for (let turn = 0; turn < TURNS; turn += 1) {
    known = places.map(lookAt);
    const away = near.map(({ u, v }) => Math.abs(v - read(u)));
    const limit = 6 * medianOf(away) || grain || 1;
    trust = away.map((one) => (one >= limit ? 0 : (1 - (one / limit) ** 2) ** 2));
  }
  return read;
}

/** The place of each value among all of them, from the highest: two that are the same share it. */
export function ranksOf(values: readonly number[]): readonly number[] {
  const places = new Map<number, number>();
  [...values]
    .sort((a, b) => b - a)
    .forEach((value, at) => {
      if (!places.has(value)) places.set(value, at + 1);
    });
  return values.map((value) => places.get(value) ?? 0);
}
