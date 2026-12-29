/**
 * Through which relationships one gets from a table to another (ADR 0225, rules 3 of calculation
 * and of permissions).
 *
 * - To calculate (`questionRoutes`): the default path (`dataModelPaths`), or the one that goes
 *   through the relationships the question names.
 * - For permissions (`allSimplePaths`): all the relationships count, marked or not.
 */
import {
  type DataModel,
  type DataModelPath,
  type DataModelStep,
  dataModelPaths,
} from "@mixto/core/data-model";

/** All the steps the relationships give; a `one_to_one` is walked in both directions. */
export function modelSteps(model: DataModel): DataModelStep[] {
  const steps: DataModelStep[] = [];
  for (const [relation, { from, to, cardinality }] of Object.entries(model.relations)) {
    steps.push({ relation, from, to, reverse: false });
    if (cardinality === "one_to_one") steps.push({ relation, from: to, to: from, reverse: true });
  }
  return steps;
}

/** Whether a path does not go twice through the same table. */
function isSimple(from: string, steps: readonly DataModelStep[]): boolean {
  const seen = new Set([from]);
  return steps.every((step) => {
    if (seen.has(step.to)) return false;
    seen.add(step.to);
    return true;
  });
}

/**
 * The path from one table to another for this question. A named relationship holds for every table
 * reached through it; for the others the default path rules.
 */
export function questionRoutes(
  model: DataModel,
  requested: readonly string[],
): (from: string, to: string) => DataModelPath {
  const base = dataModelPaths(model);
  const asked = requested.flatMap((name) => {
    const relation = Object.hasOwn(model.relations, name) ? model.relations[name] : undefined;
    return relation === undefined ? [] : [{ name, ...relation }];
  });
  const route = (from: string, to: string, pending: typeof asked): DataModelPath => {
    if (from === to) return { kind: "one", steps: [] };
    for (const relation of pending) {
      const rest = pending.filter((one) => one !== relation);
      const directions = [
        { a: relation.from, b: relation.to, reverse: false },
        ...(relation.cardinality === "one_to_one"
          ? [{ a: relation.to, b: relation.from, reverse: true }]
          : []),
      ];
      for (const { a, b, reverse } of directions) {
        const head = route(from, a, rest);
        const tail = route(b, to, rest);
        if (head.kind === "none" || tail.kind === "none") continue;
        if (head.kind === "ambiguous") return head;
        if (tail.kind === "ambiguous") return tail;
        const step: DataModelStep = { relation: relation.name, from: a, to: b, reverse };
        const steps = [...head.steps, step, ...tail.steps];
        if (isSimple(from, steps)) return { kind: "one", steps };
      }
    }
    return base(from, to);
  };
  return (from, to) => route(from, to, asked);
}

/** How many paths between two tables are demanded at once before refusing. */
export const MODEL_MAX_PERMISSION_PATHS = 16;
/** Steps looked at searching for them, so that a tangled model keeps no one waiting. */
const MAX_VISITS = 100_000;

/**
 * All the paths from `from` to `to` that do not repeat a table, or `null` if they are too many to
 * demand them all: then it cannot be limited, and whoever asks about permissions refuses.
 */
export function allSimplePaths(
  model: DataModel,
  from: string,
  to: string,
): DataModelStep[][] | null {
  const byOrigin = new Map<string, DataModelStep[]>();
  const byTarget = new Map<string, DataModelStep[]>();
  for (const step of modelSteps(model)) {
    byOrigin.set(step.from, [...(byOrigin.get(step.from) ?? []), step]);
    byTarget.set(step.to, [...(byTarget.get(step.to) ?? []), step]);
  }
  // The tables from which `to` is reached: the others are not entered.
  const useful = new Set([to]);
  const queue = [to];
  for (let i = 0; i < queue.length; i += 1) {
    for (const step of byTarget.get(queue[i] ?? "") ?? []) {
      if (useful.has(step.from)) continue;
      useful.add(step.from);
      queue.push(step.from);
    }
  }
  const found: DataModelStep[][] = [];
  const path: DataModelStep[] = [];
  const seen = new Set([from]);
  let visits = 0;
  const walk = (table: string): boolean => {
    if (table === to) {
      found.push([...path]);
      return found.length <= MODEL_MAX_PERMISSION_PATHS;
    }
    for (const step of byOrigin.get(table) ?? []) {
      if (seen.has(step.to) || !useful.has(step.to)) continue;
      visits += 1;
      if (visits > MAX_VISITS) return false;
      seen.add(step.to);
      path.push(step);
      const going = walk(step.to);
      path.pop();
      seen.delete(step.to);
      if (!going) return false;
    }
    return true;
  };
  return walk(from) ? found : null;
}
