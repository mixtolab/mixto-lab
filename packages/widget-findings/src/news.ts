/**
 * What happened the last time that does not always happen (ADR 0411). It is counted, never guessed:
 * each thing says how likely it was to come out by chance and how often it happens to that same one,
 * and what happens all the time is not news. It knows nothing of what the data is about.
 */
import type { GoalIs, NewsKind } from "./options";

/** The highest of five is nothing: one in five always is. */
const LEAST = 6;
/** How many in a row are «several». */
const RUN = 3;
/** With fewer times than this, nobody knows yet what is usual. */
export const ENOUGH = 4;

export interface News {
  readonly kind: NewsKind;
  /** How many: those it was higher than, those in a row, or those its goal was set in. */
  readonly size: number;
  /** How likely it was: what is said first is what was least likely. */
  readonly rare: number;
  /** Which part of the times it happens to this one. */
  readonly often: number;
  /** It is of all of those that are looked at, and not since the last time it happened. */
  readonly all: boolean;
  /** Who had the first place before. */
  readonly from?: Series | undefined;
}

export interface Series {
  /** The value of who it is about, as it came; all of them together have none. */
  readonly who: unknown;
  /** Its place among the others, and -1 all of them together. */
  readonly at: number;
  /** A row of the result that is of this one, to choose it. */
  readonly row: number;
  /** What it was each time and what it had to be; `null`, it did not come. */
  readonly values: readonly (number | null)[];
  readonly goals: readonly (number | null)[];
  /** The same as they came, to be written with all their digits. */
  readonly raw: readonly unknown[];
  readonly rawGoals: readonly unknown[];
  /** How much it changed each time, from the time `base` says. */
  readonly changes: readonly (number | null)[];
  readonly base: readonly (number | null)[];
  readonly met: readonly (boolean | null)[];
  /** Everything that happened to it, from the least likely. */
  readonly news: readonly News[];
  /** Its place among all of them the last time. */
  readonly rank: number | null;
}

export interface Given {
  readonly who: unknown;
  readonly at: number;
  readonly row: number;
  readonly values: readonly (number | null)[];
  readonly goals: readonly (number | null)[];
  readonly raw: readonly unknown[];
  readonly rawGoals: readonly unknown[];
}

export interface Rules {
  readonly base: readonly (number | null)[];
  readonly goalIs: GoalIs;
}

/**
 * How many there are to go back, at each one, to find another as high (`way` 1) or as low (-1): zero
 * if the one before already was.
 */
export function reachOf(values: readonly (number | null)[], way: 1 | -1): readonly number[] {
  const stack: number[] = [];
  return values.map((value, at) => {
    if (value === null) return 0;
    for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
      if (way * ((values[top] ?? 0) - value) >= 0) break;
      stack.pop();
    }
    const last = stack.at(-1) ?? -1;
    stack.push(at);
    return values.slice(last + 1, at).filter((one) => one !== null).length;
  });
}

/** How many in a row went the same way, up (over zero) or down (under it). */
function runsOf(changes: readonly (number | null)[]): readonly number[] {
  let run = 0;
  return changes.map((change) => {
    const way = Math.sign(change ?? 0);
    run = way === 0 ? 0 : way === Math.sign(run) ? run + way : way;
    return run;
  });
}

const FACTORIALS = [1, 1, 2, 6, 24, 120, 720, 5040] as const;
const known = (values: readonly unknown[]) => values.filter((value) => value !== null).length;

