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
  /** While a page is being edited, what it asks for (`ViewWidget.asks`). */
  readonly asks?: string | undefined;
}

/** The values a widget's data depend on. Two equal ones ask for the same. */
export const dataKey = (
  uses: readonly string[],
  variables: Readonly<Record<string, unknown>>,
  asks?: string,
): string =>
  JSON.stringify([
    ...uses.map((name) => [name, variables[name] ?? null]),
    ...(asks === undefined ? [] : [asks]),
  ]);

export interface DataControllerOptions {
  readonly source: WidgetDataSource;
  readonly versionId: string;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly onChange: (state: PageDataState) => void;
  /**
   * How long a widget that already has something keeps it while the new data arrive. While editing,
   * most answers come sooner than that, and a chart that goes away and comes back with each change
   * does not let one see what changed (ADR 0329). Past it, it says it is loading, as always.
   */
  readonly quietMs?: number | undefined;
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
  quietMs = 0,
}: DataControllerOptions): DataController {
  let state: PageDataState = {};
  let stopped = false;
  let turns = 0;
  /** The last request that asked for each widget: one entry per widget of the page. */
  const owner = new Map<string, number>();
  /** The open requests and what each one asked: each is removed on finishing. */
  const open = new Map<AbortController, { turn: number; ids: readonly string[] }>();
  let current = variables;
  /** The waits before saying that something is loading. */
  const waiting = new Set<ReturnType<typeof setTimeout>>();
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
        const key = dataKey(w.uses, next, w.asks);
        if (asked.get(w.id) === key) return false;
        asked.set(w.id, key);
        return true;
      });
      ask(
        changed.map((w) => w.id),
        quietMs,
      );
    },
    request(ids) {
      ask(ids, 0);
    },
    stop() {
      stopped = true;
      for (const abort of open.keys()) abort.abort();
      open.clear();
      for (const timer of waiting) clearTimeout(timer);
      waiting.clear();
    },
  };
  const ask = (ids: readonly string[], quiet: number) => {
    if (stopped || ids.length === 0) return;
    const turn = ++turns;
    /** Those whose part has not arrived yet. */
    const missing = new Set(ids);
    const pending = () => ids.filter((id) => missing.has(id) && owner.get(id) === turn);
    for (const id of ids) owner.set(id, turn);
    const mine = () => new Set(ids.filter((id) => owner.get(id) === turn));
    dropReplaced();
    const abort = new AbortController();
    open.set(abort, { turn, ids });
    // What there is nothing of yet says it is loading right away.
    const kept = (id: string) => quiet > 0 && state[id] !== undefined;
    publish(
      startLoading(
        state,
        ids.filter((id) => !kept(id)),
      ),
    );
    const timer = ids.some(kept)
      ? setTimeout(() => publish(startLoading(state, pending())), quiet)
      : undefined;
    if (timer !== undefined) waiting.add(timer);
    void source
      .load(
        { protocol: DATA_PROTOCOL, versionId, variables: current, widgets: ids },
        (part) => {
          if (stopped) return;
          missing.delete(part.widget);
          publish(applyPart(state, mine(), part));
        },
        abort.signal,
      )
      .catch(() => "network" as const)
      .then((failure) => {
        open.delete(abort);
        clearTimeout(timer);
        if (timer !== undefined) waiting.delete(timer);
        // One that was still showing what it had did not get what it asked for either.
        if (!stopped) publish(finishLoading(startLoading(state, pending()), mine(), failure));
      });
  };
  return controller;
}
