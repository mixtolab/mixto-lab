/**
 * El mapa de qué dataset lee a cuál (F4 tarea 4, ADR 0275): encontrar un ciclo, saber de qué
 * depende cada uno y en qué orden se refrescan. Son funciones puras: no leen la base ni cambian
 * nada, y sirven igual en el servidor y en la pantalla. Ningún recorrido usa recursión, para que
 * una cadena larga no tumbe la pila.
 */

/** Por cada dataset, los datasets que lee. Uno que no está en el mapa no lee ninguno. */
export type DependencyMap = ReadonlyMap<string, readonly string[]>;

/** Qué se refresca junto con un dataset: solo él, lo que necesita, o además lo que depende de él. */
export const REFRESH_SCOPES = ["self", "upstream", "all"] as const;
export type RefreshScope = (typeof REFRESH_SCOPES)[number];

export type RefreshOutcome = "done" | "failed";

const readsOf = (map: DependencyMap, id: string): readonly string[] => map.get(id) ?? [];

/**
 * Recorre en profundidad desde `roots` y entrega cada dataset después de todo lo que lee. Con
 * ciclos también termina: cada uno se visita una vez.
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
 * El primer ciclo que se alcanza desde `from`, como el camino que vuelve sobre sí mismo (el primero
 * y el último son el mismo), o `null` si no hay ninguno.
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

/** Todo lo que `id` necesita, directa o indirectamente, con cada fuente antes de quien la lee. */
export function upstreamOf(map: DependencyMap, id: string): string[] {
  return sourcesFirst(map, [id]).filter((other) => other !== id);
}

/** Todo lo que depende de `id`, directa o indirectamente, con cada fuente antes de quien la lee. */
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

/** Qué se refresca al pedir `target` con ese alcance, con cada fuente antes de quien la lee. */
export function refreshOrder(map: DependencyMap, target: string, scope: RefreshScope): string[] {
  const wanted = new Set([target]);
  if (scope !== "self") for (const id of upstreamOf(map, target)) wanted.add(id);
  if (scope === "all") for (const id of downstreamOf(map, target)) wanted.add(id);
  return sourcesFirst(map, wanted).filter((id) => wanted.has(id));
}

export interface RefreshStep {
  /** El siguiente que se puede refrescar, o `null` si ya no queda ninguno. */
  next: string | null;
  /** Los que no se van a refrescar porque algo que necesitan falló. */
  skipped: string[];
}

/**
 * Qué sigue en un refresco a medias. Una falla detiene solo a quienes dependen del que falló; lo
 * demás sigue. `order` es lo que dio `refreshOrder` (se le puede haber quitado algo que no se
 * refresca: la dependencia se mira en el mapa, no en la lista).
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