export function seriesOf(given: Given, { base, goalIs }: Rules): Series {
  const { values, goals } = given;
  const last = values.length - 1;
  const against = base.map((at) => (at === null || values[at] == null ? null : at));
  const changes = values.map((value, at) => {
    const before = against[at] ?? null;
    return value === null || before === null ? null : value - (values[before] ?? 0);
  });
  const met = values.map((value, at) => {
    const goal = goals[at] ?? null;
    return value === null || goal === null
      ? null
      : goalIs === "stay"
        ? value <= goal
        : value >= goal;
  });
  const news: News[] = [];
  const done = (): Series => ({
    ...given,
    base: against,
    changes,
    met,
    news: news.sort((a, b) => a.rare - b.rare),
    rank: null,
  });
  if (last < 0) return done();
  const add = (kind: NewsKind, size: number, rare: number, often: number, all = false) =>
    news.push({ kind, size, rare, often, all });

  if (values[last] === null) {
    const had = known(values.slice(0, last));
    const part = had / Math.max(1, last);
    if (values[last - 1] != null && had >= RUN && part >= 0.75) add("gone", had, 0.001, 1 - part);
    return done();
  }
  /** Which part of the times, from the first one it could, something happened to this one. */
  const partOf = (from: number, happens: (at: number) => boolean) => {
    let [yes, all] = [0, 0];
    for (let at = Math.max(0, from); at <= last; at += 1) {
      if (values[at] === null) continue;
      all += 1;
      if (happens(at)) yes += 1;
    }
    return all > 0 ? yes / all : 1;
  };
  const seen = known(values);
  if (seen === 1 && last >= RUN) add("new", last, 1 / (last + 1), 0);

  // The farthest in a long time: how often it gets half as far already says if it is usual in it.
  const farthest = (
    kind: NewsKind,
    of: readonly (number | null)[],
    way: 1 | -1,
    weight: number,
    start: number,
  ) => {
    const reach = reachOf(of, way);
    const size = reach[last] ?? 0;
    if (size < LEAST) return;
    const all = known(of);
    const asked = Math.min(size, Math.max(LEAST, Math.floor(all / 2)));
    const often = partOf(start + asked, (at) => (reach[at] ?? 0) >= asked);
    add(kind, size, weight / (size + 1), often, size === all - 1);
  };
  farthest("highest", values, 1, 1, 0);
  farthest("lowest", values, -1, 1, 0);
  const first = changes.findIndex((change) => change !== null);
  const change = changes[last] ?? null;
  // A bit less rare than a level: with the same figures, where it got to is said before the step.
  if (change !== null && change > 0) farthest("rise", changes, 1, 1.2, first);
  if (change !== null && change < 0) farthest("fall", changes, -1, 1.2, first);

  const runs = runsOf(changes);
  const run = runs[last] ?? 0;
  const isNext = against.every((at, place) => at === null || at === place - 1);
  const length = Math.abs(run);
  if (length >= RUN) {
    // Each one over the one before is one order among all there are; over a year before, each is a coin.
    const rare = isNext ? 2 / (FACTORIALS[Math.min(7, length + 1)] ?? 5040) : 0.5 ** length;
    const often = partOf(first + RUN, (at) => (runs[at] ?? 0) * Math.sign(run) >= RUN);
    add(run > 0 ? "up" : "down", length, rare, often);
  }
  /** How many went the other way just before one turned. */
  const turnedAt = (at: number): number => {
    const other = at > 0 ? (runs[at - 1] ?? 0) : 0;
    return Math.abs(other) >= RUN && other * (runs[at] ?? 0) < 0 ? Math.abs(other) : 0;
  };
  const turned = turnedAt(last);
  if (turned > 0) {
    const often = partOf(
      first + RUN + 1,
      (at) => turnedAt(at) > 0 && Math.sign(runs[at] ?? 0) === Math.sign(run),
    );
    add(run < 0 ? "broke" : "back", turned, 0.5 ** turned, often);
  }

  const still = values.map((value, at) => at > 0 && value !== null && value === values[at - 1]);
  const moved = still.lastIndexOf(false);
  if (last - moved >= RUN - 1)
    add(
      "still",
      last - moved + 1,
      0.02,
      partOf(1, (at) => still[at] === true),
    );

  goalNews(met, add);
  return done();
}

/** What is said of its goal: only if it was set enough times to know how it usually does. */
function goalNews(
  met: readonly (boolean | null)[],
  add: (kind: NewsKind, size: number, rare: number, often: number, all?: boolean) => void,
) {
  const now = met.at(-1) ?? null;
  const all = known(met);
  if (now === null || all < RUN) return;
  const yes = met.filter((one) => one === true).length;
  // «Always» and «never» cannot be measured: they go last, so that the page knows who they are.
  if (yes === all) return add("always", all, 0.4, 0, true);
  if (yes === 0) return add("never", all, 0.35, 0, true);
  const inRow = (upTo: number, as: boolean) => {
    let length = 0;
    while (length <= upTo && met[upTo - length] === as) length += 1;
    return length;
  };
  const length = inRow(met.length - 1, now);
  const part = (now ? yes : all - yes) / all;
  if (length >= RUN) return add(now ? "reaching" : "missing", length, 0.5 * part ** length, 0);
  // Two in a row are not many: they are told of whoever that seldom happens to.
  if (length === 2) return add(now ? "reaching" : "missing", length, 0.5 * part ** length, part);
  const others = inRow(met.length - 2, !now);
  if (others === 0) return;
  /** It did the same after as many as make a row: that is what is seldom, and not how it usually is. */
  const turned = (at: number) => met[at] === now && inRow(at - 1, !now) >= RUN;
  const often = others >= RUN ? met.filter((_, at) => turned(at)).length / all : part;
  add(now ? "reached" : "missed", others, 0.5 * part, often);
}

/** What may be told of what there is: not what happens to it often, nor what nobody asked for. */
export const toldOf = (
  { news }: Series,
  often: number,
  asked: ReadonlySet<NewsKind>,
): readonly News[] => news.filter((one) => one.often <= often && asked.has(one.kind));

/** With their place each time, and who got to the first one. */
export function ranked(series: readonly Series[]): readonly Series[] {
  const last = (series[0]?.values.length ?? 0) - 1;
  if (last < 0) return series;
  const placed = Array.from({ length: last + 1 }, (_, at) =>
    series
      .filter(({ values }) => values[at] !== null)
      .sort((a, b) => (b.values[at] ?? 0) - (a.values[at] ?? 0)),
  );
  // Between two, one is always the first; and two at the same height are both.
  const firsts = placed.map((list, at) => {
    const [one, other] = list;
    return list.length > 2 && one?.values[at] !== other?.values[at] ? (one ?? null) : null;
  });
  const turns =
    firsts.filter((one, at) => at > 0 && one !== firsts[at - 1]).length / Math.max(1, last);
  return series.map((one) => {
    const place = placed[last]?.indexOf(one) ?? -1;
    const before = firsts[last - 1] ?? null;
    const isNew = last > 0 && firsts[last] === one && before !== null && before !== one;
    const since = isNew ? firsts.slice(0, last).lastIndexOf(one) : -1;
    const passed: News | null =
      isNew && before
        ? {
            kind: "first",
            size: since < 0 ? last : last - since - 1,
            rare: turns,
            often: turns,
            all: since < 0,
            from: before,
          }
        : null;
    return {
      ...one,
      rank: place < 0 ? null : place + 1,
      news: passed ? [...one.news, passed].sort((a, b) => a.rare - b.rare) : one.news,
    };
  });
}
