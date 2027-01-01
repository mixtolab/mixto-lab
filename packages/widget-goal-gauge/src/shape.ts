/** The outlines of the drawings of a goal, in pixels. They say nothing of colors. */
import { lineOf, type Place, placed as place } from "@mixto/widgets-kit/outline";

export { areaOf, lineOf, type Place, stretch } from "@mixto/widgets-kit/outline";

/** Two lines at the same place: how high each one goes. */
interface Pair {
  readonly x: number;
  readonly a: number;
  readonly b: number;
}

/** Two lines with the same places, and those where one crosses the other. */
export function crossed(pairs: readonly Pair[]): readonly Pair[] {
  return pairs.flatMap((pair, index) => {
    const before = pairs[index - 1];
    if (!before) return [pair];
    const [was, is] = [before.a - before.b, pair.a - pair.b];
    if (was * is >= 0) return [pair];
    const part = was / (was - is);
    const y = before.a + (pair.a - before.a) * part;
    return [{ x: before.x + (pair.x - before.x) * part, a: y, b: y }, pair];
  });
}

/** What is between two lines, in pieces: over or under all along each one. */
export function between(
  pairs: readonly Pair[],
): readonly { readonly over: boolean; readonly places: readonly Place[] }[] {
  const pieces: { over: boolean; pairs: Pair[] }[] = [];
  for (const [index, pair] of pairs.entries()) {
    const before = pairs[index - 1];
    if (!before) continue;
    const gap = pair.a - pair.b || before.a - before.b;
    if (gap === 0) continue;
    const over = gap > 0;
    const last = pieces.at(-1);
    if (last && last.over === over && last.pairs.at(-1) === before) last.pairs.push(pair);
    else pieces.push({ over, pairs: [before, pair] });
  }
  return pieces.map(({ over, pairs: own }) => ({
    over,
    places: [
      ...own.map(({ x, a }) => ({ x, y: a })),
      ...own.toReversed().map(({ x, b }) => ({ x, y: b })),
    ],
  }));
}

/** The thick arc: half a circle, of `ARC_WIDTH` by `ARC_HEIGHT` with the air of its goal mark. */
export const ARC_WIDTH = 232;
export const ARC_HEIGHT = 124;
const CENTER = { x: ARC_WIDTH / 2, y: 118 };
const [INNER, OUTER] = [88, 110];

/** A place of the arc: how far along it, from 0 to 1, and how far from its center. */
export function onArc(share: number, radius: number): Place {
  const angle = Math.PI * (1 - Math.min(Math.max(share, 0), 1));
  return { x: CENTER.x + radius * Math.cos(angle), y: CENTER.y - radius * Math.sin(angle) };
}

export function sector(from: number, to: number): string {
  if (to <= from) return "";
  const arc = (radius: number, sweep: 0 | 1, end: number) =>
    `A${radius} ${radius} 0 0 ${sweep} ${place(onArc(end, radius))}`;
  return `M${place(onArc(from, OUTER))}${arc(OUTER, 1, to)}L${place(onArc(to, INNER))}${arc(INNER, 0, from)}Z`;
}

/** The mark that crosses the arc where the goal is, or where an even pace would be. */
export const markOnArc = (share: number): string =>
  lineOf([onArc(share, INNER - 5), onArc(share, OUTER + 5)]);
