/**
 * What the home needs of a page to show its first figure (ADR 0306): its first indicator widget
 * that asks for data and is seen with the values the page opens with. The figure itself is asked
 * afterwards, by the browser, through the same door as the viewer.
 */
import type { Actor, Page, PageWidget } from "@mixto/core";
import { page, pageVersion } from "@mixto/db";
import { preparePageWidgets, type WidgetRegistry } from "@mixto/widgets";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { defaultValues, visibleWidgets } from "@/lib/viewer/visibility";
import { listPages, type PageDeps, type PageSummary } from "./pages";

export interface PageLead {
  readonly versionId: string;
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

/** The first indicator of a document, or `null`. */
export function leadOf(
  document: unknown,
  registry: WidgetRegistry,
): Omit<PageLead, "versionId"> | null {
  const prepared = preparePageWidgets(document, registry);
  if (!prepared.ok) return null;
  const visible = visibleWidgets(prepared.page.widgets, defaultValues(prepared.page.variables));
  for (const one of prepared.widgets) {
    if (one.status !== "ready" || one.category !== "indicators") continue;
    const slots = (one.widget.data ?? one.widget.modelData)?.slots;
    const fields = slots?.values ?? slots?.value;
    if (fields === undefined || fields.length === 0 || !visible.has(one.widget.id)) continue;
    return {
      widget: one.widget.id,
      options: one.options,
      count: fields.length,
      trend: one.widget.data?.extra?.trend !== undefined,
      period: periodOf(one.widget.data, prepared.page.variables),
    };
  }
  return null;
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
 * The pages of the home, with the first figure of those that are shown. The document read is the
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
