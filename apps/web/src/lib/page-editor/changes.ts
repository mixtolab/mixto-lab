/**
 * What differs between the published page and what is in the editor (ADR 0353), said by the pieces a
 * person sees. It is not read from the operations of `diffPages`: a widget with many changes travels
 * there as one removed and one added, and for whoever looks it is the same widget.
 */
import { type Page, type PageWidget, sameJson } from "@mixto/core";

export type ChangeKind = "added" | "removed" | "changed";

/** The parts of a widget a person can tell apart, in the order they are said. */
const WIDGET_PARTS = [
  ["type", ["type"]],
  ["title", ["title"]],
  ["data", ["data", "modelData"]],
  ["settings", ["typeVersion", "options", "filtersBy"]],
  ["place", ["layout"]],
  ["visibility", ["visibleWhen"]],
  ["clicks", ["interactions"]],
] as const satisfies readonly (readonly [string, readonly (keyof PageWidget)[]])[];
export type WidgetPart = (typeof WIDGET_PARTS)[number][0];

export interface WidgetChangeLine {
  readonly id: string;
  /** As the newer page names it; for a removed one, as the published page did. */
  readonly title: string | null;
  readonly widgetType: string;
  readonly change: ChangeKind;
  /** Only of a changed one. */
  readonly parts: readonly WidgetPart[];
}

export interface NamedChangeLine {
  readonly kind: "dataset" | "model" | "measure" | "variable";
  readonly name: string;
  /** What the page points at (dataset or model), or the label of the measure or filter; `null` without one. */
  readonly ref: string | null;
  readonly change: ChangeKind;
}

export const PAGE_FIELDS = ["title", "description", "icon", "settings"] as const;

export interface PageChanges {
  readonly page: readonly (typeof PAGE_FIELDS)[number][];
  readonly widgets: readonly WidgetChangeLine[];
  readonly named: readonly NamedChangeLine[];
  /** Widgets that stay changed their order in the document. */
  readonly reordered: boolean;
}

const line = (widget: PageWidget, change: ChangeKind, parts: readonly WidgetPart[] = []) => ({
  id: widget.id,
  title: widget.title ?? null,
  widgetType: widget.type,
  change,
  parts,
});

function widgetLines(published: Page, next: Page): WidgetChangeLine[] {
  const before = new Map(published.widgets.map((widget) => [widget.id, widget]));
  const kept = new Set(next.widgets.map((widget) => widget.id));
  const lines: WidgetChangeLine[] = [];
  for (const widget of next.widgets) {
    const old = before.get(widget.id);
    if (old === undefined) {
      lines.push(line(widget, "added"));
      continue;
    }
    const parts = WIDGET_PARTS.filter(([, keys]) =>
      keys.some((key) => !sameJson(old[key] ?? null, widget[key] ?? null)),
    ).map(([part]) => part);
    if (parts.length > 0) lines.push(line(widget, "changed", parts));
  }
  for (const widget of published.widgets) {
    if (!kept.has(widget.id)) lines.push(line(widget, "removed"));
  }
  return lines;
}

type Entry = { readonly id?: string; readonly label?: string | undefined };

function namedLines(published: Page, next: Page): NamedChangeLine[] {
  const maps = [
    ["dataset", published.datasets, next.datasets],
    ["model", published.models, next.models],
    ["measure", published.measures, next.measures],
    ["variable", published.variables, next.variables],
  ] as const;
  return maps.flatMap(([kind, before, after]) => {
    const old = new Map<string, Entry>(Object.entries(before));
    const now = new Map<string, Entry>(Object.entries(after));
    return [...new Set([...now.keys(), ...old.keys()])].flatMap((name): NamedChangeLine[] => {
      const from = old.get(name);
      const to = now.get(name);
      if (from !== undefined && to !== undefined && sameJson(from, to)) return [];
      const entry = to ?? from;
      const change = from === undefined ? "added" : to === undefined ? "removed" : "changed";
      return [{ kind, name, ref: entry?.id ?? entry?.label ?? null, change }];
    });
  });
}

/** Whether the widgets that are in both pages come in another order. */
function reordered(published: Page, next: Page): boolean {
  const shared = new Set(published.widgets.map((widget) => widget.id));
  const after = next.widgets.map((widget) => widget.id).filter((id) => shared.has(id));
  const kept = new Set(after);
  const before = published.widgets.map((widget) => widget.id).filter((id) => kept.has(id));
  return !sameJson(before, after);
}

export function pageChanges(published: Page, next: Page): PageChanges {
  return {
    page: PAGE_FIELDS.filter((key) => !sameJson(published[key] ?? null, next[key] ?? null)),
    widgets: widgetLines(published, next),
    named: namedLines(published, next),
    reordered: reordered(published, next),
  };
}

export const noChanges = (changes: PageChanges): boolean =>
  changes.page.length === 0 &&
  changes.widgets.length === 0 &&
  changes.named.length === 0 &&
  !changes.reordered;
