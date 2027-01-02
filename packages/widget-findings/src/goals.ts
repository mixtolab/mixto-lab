/**
 * How several things are against the goal of each, all at once (ADR 0311): which one is the furthest
 * from it, and what the others make together.
 */
import type { WidgetResult } from "@mixto/widgets";
import { addsUp, type GoalStep, goalSteps, inTime } from "@mixto/widgets-kit/goal";
import { slotIndex, type Writers } from "@mixto/widgets-kit/numbers";
import { partKey } from "@mixto/widgets-kit/parts";

/** The rows of each member, in the order in which each one appears. */
function byMember(
  result: WidgetResult,
  comparable: Writers["comparable"],
): ReadonlyMap<string, readonly GoalStep[]> {
  const memberAt = slotIndex(result, "member");
  const found = new Map<string, GoalStep[]>();
  for (const step of inTime(result, goalSteps(result, comparable))) {
    // With its type (ADR 0324): a missing name and an empty one are two members.
    const key = partKey(result.rows[step.row]?.[memberAt]);
    const list = found.get(key);
    if (list) list.push(step);
    else found.set(key, [step]);
  }
  return found;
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
 * take adding up percentages, averages or distinct counts (ADR 0324), and no sum is made.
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
  if (!additive && found.some((steps) => steps.length > 1)) {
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
