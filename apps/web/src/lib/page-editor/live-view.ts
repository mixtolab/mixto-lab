/**
 * The page as it is written, drawn while it is written (ADR 0329). There is one request at a time
 * and, behind it, only the last thing written: whoever types fast sees each step the server has
 * time for, and always ends up seeing the last one.
 */
import type { ViewPage, ViewWidget } from "@/lib/viewer/model";
import type { PageApiResult } from "./client";
import type { DocumentObject } from "./model";

export interface LiveAsk {
  readonly document: DocumentObject;
  /** The part of the address with the values of the variables. */
  readonly search: string;
}

/** What is drawn, with the document it came from: its data are asked for with that same one. */
export interface LiveView {
  readonly view: ViewPage;
  readonly document: DocumentObject;
}

/** Why what is written is not drawn: something is missing in it, or it could not be asked for. */
export type LiveProblem = "invalid" | "forbidden" | "failed";

export interface LiveViewOptions {
  readonly draw: (
    ask: LiveAsk,
    signal: AbortSignal,
  ) => Promise<PageApiResult<{ readonly view: ViewPage | null }>>;
  readonly onView: (drawn: LiveView) => void;
  readonly onProblem: (problem: LiveProblem) => void;
}

export interface LiveViewer {
  ask(ask: LiveAsk): void;
  /** What is written is what is saved: nothing that was asked for matters anymore. */
  cancel(): void;
}

export function createLiveViewer({ draw, onView, onProblem }: LiveViewOptions): LiveViewer {
  let running: AbortController | null = null;
  let next: LiveAsk | null = null;
  const run = async (ask: LiveAsk) => {
    const abort = new AbortController();
    running = abort;
    const response = await draw(ask, abort.signal);
    if (abort.signal.aborted) return;
    running = null;
    if (response.ok) {
      if (response.value.view) onView({ view: response.value.view, document: ask.document });
      else onProblem("invalid");
    } else {
      onProblem(
        response.code === "validation_failed"
          ? "invalid"
          : response.code === "forbidden"
            ? "forbidden"
            : "failed",
      );
    }
    const waiting = next;
    next = null;
    if (waiting) void run(waiting);
  };
  return {
    ask(ask) {
      if (running) next = ask;
      else void run(ask);
    },
    cancel() {
      next = null;
      running?.abort();
      running = null;
    },
  };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The new view, with the very same objects where nothing changed: only the widget that changed is
 * drawn again, and not the whole page with each letter.
 */
export function keepUnchanged(before: ViewPage, next: ViewPage): ViewPage {
  const known = new Map(before.widgets.map((widget) => [widget.id, widget]));
  const widgets = next.widgets.map((widget): ViewWidget => {
    const old = known.get(widget.id);
    return old !== undefined && same(old, widget) ? old : widget;
  });
  const untouched =
    widgets.length === before.widgets.length &&
    widgets.every((widget, i) => widget === before.widgets[i]);
  return {
    ...next,
    widgets: untouched ? before.widgets : widgets,
    variables: same(before.variables, next.variables) ? before.variables : next.variables,
    ...(before.period && same(before.period, next.period) ? { period: before.period } : {}),
  };
}
