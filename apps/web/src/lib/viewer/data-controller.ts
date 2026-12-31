/**
 * Carries the data requests of an open page. Two requests can be open at once (the first goes on
 * answering while a widget is retried): each widget only accepts that of the last request that
 * asked for it, so an old answer never overwrites a new one (ADR 0166).
 *
 * On changing the variables (`update`) it asks again only for the widgets whose data depend on one
 * that changed, and those seen for the first time (ADR 0178). An open request no widget waits for
 * anymore is aborted: at most one stays open per widget of the page.
 */

import type { WidgetDataSource } from "./data-source";
import { applyPart, finishLoading, type PageDataState, startLoading } from "./data-state";
import { DATA_PROTOCOL } from "./protocol";

/** A widget that asks for data, with the variables they depend on. */
export interface DataWidget {
  readonly id: string;
  readonly uses: readonly string[];
  /** While a page is being edited, what it asks for (`ViewWidget.asks`): the editor's reads it. */
  readonly asks?: string | undefined;
}

/** The values a widget's data depend on. Two equal ones ask for the same. */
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
  /** Asks for the data of these widgets, in a single request, with the last values. */
  request(ids: readonly string[]): void;
  /**
   * The page is seen with these values and these widgets with data. It asks in a single request for
   * those that changed: the others keep what they have, also one that stopped being seen and comes
   * back.
   */
  update(variables: Readonly<Record<string, unknown>>, widgets: readonly DataWidget[]): void;
  /** Aborts everything. Afterwards nothing else changes. */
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
  /** The last request that asked for each widget: one entry per widget of the page. */
  const owner = new Map<string, number>();
  /** The open requests and what each one asked: each is removed on finishing. */
  const open = new Map<AbortController, { turn: number; ids: readonly string[] }>();
  let current = variables;
  /** With which values each widget was asked: one entry per widget of the page. */
  const asked = new Map<string, string>();
  const publish = (next: PageDataState) => {
    if (next === state) return;
    state = next;
    onChange(state);
  };
  /** Aborts the requests no widget waits for anymore. */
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
