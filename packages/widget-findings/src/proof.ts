/**
 * What has to be seen for something that happened to be believed (ADR 0411): since when nothing like
 * it did, and the last time it did.
 */
import type { News, Series } from "./news";

export interface Proof {
  /** The first one of the window: the one after the last time something like it happened. */
  readonly from: number;
  /** Where the window is drawn from: with the one before it, when a step starts there. */
  readonly start: number;
  /** The height of today goes back to there. */
  readonly level: number | null;
  /** The one that got as far, to be told with its figure. */
  readonly other: { readonly at: number; readonly is: "value" | "change" } | null;
  /** The steps that are drawn heavier, from the last one. */
  readonly steps: readonly number[];
  /** Each time says whether it met its goal. */
  readonly goal: boolean;
  readonly gone: boolean;
}

const GOAL = new Set(["missed", "reached", "missing", "reaching", "never", "always"]);
/** More steps than these are not read one by one: only the last one says how much. */
const MOST_STEPS = 7;

export const isOfGoal = ({ kind }: Pick<News, "kind">): boolean => GOAL.has(kind);

export function proofOf({ values, changes }: Series, { kind, size }: News): Proof {
  const last = values.length - 1;
  const plain: Proof = {
    from: last,
    start: last,
    level: null,
    other: null,
    steps: [],
    goal: false,
    gone: false,
  };
  const since = (from: number, more: Partial<Proof> = {}, withBefore = false): Proof => {
    const first = Math.max(0, from);
    return { ...plain, from: first, start: Math.max(0, first - (withBefore ? 1 : 0)), ...more };
  };
  /** The last one before today that got as far or, if none did, the one that got the farthest. */
  const farthest = (of: readonly (number | null)[], way: 1 | -1) => {
    const now = of[last] ?? 0;
    let best = -1;
    for (let at = last - 1; at >= 0; at -= 1) {
      const value = of[at] ?? null;
      if (value === null) continue;
      if (way * (value - now) >= 0) return { at, got: true };
      if (best < 0 || way * (value - (of[best] ?? 0)) > 0) best = at;
    }
    return { at: best, got: false };
  };
  const firstOf = (of: readonly (number | null)[]) => of.findIndex((value) => value !== null);

  if (kind === "highest" || kind === "lowest") {
    const { at, got } = farthest(values, kind === "highest" ? 1 : -1);
    return since(
      got ? at + 1 : firstOf(values),
      { level: values[last] ?? null, other: at < 0 ? null : { at, is: "value" } },
      got,
    );
  }
  if (kind === "rise" || kind === "fall") {
    const { at, got } = farthest(changes, kind === "rise" ? 1 : -1);
    return since(
      got ? at + 1 : firstOf(changes),
      { steps: [last], other: at < 0 ? null : { at, is: "change" } },
      true,
    );
  }
  if (kind === "up" || kind === "down") {
    const steps =
      size <= MOST_STEPS ? Array.from({ length: size }, (_, back) => last - back) : [last];
    return since(last - size + 1, { steps }, true);
  }
  if (kind === "broke" || kind === "back") return since(last - size, { steps: [last] }, true);
  if (kind === "still") return since(last - size + 1);
  if (kind === "gone") return { ...plain, gone: true };
  if (kind === "first") return since(last - size);
  if (GOAL.has(kind)) {
    const isTurn = kind === "missed" || kind === "reached";
    return since(isTurn ? last - size : last - size + 1, { goal: true });
  }
  return plain;
}
