/**
 * What is worth saying of several things that have a goal each (ADR 0311). It is counted, never
 * guessed: each line comes from how the thing did at each moment of the result, and the one that is
 * said is the first that holds, from the rarest to the most common.
 */
import type { WidgetResult } from "@mixto/widgets";
import { addsUp, type GoalStep, goalSteps, inTime, reaches, streak } from "@mixto/widgets-kit/goal";
import { slotIndex, type Writers } from "@mixto/widgets-kit/numbers";
import { partKey } from "@mixto/widgets-kit/parts";

/** With fewer moments than this, «the lowest» or «every one» says nothing. */
const ENOUGH = 3;
/** Reaching the goal is rare when it happened one time in this many, or fewer: it is told first. */
const RARE = 3;

export type FactKind =
  /** Every moment reached its goal. */
  | "always"
  /** None did. */
  | "never"
  /** The last one is the lowest, and did not reach it. */
  | "lowest"
  /** The last one is the highest, and reached it. */
  | "highest"
  /** The last ones, in a row, reached it. */
  | "reaching"
  /** The last ones, in a row, did not. */
  | "missing"
  /** The last one reached it, after one that did not: which time it is. */
  | "reached"
  /** The last one did not reach it, after some in a row that did. */
  | "missed";

export interface Fact {
  readonly kind: FactKind;
  /** The value of the `member` slot, as it comes. */
  readonly member: unknown;
  /** Others of which the same is said. Only with `always` and `never`. */
  readonly also: readonly unknown[];
  /** How much of its goal it made the last time. */
  readonly share: number;
  /** How many times: in a row, or in all. */
  readonly times: number;
  /** Of how many moments. */
  readonly of: number;
}

/** How much a fact is worth telling: what went wrong first, and the rare before the common. */
const WEIGHT: Readonly<Record<FactKind, number>> = {
  lowest: 0,
  never: 1,
  missed: 2,
  reached: 3,
  highest: 4,
  always: 5,
  missing: 6,
  reaching: 7,
};

/** The rows of each member, in the order in which each one appears. */
function byMember(
  result: WidgetResult,
  comparable: Writers["comparable"],
): ReadonlyMap<string, readonly GoalStep[]> {
  const memberAt = slotIndex(result, "member");
  const found = new Map<string, GoalStep[]>();
  for (const step of inTime(result, goalSteps(result, comparable))) {
    // With its type (ADR 0323): a missing name and an empty one are two members.
    const key = partKey(result.rows[step.row]?.[memberAt]);
    const list = found.get(key);
    if (list) list.push(step);
    else found.set(key, [step]);
  }
  return found;
}

function factOf(member: unknown, steps: readonly GoalStep[]): Fact | null {
  const last = steps.at(-1);
  if (last === undefined) return null;
  const of = steps.length;
  const total = steps.filter(reaches).length;
  const run = streak(steps);
  const said = (kind: FactKind, times: number): Fact => ({
    kind,
    member,
    also: [],
    share: last.share,
    times,
    of,
  });
  if (of >= ENOUGH) {
    if (total === of) return said("always", of);
    if (total === 0) {
      return steps.slice(0, -1).every((step) => step.share > last.share)
        ? said("lowest", of)
        : said("never", of);
    }
    const others = steps.slice(0, -1).map((step) => step.share);
    if (!run.reached && others.every((share) => share > last.share)) return said("lowest", of);
    const rare = run.length === 1 && total * RARE <= of;
    if (run.reached && !rare && others.every((share) => share < last.share))
      return said("highest", of);
  }
  if (run.length > 1) return said(run.reached ? "reaching" : "missing", run.length);
  if (run.reached) return said("reached", total);
  const before = streak(steps.slice(0, -1));
  return said("missed", before.length);
}

/**
 * The lines of a list, at most `limit`. The things that did it every time (or never) go together in
 * one line, told by the one that did best (or worst) the last time.
 */
export function factsOf(
  result: WidgetResult,
  limit: number,
  comparable: Writers["comparable"],
): readonly Fact[] {
  const memberAt = slotIndex(result, "member");
  const facts = [...byMember(result, comparable).values()].flatMap((steps) => {
    const row = steps[0]?.row;
    return row === undefined ? [] : (factOf(result.rows[row]?.[memberAt], steps) ?? []);
  });
  const alone = facts.filter((fact) => fact.kind !== "always" && fact.kind !== "never");
  const together = (["always", "never"] as const).flatMap((kind) => {
    const same = facts
      .filter((fact) => fact.kind === kind)
      .sort((a, b) => (kind === "always" ? b.share - a.share : a.share - b.share));
    const [first, ...rest] = same;
    return first ? [{ ...first, also: rest.map((fact) => fact.member) }] : [];
  });
  return [...alone, ...together]
    .sort((a, b) => WEIGHT[a.kind] - WEIGHT[b.kind] || a.share - b.share)
    .slice(0, limit);
}

export interface Summary {
  /** The one furthest under its goal, or `null` if all of them reach it. */
  readonly worst: { readonly member: unknown; readonly gap: number } | null;
  /** What the others make together against theirs, and how many they are. */
  readonly rest: { readonly gap: number; readonly count: number };
  readonly count: number;
}

/**
 * All of them at once, with everything the result brings of each. `not_additive`: saying it would
 * take adding up percentages, averages or distinct counts (ADR 0323), and no sum is made.
 */
export function summaryOf(
  result: WidgetResult,
  comparable: Writers["comparable"],
): Summary | "not_additive" | null {
  const memberAt = slotIndex(result, "member");
  const found = [...byMember(result, comparable).values()];
  const additive = ["value", "goal"].every((slot) =>
    addsUp(result.columns[slotIndex(result, slot)]),
  );
  // With one moment each and at most one besides the worst, every gap said is that of one row.
  if (!additive && (found.length > 2 || found.some((steps) => steps.length > 1))) {
    return "not_additive";
  }
  const members = found.map((steps) => ({
    member: result.rows[steps[0]?.row ?? -1]?.[memberAt],
    gap: steps.reduce((sum, step) => sum + step.value - step.goal, 0),
  }));
  if (members.length === 0) return null;
  const lowest = members.reduce((least, one) => (one.gap < least.gap ? one : least));
  const worst = lowest.gap < 0 ? lowest : null;
  const others = members.filter((one) => one !== worst);
  if (!additive && others.length > 1) return "not_additive";
  return {
    worst,
    rest: { gap: others.reduce((sum, one) => sum + one.gap, 0), count: others.length },
    count: members.length,
  };
}

/** The first and the last date of the last moment: `null` if the axis brings no dates. */
export function lastStep(result: WidgetResult): readonly unknown[] {
  const axisAt = slotIndex(result, "axis");
  if (axisAt < 0) return [];
  return [...new Set(result.rows.map((row) => row[axisAt]))].filter(
    (value) => typeof value === "string" && !Number.isNaN(Date.parse(value)),
  );
}
