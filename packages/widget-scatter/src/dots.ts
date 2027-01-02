/**
 * The points as they are drawn (ADR 0413). Those that fall at the same place are one, and how large
 * it is says how many: one over another they would be read as a single one.
 */
import type { Frame, Mark } from "./frame";
import type { Size } from "./options";
import type { Point } from "./read";

export interface Dot {
  readonly mark: Mark;
  readonly count: number;
  readonly radius: number;
  readonly loud: boolean;
  /** It is one of those asked about; the others are only behind. */
  readonly lit: boolean;
}
export interface Dots {
  readonly dots: readonly Dot[];
  /** How large a single one is, and one that goes out. */
  readonly radius: number;
  readonly loudRadius: number;
  /** Many are at the same places, as with answers from one to five. */
  readonly heaped: boolean;
  /** How much of what is behind is seen through one. */
  readonly opacity: number;
}

const SIZE: Readonly<Record<Size, number>> = { small: 0.8, medium: 1, large: 1.35 };
const LOUDER = 1.25;
/** Two that are this near, in pixels, are at the same place. */
const SAME = 2;
/** From how many at one place, and which part of them, they are in heaps. */
const HEAP = 4;
const HEAPED = 0.4;
const WIDEST_HEAP = 26;

export function dotsOf(
  { marks }: Pick<Frame, "marks">,
  {
    size,
    isLoud,
    isLit,
    hueOf,
  }: {
    size: Size;
    isLoud: (point: Point) => boolean;
    isLit: (point: Point) => boolean;
    /** What tells two of them apart besides their place: their color. */
    hueOf: (point: Point) => string;
  },
): Dots {
  const total = marks.length;
  const places = new Map<string, { mark: Mark; count: number; loud: boolean; lit: boolean }>();
  for (const mark of marks) {
    const [loud, lit] = [isLoud(mark.point), isLit(mark.point)];
    const at = `${Math.round(mark.x / SAME)},${Math.round(mark.y / SAME)}`;
    const key = `${at},${loud},${lit},${mark.edge},${hueOf(mark.point)}`;
    const found = places.get(key);
    if (found) found.count += 1;
    else places.set(key, { mark, count: 1, loud, lit });
  }
  const all = [...places.values()];
  const most = all.reduce((max, { count }) => Math.max(max, count), 1);
  const heaped = most >= HEAP && total - all.length > total * HEAPED;
  const scale = SIZE[size];
  const radius = (total <= 30 ? 4.5 : total <= 250 ? 3.25 : 2.75) * scale;
  let room = 0;
  if (heaped) {
    const across = [...new Set(all.map(({ mark }) => Math.round(mark.x)))].sort((a, b) => a - b);
    const apart = across.slice(1).flatMap((x, at) => {
      const between = x - (across[at] ?? x);
      return between > SAME ? [between] : [];
    });
    room = Math.max(5, Math.min(WIDEST_HEAP, ...apart) / 2 + 1);
  }
  const radiusOf = (count: number, loud: boolean) =>
    heaped
      ? Math.max(loud ? 3 : 1.6, room * scale * Math.sqrt(count / most))
      : radius + (loud ? LOUDER : 0) + Math.sqrt(count - 1) * 0.7;
  return {
    dots: all.map((one) => ({ ...one, radius: radiusOf(one.count, one.loud) })),
    radius,
    loudRadius: radius + LOUDER,
    heaped,
    opacity: total <= 30 ? 0.62 : heaped ? 0.5 : total <= 250 ? 0.46 : 0.36,
  };
}

/** The nearest one to a place, if there is any near enough. One that goes out is caught sooner. */
export function nearest(
  { marks, width, height }: Pick<Frame, "marks" | "width" | "height">,
  x: number,
  y: number,
  isLoud: (point: Point) => boolean,
  isLit: (point: Point) => boolean,
): Mark | null {
  let best: Mark | null = null;
  // With few of them, from farther: there is no other that could be meant.
  let most = Math.max(30, 1.2 * Math.sqrt((width * height) / Math.max(1, marks.length)));
  for (const mark of marks) {
    const away =
      Math.hypot(mark.x - x, mark.y - y) -
      (isLoud(mark.point) ? 3 : 0) +
      (isLit(mark.point) ? 0 : 12);
    if (away < most) {
      most = away;
      best = mark;
    }
  }
  return best;
}

/** Those drawn at the same place as this one, without it. */
export const sameAs = ({ marks }: Pick<Frame, "marks">, one: Mark): readonly Mark[] =>
  marks.filter((mark) => mark !== one && Math.hypot(mark.x - one.x, mark.y - one.y) < SAME + 1);
