import { describe, expect, it } from "vitest";
import {
  type DependencyMap,
  downstreamOf,
  findCycle,
  nextRefreshStep,
  REFRESH_SCOPES,
  type RefreshOutcome,
  refreshOrder,
  upstreamOf,
} from "./dataset-graph";

/** Seeded random: a failure repeats the same. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A map without cycles: each one reads only from the previous ones, and the names are shuffled. */
function randomMap(rand: () => number): {
  map: Map<string, string[]>;
  ids: string[];
} {
  const size = 1 + Math.floor(rand() * 25);
  const names = Array.from({ length: size }, (_, i) => `d${i}`)
    .map((name) => ({ name, at: rand() }))
    .sort((a, b) => a.at - b.at)
    .map((item) => item.name);
  const density = rand() * 0.4;
  const map = new Map<string, string[]>();
  names.forEach((name, index) => {
    map.set(
      name,
      names.slice(0, index).filter(() => rand() < density),
    );
  });
  return { map, ids: [...names].sort() };
}

/** The truth by brute force: whom one reaches from `id` following what it reads. */
function reaches(map: DependencyMap, id: string): Set<string> {
  const found = new Set<string>();
  const queue = [...(map.get(id) ?? [])];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    if (found.has(next)) continue;
    found.add(next);
    queue.push(...(map.get(next) ?? []));
  }
  return found;
}

/**
 * What is out of place in an order: a repeat, or a source that does not go before whoever reads it.
 * It is gathered and compared once per order: one assertion per pair is hundreds of thousands.
 */
function misplaced(
  truth: ReadonlyMap<string, ReadonlySet<string>>,
  order: readonly string[],
): string[] {
  const place = new Map(order.map((id, index) => [id, index]));
  return order.flatMap((id, index) => [
    ...(place.get(id) === index ? [] : [`${id} repetido`]),
    ...[...(truth.get(id) ?? [])].flatMap((source) =>
      (place.get(source) ?? -1) > index ? [`${source} después de ${id}`] : [],
    ),
  ]);
}

const sorted = (ids: Iterable<string>) => [...ids].sort();

describe("mapa de dependencias de los datasets", () => {
  it("ordena mapas al azar con cada fuente antes de quien la lee", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const rand = random(seed);
      const { map, ids } = randomMap(rand);
      const truth = new Map(ids.map((id) => [id, reaches(map, id)]));
      for (const target of ids) {
        const needs = truth.get(target) ?? [];
        const uses = ids.filter((id) => truth.get(id)?.has(target));
        expect(findCycle(map, target)).toBeNull();
        expect(sorted(upstreamOf(map, target))).toEqual(sorted(needs));
        expect(sorted(downstreamOf(map, target))).toEqual(sorted(uses));
        const expected = {
          self: [target],
          upstream: [target, ...needs],
          all: [target, ...needs, ...uses],
        };
        for (const scope of REFRESH_SCOPES) {
          const order = refreshOrder(map, target, scope);
          expect(sorted(order)).toEqual(sorted(expected[scope]));
          expect(misplaced(truth, order), `semilla ${seed}, ${target}, ${scope}`).toEqual([]);
        }
      }
    }
  });

  it("una falla detiene solo a quienes dependen del que falló", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const rand = random(seed);
      const { map, ids } = randomMap(rand);
      const target = ids[Math.floor(rand() * ids.length)] ?? "d0";
      const order = refreshOrder(map, target, "all");
      const fails = new Set(order.filter(() => rand() < 0.25));
      const outcomes = new Map<string, RefreshOutcome>();
      let step = nextRefreshStep(map, order, outcomes);
      while (step.next !== null) {
        outcomes.set(step.next, fails.has(step.next) ? "failed" : "done");
        step = nextRefreshStep(map, order, outcomes);
      }
      const failed = [...outcomes].filter(([, o]) => o === "failed").map(([id]) => id);
      const blocked = order.filter((id) => failed.some((f) => reaches(map, id).has(f)));
      expect(sorted(step.skipped)).toEqual(sorted(blocked));
      expect(sorted([...outcomes.keys(), ...step.skipped])).toEqual(sorted(order));
    }
  });

  it("encuentra el ciclo y entrega un camino que de verdad vuelve", () => {
    let cycles = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const rand = random(seed);
      const { map, ids } = randomMap(rand);
      const reader = ids[Math.floor(rand() * ids.length)] ?? "d0";
      // A back edge: the one read starts reading whoever reads it, or itself.
      const candidates = [reader, ...ids.filter((id) => reaches(map, id).has(reader))];
      const source = candidates[Math.floor(rand() * candidates.length)] ?? reader;
      map.set(reader, [...(map.get(reader) ?? []), source]);
      const path = findCycle(map, reader);
      expect(path).not.toBeNull();
      if (path === null) continue;
      cycles += 1;
      expect(path.length).toBeGreaterThan(1);
      expect(path.at(0)).toBe(path.at(-1));
      path.slice(1).forEach((next, index) => {
        expect(map.get(path[index] ?? "")).toContain(next);
      });
    }
    expect(cycles).toBe(300);
  });

  it("aguanta una cadena muy larga sin desbordar la pila", () => {
    const map = new Map<string, string[]>();
    for (let i = 1; i < 50_000; i += 1) map.set(`d${i}`, [`d${i - 1}`]);
    expect(findCycle(map, "d49999")).toBeNull();
    expect(refreshOrder(map, "d0", "all")).toHaveLength(50_000);
  });

  it("un dataset que ya no existe no rompe el recorrido", () => {
    const map = new Map([["a", ["borrado"]]]);
    expect(upstreamOf(map, "a")).toEqual(["borrado"]);
    expect(findCycle(map, "a")).toBeNull();
  });
});
