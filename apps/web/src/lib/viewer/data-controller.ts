/**
 * Lleva las peticiones de datos de una página abierta. Dos peticiones pueden estar abiertas a la
 * vez (la primera sigue respondiendo mientras se reintenta un widget): cada widget solo acepta lo
 * de la última petición que lo pidió, así una respuesta vieja nunca pisa una nueva (ADR 0166).
 *
 * Al cambiar las variables (`update`) vuelve a pedir solo los widgets cuyos datos dependen de una
 * que cambió, y los que se ven por primera vez (ADR 0178). Una petición abierta de la que ningún
 * widget espera ya nada se aborta: a lo más queda una abierta por widget de la página.
 */

import type { WidgetDataSource } from "./data-source";
import { applyPart, finishLoading, type PageDataState, startLoading } from "./data-state";
import { DATA_PROTOCOL } from "./protocol";

/** Un widget que pide datos, con las variables de las que dependen. */
export interface DataWidget {
  readonly id: string;
  readonly uses: readonly string[];
}

/** Los valores de los que dependen los datos de un widget. Dos iguales piden lo mismo. */
export const dataKey = (
  uses: readonly string[],
  variables: Readonly<Record<string, unknown>>,
): string => JSON.stringify(uses.map((name) => [name, variables[name] ?? null]));

export interface DataControllerOptions {
  readonly source: WidgetDataSource;
  readonly versionId: string;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly onChange: (state: PageDataState) => void;
}

export interface DataController {
  /** Pide los datos de estos widgets, en una sola petición, con los últimos valores. */
  request(ids: readonly string[]): void;
  /**
   * La página se ve con estos valores y estos widgets con datos. Pide en una sola petición los
   * que cambiaron: los demás conservan lo que tienen, también uno que dejó de verse y vuelve.
   */
  update(variables: Readonly<Record<string, unknown>>, widgets: readonly DataWidget[]): void;
  /** Aborta todo. Después no cambia nada más. */
  stop(): void;
}

export function createDataController({
  source,
  versionId,
  variables,
  onChange,
}: DataControllerOptions): DataController {
  let state: PageDataState = {};
  let stopped = false;
  let turns = 0;
  /** La última petición que pidió cada widget: una entrada por widget de la página. */
  const owner = new Map<string, number>();
  /** Las peticiones abiertas y lo que pidió cada una: cada una se quita al terminar. */
  const open = new Map<AbortController, { turn: number; ids: readonly string[] }>();
  let current = variables;
  /** Con qué valores se pidió cada widget: una entrada por widget de la página. */
  const asked = new Map<string, string>();
  const publish = (next: PageDataState) => {
    if (next === state) return;
    state = next;
    onChange(state);
  };
  /** Aborta las peticiones de las que ningún widget espera ya nada. */
  const dropReplaced = () => {
    for (const [abort, { turn, ids }] of open) {
      if (ids.some((id) => owner.get(id) === turn)) continue;
      abort.abort();
      open.delete(abort);
    }
  };
  const controller: DataController = {
    update(next, widgets) {
      current = next;
      const changed = widgets.filter((w) => {
        const key = dataKey(w.uses, next);
        if (asked.get(w.id) === key) return false;
        asked.set(w.id, key);
        return true;
      });
      controller.request(changed.map((w) => w.id));
    },
    request(ids) {
      if (stopped || ids.length === 0) return;
      const turn = ++turns;
      for (const id of ids) owner.set(id, turn);
      const mine = () => new Set(ids.filter((id) => owner.get(id) === turn));
      dropReplaced();
      const abort = new AbortController();
      open.set(abort, { turn, ids });
      publish(startLoading(state, ids));
      void source
        .load(
          { protocol: DATA_PROTOCOL, versionId, variables: current, widgets: ids },
          (part) => {
            if (!stopped) publish(applyPart(state, mine(), part));
          },
          abort.signal,
        )
        .catch(() => "network" as const)
        .then((failure) => {
          open.delete(abort);
          if (!stopped) publish(finishLoading(state, mine(), failure));
        });
    },
    stop() {
      stopped = true;
      for (const abort of open.keys()) abort.abort();
      open.clear();
    },
  };
  return controller;
}
