/**
 * A single bar, in pixels (ADR 0441). Each part takes the larger of what it is worth now and what it
 * was worth: what it had is soft, what came is strong and what went away is an empty, dashed stretch,
 * as in a donut. So the bar says what moved the whole and not only how it is split.
 */
import { coordinate, stretch } from "@mixto/widgets-kit/outline";
import { halfOf, type Part, type Reading } from "@mixto/widgets-kit/parts/reading";

/** In pixels: between two parts, their corners, the least that is seen and the air of an outline. */
const AIR = 3;
const ROUND = 3;
const SEEN = 1.5;
const AROUND = 1.5;

export interface Stretch {
  readonly part: Part;
  readonly from: number;
  readonly to: number;
  /** Where each thing starts and ends: what it is now, and the strong end of it. */
  readonly end: number;
  readonly edge: number;
  readonly had: string;
  readonly added: string;
  readonly lost: string;
  readonly outline: string;
  readonly touch: string;
  /** It is one of those that make half of the whole. */
  readonly strong: boolean;
}

export interface StripLook {
  readonly width: number;
  readonly height: number;
  /** It says what moved it, and not only how it is split. */
  readonly moves: boolean;
  readonly halves: boolean;
}

/** How wide each one is: what is almost nothing is still seen, and the others make room for it. */
export function widthsOf(sizes: readonly number[], width: number, least = SEEN): readonly number[] {
  const all = sizes.reduce((sum, size) => sum + size, 0);
  if (all <= 0) return sizes.map(() => 0);
  const isThin = (size: number) => (size / all) * width < least;
  const thin = sizes.filter((size) => size > 0 && isThin(size));
  const left = width - thin.length * least;
  const rest = all - thin.reduce((sum, size) => sum + size, 0);
  return sizes.map((size) =>
    size <= 0 ? 0 : isThin(size) ? least : (size / Math.max(rest, Number.EPSILON)) * left,
  );
}

export function stripOf(
  reading: Reading,
  shown: readonly Part[],
  { width, height, moves, halves }: StripLook,
): readonly Stretch[] {
  const nowOf = ({ now }: Part) => Math.max(0, now.value ?? 0);
  const beforeOf = ({ before }: Part) => (moves ? Math.max(0, before.value ?? 0) : 0);
  const drawn = shown.filter((part) => Math.max(nowOf(part), beforeOf(part)) > 0);
  const sizes = drawn.map((part) => Math.max(nowOf(part), beforeOf(part)));
  const wide = widthsOf(sizes, width - AIR * (drawn.length - 1));
  const half = halves ? new Set(halfOf(reading).map(({ key }) => key)) : null;
  let at = 0;
  return drawn.map((part, index) => {
    const from = at;
    const to = from + (wide[index] ?? 0);
    at = to + AIR;
    const size = sizes[index] ?? 0;
    const place = (value: number) => from + (size > 0 ? value / size : 0) * (to - from);
    const [now, before] = [nowOf(part), moves ? beforeOf(part) : nowOf(part)];
    const end = place(now);
    const edge = place(Math.min(now, before));
    const ends = (a: number, b: number) => ({
      left: a <= from + 0.01 ? ROUND : 0,
      right: b >= to - 0.01 ? ROUND : 0,
    });
    const part100 = (a: number, b: number) =>
      b - a < 0.5 ? "" : stretch(a, b, 0, height, ends(a, b));
    // The dashes go inside of it: on its edge half of each one would be cut.
    const empty =
      to - end < 2
        ? ""
        : stretch(end + 1, to - 0.5, 0.5, height - 0.5, { left: end <= from ? 2 : 0, right: 2.5 });
    return {
      part,
      from,
      to,
      end,
      edge,
      had: part100(from, edge),
      added: part100(edge, end),
      lost: before > now ? empty : "",
      outline: stretch(from - AROUND, to + AROUND, -AROUND, height + AROUND, {
        left: ROUND + 1,
        right: ROUND + 1,
      }),
      touch: `M${coordinate(from - AIR / 2)} 0H${coordinate(to + AIR / 2)}V${coordinate(height)}H${coordinate(from - AIR / 2)}Z`,
      strong: half?.has(part.key) ?? false,
    };
  });
}
