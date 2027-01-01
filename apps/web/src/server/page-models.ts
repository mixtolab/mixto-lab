/** Which data models a page version declares (ADR 0246), and which pages use each measure. */
import { type Actor, can, validatePage } from "@mixto/core";
import { isOwnName } from "@mixto/core/data-model";
import { formulaNodeSchema, namesIn } from "@mixto/core/formula";
import { type Database, page, pageVersion } from "@mixto/db";
import { and, asc, eq, isNull, or, type SQL, sql } from "drizzle-orm";
import type { ModelPage } from "@/lib/model-map/pages";

/**
 * Condition on `page_version`: its document declares this model in `models`. It reads the saved
 * document, as it arrived: that is why it compares the ids in lowercase.
 */
export const versionDeclaresModel = (modelId: string): SQL =>
  sql`exists (select 1 from jsonb_each(coalesce(${pageVersion.document} -> 'models', '{}'::jsonb))
      as declared where lower(declared.value ->> 'id') = ${modelId.toLowerCase()})`;

/** The version of a page that counts: the published one or, while there is none, the last. */
export const versionInUse = (): SQL | undefined =>
  or(
    eq(pageVersion.id, page.publishedVersionId),
    and(
      isNull(page.publishedVersionId),
      sql`${pageVersion.number} = (select max(v.number) from page_version v where v.page_id = ${page.id})`,
    ),
  );

/** The most pages that are named; what is beyond only matters to know there are more. */
export const MODEL_PAGES_MAX = 50;

/**
 * The pages that draw something of a model, each with the measures it asks for. One whoever asks
 * cannot see is counted without saying which it is.
 */
export async function pagesOfModel(
  deps: { db: Database },
  actor: Actor,
  target: { workspaceId: string; modelId: string },
): Promise<{ pages: ModelPage[]; complete: boolean }> {
  const { workspaceId, modelId } = target;
  const rows = await deps.db
    .select({
      id: page.id,
      name: page.name,
      published: page.publishedVersionId,
      document: pageVersion.document,
    })
    .from(page)
    .innerJoin(pageVersion, eq(pageVersion.pageId, page.id))
    .where(
      and(
        eq(page.workspaceId, workspaceId),
        isNull(page.deletedAt),
        versionInUse(),
        versionDeclaresModel(modelId),
      ),
    )
    .orderBy(asc(page.name), asc(page.id))
    .limit(MODEL_PAGES_MAX + 1);
  const wanted = modelId.toLowerCase();
  const pages = rows.slice(0, MODEL_PAGES_MAX).flatMap((row): ModelPage[] => {
    const read = validatePage(row.document);
    if (!read.ok) return [];
    const { models, widgets, measures: written } = read.page;
    const measures = new Set<string>();
    // A formula of the page uses them as much as a widget that draws them (ADR 0390).
    for (const { model, formula } of Object.values(written)) {
      if (models[model]?.id.toLowerCase() !== wanted) continue;
      for (const { name } of namesIn(formula).measures) if (!isOwnName(name)) measures.add(name);
    }
    for (const { modelData } of widgets) {
      if (modelData === undefined) continue;
      if (models[modelData.model]?.id.toLowerCase() !== wanted) continue;
      // A column the widget brings is not a measure of the model (ADR 0368).
      for (const one of modelData.measures) if (!isOwnName(one)) measures.add(one);
    }
    const resource = { type: "page", workspaceId, id: row.id } as const;
    const seen =
      can(actor, "page.edit", resource) ||
      (row.published !== null && can(actor, "page.view", resource));
    return [
      seen
        ? { id: row.id, name: row.name, measures: [...measures] }
        : { id: "", name: "", measures: [...measures] },
    ];
  });
  return { pages, complete: rows.length <= MODEL_PAGES_MAX };
}

export interface PagesOfModel {
  readonly seen: readonly { readonly id: string; readonly name: string }[];
  readonly total: number;
  /** In how many of them each measure is. */
  readonly measures: Readonly<Record<string, number>>;
}

/**
 * The pages of every model of a workspace. It takes out of each document only what names a model, so
 * that a list does not bring whole pages.
 */
export async function pagesByModel(
  deps: { db: Database },
  actor: Actor,
  workspaceId: string,
): Promise<Map<string, PagesOfModel>> {
  const rows = await deps.db
    .select({
      id: page.id,
      name: page.name,
      published: page.publishedVersionId,
      models: sql<Record<string, { id?: unknown }>>`${pageVersion.document} -> 'models'`,
      written: sql<Record<string, { model?: unknown; formula?: unknown }> | null>`
        ${pageVersion.document} -> 'measures'`,
      asks: sql<{ model?: unknown; measures?: unknown }[]>`
        jsonb_path_query_array(${pageVersion.document}, '$.**.modelData', '{}', true)`,
    })
    .from(page)
    .innerJoin(pageVersion, eq(pageVersion.pageId, page.id))
    .where(
      and(
        eq(page.workspaceId, workspaceId),
        isNull(page.deletedAt),
        versionInUse(),
        sql`jsonb_typeof(${pageVersion.document} -> 'models') = 'object'`,
      ),
    )
    .orderBy(asc(page.name), asc(page.id));
  const found = new Map<
    string,
    { seen: { id: string; name: string }[]; total: number; measures: Record<string, number> }
  >();
  for (const { id, name, published, models, asks, written } of rows) {
    const resource = { type: "page", workspaceId, id } as const;
    const seen =
      can(actor, "page.edit", resource) ||
      (published !== null && can(actor, "page.view", resource));
    for (const [key, { id: declared }] of Object.entries(models)) {
      if (typeof declared !== "string") continue;
      const model = declared.toLowerCase();
      const drawn = asks.filter((one) => one.model === key);
      if (drawn.length === 0) continue;
      const known = found.get(model) ?? { seen: [], total: 0, measures: {} };
      found.set(model, known);
      known.total += 1;
      if (seen) known.seen.push({ id, name });
      const measures = drawn.flatMap((one) => (Array.isArray(one.measures) ? one.measures : []));
      for (const one of Object.values(written ?? {})) {
        const read = one.model === key ? formulaNodeSchema.safeParse(one.formula) : undefined;
        if (read?.success) measures.push(...namesIn(read.data).measures.map(({ name }) => name));
      }
      const named = measures.filter((one) => typeof one === "string" && !isOwnName(one));
      for (const measure of new Set(named)) {
        known.measures[measure] = (known.measures[measure] ?? 0) + 1;
      }
    }
  }
  return found;
}
