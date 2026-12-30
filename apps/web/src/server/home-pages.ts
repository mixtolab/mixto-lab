/**
 * What the home needs of a page to show how it is (ADR 0306): the figures of its first indicator
 * widget, if it has one, and the first widget that draws its data. A page may be about anything: one
 * without figures is shown by its chart or its table. The data are asked afterwards, by the browser,
 * through the same door as the viewer.
 */
import type { Actor, Page, PageWidget } from "@mixto/core";
import { page, pageVersion } from "@mixto/db";
import { preparePageWidgets, type WidgetCategory, type WidgetRegistry } from "@mixto/widgets";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { ViewVariable, ViewWidget } from "@/lib/viewer/model";
import { defaultValues, visibleWidgets } from "@/lib/viewer/visibility";
import { loneWidget, viewVariables } from "./page-viewer";
import { listPages, type PageDeps, type PageSummary } from "./pages";

export interface PageLeadFigures {
  readonly widget: string;
  /** Its options, with those of its type: how each value is written. */
  readonly options: unknown;
  /** How many figures it has: its place is held until they arrive. */
  readonly count: number;
  /** It brings how each figure is coming along: the chart keeps its place until it arrives. */
  readonly trend: boolean;
  /** The date variable its data go by: with other dates, it answers for another period. */
  readonly period: string | null;
}

export interface PageLead {
  readonly versionId: string;
  readonly figures: PageLeadFigures | null;
  /** What draws the data of the page. Not sought if the figures already bring their chart. */
  readonly drawing: {
    readonly widget: ViewWidget;
    readonly variables: readonly ViewVariable[];
  } | null;
}

/** The kinds of widget that show how things are. The others filter, group or explain. */
const DRAWN: ReadonlySet<string> = new Set([
  "series",
  "relation",
  "composition",
  "tables",
  "free",
] satisfies WidgetCategory[]);

/** The variable the compared range comes from, or the only date range its data ask for. */
function periodOf(data: PageWidget["data"], variables: Page["variables"]): string | null {
  const named = Object.entries(data?.params ?? {}).flatMap(([param, value]) =>
    value.kind === "variable" && variables[value.name]?.type === "date_range"
      ? [{ param, name: value.name }]
      : [],
  );
  const compared = data?.compare?.rangeParam;
  const found = compared === undefined ? named : named.filter((one) => one.param === compared);
  return found.length === 1 ? (found[0]?.name ?? null) : null;
}

/** Where each widget is read on a desktop: the place of its containers first, then its own. */
function readingOrder(widgets: readonly PageWidget[]): (a: PageWidget, b: PageWidget) => number {
  const byId = new Map(widgets.map((one) => [one.id, one]));
  const placeOf = (one: PageWidget): number[] => {
    const out: number[] = [];
    const seen = new Set<string>();
    let at: PageWidget | undefined = one;
    while (at !== undefined && !seen.has(at.id)) {
      seen.add(at.id);
      out.unshift(at.layout.desktop.y, at.layout.desktop.x);
      at = at.layout.parent === undefined ? undefined : byId.get(at.layout.parent.widget);
    }
    return out;
  };
  const places = new Map(widgets.map((one) => [one.id, placeOf(one)]));
  return (a, b) => {
    const [one = [], other = []] = [places.get(a.id), places.get(b.id)];
    const at = one.findIndex((n, i) => n !== other[i]);
    return at < 0 ? one.length - other.length : (one[at] ?? 0) - (other[at] ?? 0);
  };
}

/** What a document has to show how it is, or `null` if it has nothing with data. */
export function leadOf(
  document: unknown,
  registry: WidgetRegistry,
): Omit<PageLead, "versionId"> | null {
  const prepared = preparePageWidgets(document, registry);
  if (!prepared.ok) return null;
  const { variables } = prepared.page;
  const values = defaultValues(variables);
  const visible = visibleWidgets(prepared.page.widgets, values);
  const order = readingOrder(prepared.page.widgets);
  const shown = prepared.widgets
    .flatMap((one) => (one.status === "ready" && visible.has(one.widget.id) ? [one] : []))
    .sort((a, b) => order(a.widget, b.widget));
  let figures: PageLeadFigures | null = null;
  for (const { category, widget, options } of shown) {
    if (category !== "indicators") continue;
    const slots = (widget.data ?? widget.modelData)?.slots;
    const count = (slots?.values ?? slots?.value)?.length ?? 0;
    if (count === 0) continue;
    figures = {
      widget: widget.id,
      options,
      count,
      trend: widget.data?.extra?.trend !== undefined,
      period: periodOf(widget.data, variables),
    };
    break;
  }
  const drawn = figures?.trend
    ? undefined
    : shown.find(
        ({ category, widget }) =>
          DRAWN.has(category) && (widget.data !== undefined || widget.modelData !== undefined),
      );
  if (figures === null && drawn === undefined) return null;
  return {
    figures,
    drawing:
      drawn === undefined
        ? null
        : { widget: loneWidget(drawn), variables: viewVariables(variables, values) },
  };
}

export interface HomePages {
  /** Every page the person may see, as in their list. */
  readonly pages: readonly PageSummary[];
  /** The ones the list shows, favorites first, and those with something left to publish. */
  readonly shown: {
    readonly all: readonly string[];
    readonly unpublished: readonly string[];
  };
  readonly leads: ReadonlyMap<string, PageLead>;
}

/**
 * The pages of the home, with what shows how each one is. The document read is the
 * published one, of pages `listPages` already lets the person see.
 */
export async function getHomePages(
  deps: Pick<PageDeps, "db" | "widgets">,
  actor: Actor,
  workspaceId: string,
  favorites: ReadonlySet<string>,
  limit: number,
): Promise<HomePages> {
  const pages = await listPages(deps, actor, workspaceId);
  const first = (list: readonly PageSummary[]) => list.slice(0, limit).map((one) => one.id);
  const marked = pages.filter((one) => favorites.has(one.id));
  const shown = {
    all: first([...marked, ...pages.filter((one) => !favorites.has(one.id))]),
    unpublished: first(
      pages.filter(
        (one) =>
          one.published === null ||
          (one.latestNumber !== null && one.latestNumber > one.published.number),
      ),
    ),
  };
  const ids = [...new Set(Object.values(shown).flat())];
  const rows =
    ids.length === 0
      ? []
      : await deps.db
          .select({ id: page.id, versionId: pageVersion.id, document: pageVersion.document })
          .from(page)
          .innerJoin(pageVersion, eq(pageVersion.id, page.publishedVersionId))
          .where(
            and(eq(page.workspaceId, workspaceId), inArray(page.id, ids), isNull(page.deletedAt)),
          );
  const leads = new Map<string, PageLead>();
  for (const row of rows) {
    const lead = leadOf(row.document, deps.widgets);
    if (lead !== null) leads.set(row.id, { versionId: row.versionId, ...lead });
  }
  return { pages, shown, leads };
}
