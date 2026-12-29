/**
 * The map of which dataset reads which (F4 task 4, ADR 0275): finding a cycle, knowing what each
 * one depends on and in which order they are refreshed. They are pure functions: they do not read
 * the database or change anything, and they work the same on the server and on the screen. No
 * traversal uses recursion, so that a long chain does not blow the stack.
 */

/** For each dataset, the datasets it reads. One that is not in the map reads none. */
export type DependencyMap = ReadonlyMap<string, readonly string[]>;

/** What is refreshed along with a dataset: only it, what it needs, or also what depends on it. */
export const REFRESH_SCOPES = ["self", "upstream", "all"] as const;
export type RefreshScope = (typeof REFRESH_SCOPES)[number];

export type RefreshOutcome = "done" | "failed";

const readsOf = (map: DependencyMap, id: string): readonly string[] => map.get(id) ?? [];

/**
 * Traverses depth first from `roots` and delivers each dataset after everything it reads. With
 * cycles it also ends: each one is visited once.
 */
function sourcesFirst(map: DependencyMap, roots: Iterable<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    if (seen.has(root)) continue;
    seen.add(root);
    const stack = [{ id: root, at: 0 }];
    for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
      const next = readsOf(map, top.id)[top.at];
      top.at += 1;
      if (next === undefined) {
        stack.pop();
        out.push(top.id);
      } else if (!seen.has(next)) {
        seen.add(next);
        stack.push({ id: next, at: 0 });
      }
    }
  }
  return out;
}

/**
 * The first cycle reached from `from`, as the path that comes back onto itself (the first and the
 * last are the same), or `null` if there is none.
 */
export function findCycle(map: DependencyMap, from: string): string[] | null {
  const done = new Set<string>();
  const onPath = new Set<string>([from]);
  const stack = [{ id: from, at: 0 }];
  for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
    const next = readsOf(map, top.id)[top.at];
    top.at += 1;
    if (next === undefined) {
      stack.pop();
      onPath.delete(top.id);
      done.add(top.id);
    } else if (onPath.has(next)) {
      const path = stack.map((step) => step.id);
      return [...path.slice(path.indexOf(next)), next];
    } else if (!done.has(next)) {
      onPath.add(next);
      stack.push({ id: next, at: 0 });
    }
  }
  return null;
}

/** Everything `id` needs, directly or indirectly, with each source before whoever reads it. */
export function upstreamOf(map: DependencyMap, id: string): string[] {
  return sourcesFirst(map, [id]).filter((other) => other !== id);
}

/**
 * Everything that depends on `id`, directly or indirectly, with each source before whoever reads
 * it.
 */
export function downstreamOf(map: DependencyMap, id: string): string[] {
  const readers = new Map<string, string[]>();
  for (const [reader, sources] of map) {
    for (const source of sources) {
      const list = readers.get(source);
      if (list === undefined) readers.set(source, [reader]);
      else list.push(reader);
    }
  }
  const found = new Set(upstreamOf(readers, id));
  return sourcesFirst(map, [...found].sort()).filter((other) => found.has(other));
}

/**
 * What is refreshed when `target` is asked for with that scope, with each source before whoever
 * reads it.
 */
export function refreshOrder(map: DependencyMap, target: string, scope: RefreshScope): string[] {
  const wanted = new Set([target]);
  if (scope !== "self") for (const id of upstreamOf(map, target)) wanted.add(id);
  if (scope === "all") for (const id of downstreamOf(map, target)) wanted.add(id);
  return sourcesFirst(map, wanted).filter((id) => wanted.has(id));
}

export interface RefreshStep {
  /** The next one that can be refreshed, or `null` if none are left. */
  next: string | null;
  /** Those that will not be refreshed because something they need failed. */
  skipped: string[];
}

/**
 * What comes next in a refresh halfway through. A failure only stops those that depend on the one
 * that failed; the rest goes on. `order` is what `refreshOrder` gave (something that is not
 * refreshed may have been removed from it: the dependency is looked up in the map, not in the
 * list).
 */
export function nextRefreshStep(
  map: DependencyMap,
  order: readonly string[],
  outcomes: ReadonlyMap<string, RefreshOutcome>,
): RefreshStep {
  const failed = [...outcomes].filter(([, outcome]) => outcome === "failed").map(([id]) => id);
  const blocked = new Set(failed.flatMap((id) => downstreamOf(map, id)));
  const pending = order.filter((id) => !outcomes.has(id));
  return {
    next: pending.find((id) => !blocked.has(id)) ?? null,
    skipped: pending.filter((id) => blocked.has(id)),
  };
}
