/**
 * The page service (ADR 0159). A page has immutable versions; each save adds one, and
 * `published_version_id` says which one whoever can see the page sees. The draft is the last
 * version while it is not the published one.
 *
 * - What is saved passes `validatePage`: a page that does not validate does not get in.
 * - A broken reference (dataset, column, group, page, type not installed) is saved and not
 *   published. Publishing, which is also going back to a version, checks everything again against
 *   what there is today: it checks without a transaction and publishes only if, with the locks
 *   taken, nothing of what it read changed.
 * - Everything that changes a page takes its row lock: publishing, going back and saving at once
 *   queue up.
 * - `page.view` reads the published one and nothing else; drafts, versions and changes ask for
 *   `page.edit`.
 */

import { isDeepStrictEqual } from "node:util";
import { hasControlCharacters } from "@mixto/connectors";
import {
  type Actor,
  AppError,
  assertCan,
  can,
  type DatasetDefinition,
  datasetDefinitionDocument,
  finishProblems,
  isAppError,
  isUuid,
  normalizeDatasetFolder,
  PAGE_FOLDER_MAX_LENGTH,
  PAGE_NOTE_MAX_LENGTH,
  PAGE_SLUG_MAX_LENGTH,
  PAGE_SLUG_PATTERN,
  PAGE_TITLE_NAME_MAX_LENGTH,
  type Page,
  type PageIcon,
  type PageProblem,
  pageComparisonRuleNames,
  pageDatasetsInUse,
  pageDocument,
  pageIconOf,
  validatePage,
} from "@mixto/core";
import { type DataModel, dataModelDatasetIds, dataModelLosses } from "@mixto/core/data-model";
import {
  type Database,
  type DatabaseExecutor,
  dataset,
  datasetVersion,
  findActor,
  group,
  page,
  pageVersion,
  recordAudit,
  user,
  workspace,
} from "@mixto/db";
import { validatePageWidgets, type WidgetRegistry } from "@mixto/widgets";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  max,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { numberedSlug } from "@/lib/page-editor/document";
import { calendarRuleNames, loadComparisonRules, versionNamesRule } from "./comparison-rules";
import { modelsReading, publishedDataModels } from "./data-models";
import type { DatasetUsageProvider } from "./datasets";
import { isUniqueViolation } from "./db-errors";
import { versionDeclaresModel, versionInUse } from "./page-models";
import {
  assembleReferences,
  checkPageOutline,
  type PageFacts,
  type PageReferenceProblem,
  widgetDataTasks,
} from "./page-references";
import type { ShapeRunner } from "./shape-runner";

/** Cap of each list: the pages of a workspace and the versions of a page. */
export const PAGE_LIST_LIMIT = 500;
export const PAGE_VERSION_LIST_LIMIT = 500;

export interface PageDeps {
  db: Database;
  /** The installed widget types. One that is not there does not let publish. */
  widgets: WidgetRegistry;
  /**
   * Who checks the data of the widgets: the thread group of the shapes (ADR 0177). Of it, pages
   * only use the check, which receives no rows.
   */
  reviewer: Pick<ShapeRunner, "review">;
}

export interface PageTarget {
  workspaceId: string;
  pageId: string;
}

/**
 * The request signal (ADR 0175): if whoever asks leaves, the check releases its slot in the thread
 * group and the call fails with `cancelled` without saving or publishing anything.
 */
export interface Cancellable {
  signal?: AbortSignal | undefined;
}

export interface PageVersionSummary {
  id: string;
  number: number;
  schemaVersion: number;
  note: string | null;
  author: { id: string; name: string } | null;
  createdAt: Date;
  published: boolean;
}

export interface PageSummary {
  id: string;
  name: string;
  slug: string;
  folder: string | null;
  /** The one it was given; without it, the common one. */
  icon?: PageIcon;
  published: { versionId: string; number: number } | null;
  /** The number of the last saved version. null for whoever does not edit pages. */
  latestNumber: number | null;
}

/** What a document is missing to be publishable, and the warnings that do not prevent it. */
export interface PageCheck {
  publishable: boolean;
  problems: readonly PageReferenceProblem[];
  warnings: readonly PageProblem[];
}

export type PageDocumentContent = Record<string, unknown>;

type PageRow = typeof page.$inferSelect;
type VersionRow = typeof pageVersion.$inferSelect;

const notFound = () => new AppError("not_found", "Page not found");
const versionNotFound = () => new AppError("not_found", "Page version not found");

function invalidField(field: string, problem: string): AppError {
  return new AppError("validation_failed", "The page is not valid", {
    details: { reason: "invalid_fields", problems: [{ field, problem }] },
  });
}

// ── Permissions and search ────────────────────────────────────────────────────────────────

/** Reads again whoever asks and checks their permission over pages. */
async function assertPage(
  db: DatabaseExecutor,
  actor: Actor,
  permission: "page.view" | "page.edit",
  workspaceId: string,
  pageId?: string,
): Promise<Actor> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, permission, {
    type: "page",
    workspaceId,
    ...(pageId === undefined ? {} : { id: pageId }),
  });
  if (current === null) throw new AppError("forbidden", `Not allowed: ${permission}`);
  return current;
}

const canEdit = (actor: Actor, workspaceId: string) =>
  can(actor, "page.edit", { type: "page", workspaceId });

/**
 * The datasets a version declares: what is saved in `page_version.dataset_ids`, the column through
 * which the engine lets a dataset run for whoever only sees the published page (ADR 0183).
 */
export function declaredDatasetIds(doc: Page): string[] {
  return [...new Set(Object.values(doc.datasets).map((d) => d.id.toLowerCase()))];
}

/**
 * Declaring a dataset on a page, or publishing a version that declares it, is giving its data to
 * whoever sees the page (ADR 0183, point 3). That is why it asks that whoever does it can read that
 * dataset today (`query.use` on it, the same the engine asks to run it): without this, someone with
 * `page.edit` and without `query.use` would read any published dataset by building a page that
 * declares it. `current` is whoever asks, just read from the database.
 */
function assertReadsDatasets(current: Actor, workspaceId: string, ids: readonly string[]): void {
  for (const id of ids) assertCan(current, "query.use", { type: "query", workspaceId, id });
}

const declaredModelIds = (doc: Page): string[] =>
  Object.values(doc.models).map((m) => m.id.toLowerCase());

/**
 * The same as with datasets, for what a page opens without declaring it by its id:
 * - A model (ADR 0246): declaring one is giving its figures to whoever sees the page, so whoever does
 *   it has to be able to read today each dataset of what is published.
 * - The calendar of a comparison rule (ADR 0312): naming the rule has it read for whoever sees the
 *   page.
 *
 * One that does not exist or is not published opens nothing: publishing the page rejects it.
 */
async function assertReadsReferences(
  db: DatabaseExecutor,
  current: Actor,
  workspaceId: string,
  doc: Page,
): Promise<void> {
  const models = await publishedDataModels(db, workspaceId, declaredModelIds(doc));
  for (const model of models.values()) {
    if (model) assertReadsDatasets(current, workspaceId, dataModelDatasetIds(model));
  }
  const rules = await loadComparisonRules(db, workspaceId, pageComparisonRuleNames(doc));
  for (const { alignment } of rules.values()) {
    if (alignment.kind === "calendar") {
      assertReadsDatasets(current, workspaceId, [alignment.datasetId.toLowerCase()]);
    }
  }
}

/**
 * The workspace page; a deleted one does not exist (ADR 0252). With `lock`, its row is left taken
 * until the end of the transaction.
 */
async function findRow(db: DatabaseExecutor, target: PageTarget, lock = false): Promise<PageRow> {
  if (!isUuid(target.pageId)) throw notFound();
  const where = and(
    eq(page.id, target.pageId),
    eq(page.workspaceId, target.workspaceId),
    isNull(page.deletedAt),
  );
  const [row] = lock
    ? await db.select().from(page).where(where).for("update")
    : await db.select().from(page).where(where);
  if (!row) throw notFound();
  return row;
}

async function versionRow(
  db: DatabaseExecutor,
  pageId: string,
  versionId: string,
): Promise<VersionRow> {
  if (!isUuid(versionId)) throw versionNotFound();
  const [row] = await db
    .select()
    .from(pageVersion)
    .where(and(eq(pageVersion.pageId, pageId), eq(pageVersion.id, versionId)));
  if (!row) throw versionNotFound();
  return row;
}

async function latestNumberOf(db: DatabaseExecutor, pageId: string): Promise<number> {
  const [row] = await db
    .select({ number: max(pageVersion.number) })
    .from(pageVersion)
    .where(eq(pageVersion.pageId, pageId));
  return row?.number ?? 0;
}

/** The saved document, in today's schema version. One newer than the app is rejected. */
function readDocument(raw: unknown): PageDocumentContent {
  return pageDocument.serialize(pageDocument.parse(raw).value);
}

// ── Sheet texts ─────────────────────────────────────────────────────────────────

/** Half a surrogate pair: it validates as text and Postgres does not save it. */
const LONE_SURROGATE = /\p{Surrogate}/u;

function cleanName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") throw invalidField("name", "required");
  if (trimmed.length > PAGE_TITLE_NAME_MAX_LENGTH) throw invalidField("name", "too_long");
  if (hasControlCharacters(trimmed) || LONE_SURROGATE.test(trimmed)) {
    throw invalidField("name", "invalid_characters");
  }
  return trimmed;
}

function cleanSlug(slug: string): string {
  if (slug.length > PAGE_SLUG_MAX_LENGTH) throw invalidField("slug", "too_long");
  if (!PAGE_SLUG_PATTERN.test(slug)) throw invalidField("slug", "invalid");
  return slug;
}

function cleanFolder(value: string | null | undefined): string | null {
  const folder = normalizeDatasetFolder(value ?? null);
  if (folder === undefined || (folder !== null && LONE_SURROGATE.test(folder))) {
    throw invalidField("folder", "invalid");
  }
  if (folder !== null && folder.length > PAGE_FOLDER_MAX_LENGTH) {
    throw invalidField("folder", "too_long");
  }
  return folder;
}

function cleanNote(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") return null;
  if (trimmed.length > PAGE_NOTE_MAX_LENGTH) throw invalidField("note", "too_long");
  if (trimmed.includes("\u0000") || LONE_SURROGATE.test(trimmed)) {
    throw invalidField("note", "invalid_characters");
  }
  return trimmed;
}

// ── Check a document ───────────────────────────────────────────────────────────────

/** What would be published in the place of what is published today (ADR 0358). */
export interface PublishedChange {
  readonly datasets?: ReadonlyMap<string, DatasetDefinition>;
  readonly models?: ReadonlyMap<string, DataModel>;
}

/**
 * Reads from the database what the page names. With `lock` (on publishing), it takes its comparison rules, its
 * models and then the datasets (calendars included) with `for share`, in id order: publishing or deleting one of them
 * takes its row with `for update`, so it waits for the publication to finish, and then it already sees it
 * among the uses.
 */
async function loadFacts(
  db: DatabaseExecutor,
  workspaceId: string,
  doc: Page,
  self: string | null,
  lock: boolean,
  change: PublishedChange = {},
): Promise<PageFacts> {
  const datasets = new Map<string, { published: DatasetDefinition | null }>();
  // First the rules: from them come the calendars, which are also datasets in use.
  const comparisonRules = await loadComparisonRules(
    db,
    workspaceId,
    pageComparisonRuleNames(doc),
    lock,
  );
  // Those of its models too: a column one of them loses takes what comes from it (ADR 0358).
  const published = await publishedDataModels(db, workspaceId, declaredModelIds(doc), lock);
  for (const [id, model] of change.models ?? []) if (published.has(id)) published.set(id, model);
  const datasetIds = [
    ...new Set([
      ...pageDatasetsInUse(doc, comparisonRules).map((id) => id.toLowerCase()),
      ...[...published.values()].flatMap((model) =>
        model === null ? [] : dataModelDatasetIds(model),
      ),
    ]),
  ];
  if (datasetIds.length > 0) {
    const query = db
      .select({ id: dataset.id, publishedVersionId: dataset.publishedVersionId })
      .from(dataset)
      .where(and(eq(dataset.workspaceId, workspaceId), inArray(dataset.id, datasetIds)))
      .orderBy(asc(dataset.id));
    const rows = lock ? await query.for("share") : await query;
    const versionIds = rows.flatMap((r) =>
      r.publishedVersionId === null ? [] : [r.publishedVersionId],
    );
    const versions =
      versionIds.length === 0
        ? []
        : await db
            .select({ id: datasetVersion.id, definition: datasetVersion.definition })
            .from(datasetVersion)
            .where(inArray(datasetVersion.id, versionIds));
    const definitions = new Map(versions.map((v) => [v.id, v.definition]));
    for (const row of rows) {
      const raw = definitions.get(row.publishedVersionId ?? "");
      datasets.set(row.id, {
        published:
          change.datasets?.get(row.id) ??
          (raw === undefined ? null : datasetDefinitionDocument.parse(raw).value),
      });
    }
  }

  const groupIds = new Set<string>();
  const pageIds = new Set<string>();
  for (const widget of doc.widgets) {
    for (const condition of widget.visibleWhen ?? []) {
      if (condition.kind === "group") {
        for (const id of condition.groups) groupIds.add(id.toLowerCase());
      }
    }
    for (const action of widget.interactions ?? []) {
      if (action.action === "open_page") pageIds.add(action.page.toLowerCase());
    }
  }
  const groups =
    groupIds.size === 0
      ? []
      : await db
          .select({ id: group.id })
          .from(group)
          .where(and(eq(group.workspaceId, workspaceId), inArray(group.id, [...groupIds])));
  const targets =
    pageIds.size === 0
      ? []
      : await db
          .select({ id: page.id, document: pageVersion.document })
          .from(page)
          .leftJoin(pageVersion, eq(pageVersion.id, page.publishedVersionId))
          .where(
            and(
              eq(page.workspaceId, workspaceId),
              isNull(page.deletedAt),
              inArray(page.id, [...pageIds]),
            ),
          );
  const pages = new Map(
    targets.map((t) => [
      t.id,
      {
        variables:
          t.document === null
            ? null
            : new Set(Object.keys(pageDocument.parse(t.document).value.variables)),
      },
    ]),
  );
  // A page that navigates to itself passes values to the variables of the document being checked.
  if (self !== null && pageIds.has(self)) {
    pages.set(self, { variables: new Set(Object.keys(doc.variables)) });
  }
  const [settings] = await db
    .select({
      locale: workspace.locale,
      timezone: workspace.timezone,
      currency: workspace.currency,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (settings === undefined) throw new AppError("not_found", "The workspace does not exist");
  const definitions = new Map(
    [...datasets].flatMap(([id, one]) => (one.published ? [[id, one.published] as const] : [])),
  );
  const models = new Map(
    [...published].map(([id, model]) => [
      id,
      {
        published: model,
        ...(model === null
          ? {}
          : { losses: dataModelLosses(model, definitions, settings.currency) }),
      },
    ]),
  );
  return {
    datasets,
    models,
    groups: new Set(groups.map((g) => g.id)),
    pages,
    comparisonRules,
    settings,
  };
}

/** The ids the document writes may come in uppercase; the database gives them in lowercase. */
function lowerIds(doc: Page): Page {
  return {
    ...doc,
    datasets: Object.fromEntries(
      Object.entries(doc.datasets).map(([alias, d]) => [alias, { id: d.id.toLowerCase() }]),
    ),
    models: Object.fromEntries(
      Object.entries(doc.models).map(([alias, m]) => [alias, { id: m.id.toLowerCase() }]),
    ),
    widgets: doc.widgets.map((w) => ({
      ...w,
      ...(w.visibleWhen
        ? {
            visibleWhen: w.visibleWhen.map((c) =>
              c.kind === "group" ? { ...c, groups: c.groups.map((g) => g.toLowerCase()) } : c,
            ),
          }
        : {}),
      ...(w.interactions
        ? {
            interactions: w.interactions.map((a) =>
              a.action === "open_page" ? { ...a, page: a.page.toLowerCase() } : a,
            ),
          }
        : {}),
    })),
  };
}

type Invalid = { valid: false; problems: readonly PageProblem[] };
type Review = Invalid | ({ valid: true } & Reviewed);
interface Reviewed {
  doc: Page;
  /** What was read from the database to check: publishing checks it stays the same. */
  facts: PageFacts;
  check: PageCheck;
}

/**
 * `validatePage`, the widget types (`validatePageWidgets`) and the references, together. It reads
 * the database without locks and waits for a thread (ADR 0177): it is called outside any
 * transaction.
 */
/**
 * How each operation checks. `saving`: creating and saving do not refuse if the thread group has no
 * slot or the thread does not start (ADR 0159, point 2): they leave `review_incomplete` and save,
 * and publishing demands the full check. Validating and publishing answer the group's error.
 */
interface ReviewMode extends Cancellable {
  saving: boolean;
}

async function review(
  deps: PageDeps,
  actor: Actor,
  workspaceId: string,
  raw: unknown,
  self: string | null,
  mode: ReviewMode,
): Promise<Review> {
  const base = validatePage(raw);
  if (!base.ok) return { valid: false, problems: base.problems };
  const widgets = validatePageWidgets(raw, deps.widgets);
  const doc = lowerIds(base.page);
  const facts = await loadFacts(deps.db, workspaceId, doc, self, false);
  // First on the document as it arrived, so the paths are its own. If it is fine and some widget is
  // converted, the converted page is also looked at, which is the one that is going to be drawn.
  let references = await referencesOf(deps, actor, doc, facts, mode);
  if (references.length === 0 && widgets.ok && widgets.upgradedWidgets.length > 0) {
    references = await referencesOf(deps, actor, lowerIds(widgets.page), facts, mode);
  }
  const problems = finishProblems([...(widgets.ok ? [] : widgets.problems), ...references]);
  return {
    valid: true,
    doc,
    facts,
    check: { publishable: problems.length === 0, problems, warnings: base.warnings },
  };
}

/**
 * What the thread group answers when it cannot check now: it has no slot (`rate_limited`, with the
 * group's reason) or the thread does not start or crashes (`shape_worker_failed`). It is not a
 * document error: on saving it is left as `review_incomplete`.
 */
function unavailableCause(error: unknown): string | null {
  if (!isAppError(error)) return null;
  const reason = typeof error.details.reason === "string" ? error.details.reason : null;
  if (error.code === "rate_limited") return reason ?? "rate_limited";
  if (error.code === "internal" && reason === "shape_worker_failed") return reason;
  return null;
}

/**
 * The references of a page. The data of its widgets are checked in the thread group of the shapes,
 * shared out per person: the process keeps serving meanwhile. If the check does not finish, the
 * page cannot be published.
 */
async function referencesOf(
  deps: PageDeps,
  actor: Actor,
  doc: Page,
  facts: PageFacts,
  { signal, saving }: ReviewMode,
): Promise<PageReferenceProblem[]> {
  const outline = checkPageOutline(doc, facts);
  const tasks = widgetDataTasks(doc, deps.widgets);
  if (tasks.length === 0) return assembleReferences(outline, new Map());
  const incomplete = (params: PageReferenceProblem["params"]) => [
    ...assembleReferences(outline, new Map()),
    { path: "/widgets", reason: "review_incomplete", params },
  ];
  let reviewed: Awaited<ReturnType<PageDeps["reviewer"]["review"]>>;
  try {
    reviewed = await deps.reviewer.review(
      { kind: "review", page: doc, facts, widgets: tasks },
      actor.userId,
      signal,
    );
  } catch (error) {
    // A cut by whoever asks (`cancelled`) is not lack of a slot: it goes its way and does not save.
    const cause = unavailableCause(error);
    if (!saving || cause === null) throw error;
    return incomplete({ limit: "unavailable", cause });
  }
  if (reviewed.ok) return assembleReferences(outline, reviewed.widgets);
  const { limit, max } = reviewed;
  return incomplete({ limit, max });
}

const invalidDocument = (problems: readonly PageProblem[]) =>
  new AppError("validation_failed", "The page document is not valid", {
    details: { reason: "invalid_page", problems },
  });

function assertValid(result: Review): asserts result is Extract<Review, { valid: true }> {
  if (!result.valid) throw invalidDocument(result.problems);
}

/** Checks a document without saving it. */
export async function validatePageDraft(
  deps: PageDeps,
  actor: Actor,
  input: { workspaceId: string; pageId?: string; document: unknown } & Cancellable,
): Promise<PageCheck & { valid: boolean }> {
  await assertPage(deps.db, actor, "page.edit", input.workspaceId, input.pageId);
  if (input.pageId !== undefined) {
    await findRow(deps.db, { workspaceId: input.workspaceId, pageId: input.pageId });
  }
  const result = await review(
    deps,
    actor,
    input.workspaceId,
    input.document,
    input.pageId?.toLowerCase() ?? null,
    { signal: input.signal, saving: false },
  );
  return result.valid
    ? { valid: true, ...result.check }
    : { valid: false, publishable: false, problems: result.problems, warnings: [] };
}

/**
 * A document the browser sends to see it drawn, before saving it (ADR 0329). It goes through the
 * same door as saving it: `page.edit`, a valid document, and being able to read today everything it
 * declares. Whoever passes could save it and ask for the data of that version; whoever does not,
 * gets here no more than there.
 */
export async function openPageDraft(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget,
  document: unknown,
): Promise<PageDocumentContent> {
  const current = await assertPage(deps.db, actor, "page.edit", target.workspaceId, target.pageId);
  await findRow(deps.db, target);
  const base = validatePage(document);
  if (!base.ok) throw invalidDocument(base.problems);
  const page = lowerIds(base.page);
  assertReadsDatasets(current, target.workspaceId, declaredDatasetIds(page));
  await assertReadsReferences(deps.db, current, target.workspaceId, page);
  // As it would be saved: what is drawn is what would be left.
  return pageDocument.serialize(page);
}

// ── Read ───────────────────────────────────────────────────────────────────────────────

async function summaries(
  db: DatabaseExecutor,
  rows: readonly PageRow[],
  editor: boolean,
): Promise<PageSummary[]> {
  if (rows.length === 0) return [];
  const publishedIds = rows.flatMap((r) =>
    r.publishedVersionId === null ? [] : [r.publishedVersionId],
  );
  const published = new Map(
    publishedIds.length === 0
      ? []
      : (
          await db
            .select({ id: pageVersion.id, number: pageVersion.number })
            .from(pageVersion)
            .where(inArray(pageVersion.id, publishedIds))
        ).map((v) => [v.id, v.number]),
  );
  const latest = new Map(
    !editor
      ? []
      : (
          await db
            .select({ pageId: pageVersion.pageId, number: max(pageVersion.number) })
            .from(pageVersion)
            .where(
              inArray(
                pageVersion.pageId,
                rows.map((r) => r.id),
              ),
            )
            .groupBy(pageVersion.pageId)
        ).map((v) => [v.pageId, v.number]),
  );
  return rows.map((r) => {
    const number = published.get(r.publishedVersionId ?? "");
    return {
      id: r.id,
      name: r.name,
      slug: r.slug,
      folder: r.folder,
      ...withIcon(r.icon),
      published:
        r.publishedVersionId === null || number === undefined
          ? null
          : { versionId: r.publishedVersionId, number },
      latestNumber: latest.get(r.id) ?? null,
    };
  });
}

function withIcon(stored: string | null): { icon?: PageIcon } {
  const icon = pageIconOf(stored);
  return icon === undefined ? {} : { icon };
}

/** The pages the person sees, in the order of the list. */
function pageRows(db: DatabaseExecutor, workspaceId: string, editor: boolean) {
  return db
    .select()
    .from(page)
    .where(
      and(
        eq(page.workspaceId, workspaceId),
        isNull(page.deletedAt),
        editor ? undefined : isNotNull(page.publishedVersionId),
      ),
    )
    .orderBy(asc(sql`coalesce(lower(${page.folder}), '')`), asc(sql`lower(${page.name})`), page.id);
}

/** The workspace pages. Whoever does not edit pages sees only the published ones. */
export async function listPages(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<PageSummary[]> {
  const current = await assertPage(deps.db, actor, "page.view", workspaceId);
  const editor = canEdit(current, workspaceId);
  const rows = await pageRows(deps.db, workspaceId, editor).limit(PAGE_LIST_LIMIT);
  return summaries(deps.db, rows, editor);
}

/**
 * Searches among all the pages the person sees, by their name and their folder. The cap is applied
 * after searching, and `total` counts all that match.
 */
export async function findPages(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  workspaceId: string,
  wanted: { matches: (texts: readonly (string | null)[]) => boolean; limit: number },
): Promise<{ pages: PageSummary[]; total: number }> {
  const current = await assertPage(deps.db, actor, "page.view", workspaceId);
  const editor = canEdit(current, workspaceId);
  const all = await pageRows(deps.db, workspaceId, editor);
  const found = all.filter((p) => wanted.matches([p.name, p.folder]));
  const pages = await summaries(deps.db, found.slice(0, wanted.limit), editor);
  return { pages, total: found.length };
}

/**
 * A page with its published document. For whoever does not edit pages, an unpublished one does not
 * exist. Everything comes from a single snapshot of the database: the sheet and the document are
 * from the same publication.
 */
export async function getPage(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  target: PageTarget,
): Promise<PageSummary & { document: PageDocumentContent | null }> {
  const current = await assertPage(deps.db, actor, "page.view", target.workspaceId, target.pageId);
  const editor = canEdit(current, target.workspaceId);
  return deps.db.transaction(
    async (tx) => {
      const row = await findRow(tx, target);
      if (row.publishedVersionId === null && !editor) throw notFound();
      const [summary] = await summaries(tx, [row], editor);
      if (!summary) throw notFound();
      const document =
        row.publishedVersionId === null
          ? null
          : readDocument((await versionRow(tx, row.id, row.publishedVersionId)).document);
      return { ...summary, document };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

async function versionSummaries(
  db: DatabaseExecutor,
  rows: readonly Omit<VersionRow, "document" | "datasetIds">[],
  publishedVersionId: string | null,
): Promise<PageVersionSummary[]> {
  const ids = [...new Set(rows.flatMap((r) => (r.authorId === null ? [] : [r.authorId])))];
  const authors = new Map(
    ids.length === 0
      ? []
      : (
          await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids))
        ).map((a) => [a.id, a]),
  );
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    schemaVersion: r.schemaVersion,
    note: r.note,
    author: authors.get(r.authorId ?? "") ?? null,
    createdAt: r.createdAt,
    published: r.id === publishedVersionId,
  }));
}

async function versionSummary(
  db: DatabaseExecutor,
  row: VersionRow,
  publishedVersionId: string | null,
): Promise<PageVersionSummary> {
  const [summary] = await versionSummaries(db, [row], publishedVersionId);
  if (!summary) throw versionNotFound();
  return summary;
}

/** The versions of a page, from the newest to the oldest, up to the cap of the list. */
export async function listPageVersions(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  target: PageTarget,
): Promise<PageVersionSummary[]> {
  await assertPage(deps.db, actor, "page.edit", target.workspaceId, target.pageId);
  const row = await findRow(deps.db, target);
  const rows = await deps.db
    .select({
      id: pageVersion.id,
      workspaceId: pageVersion.workspaceId,
      pageId: pageVersion.pageId,
      number: pageVersion.number,
      schemaVersion: pageVersion.schemaVersion,
      authorId: pageVersion.authorId,
      note: pageVersion.note,
      createdAt: pageVersion.createdAt,
    })
    .from(pageVersion)
    .where(eq(pageVersion.pageId, row.id))
    .orderBy(desc(pageVersion.number))
    .limit(PAGE_VERSION_LIST_LIMIT);
  return versionSummaries(deps.db, rows, row.publishedVersionId);
}

export async function getPageVersion(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  target: PageTarget & { versionId: string },
): Promise<PageVersionSummary & { document: PageDocumentContent }> {
  await assertPage(deps.db, actor, "page.edit", target.workspaceId, target.pageId);
  const row = await findRow(deps.db, target);
  const version = await versionRow(deps.db, row.id, target.versionId);
  return {
    ...(await versionSummary(deps.db, version, row.publishedVersionId)),
    document: readDocument(version.document),
  };
}

// ── Save ────────────────────────────────────────────────────────────────────────────

async function insertVersion(
  tx: DatabaseExecutor,
  actor: Actor,
  row: PageRow,
  number: number,
  raw: unknown,
  doc: Page,
  note: string | null,
): Promise<VersionRow> {
  // The document is saved as it arrived, in its schema version; it is converted on reading it. It
  // already passed `validatePage`: it is an object with its `schemaVersion`.
  const document = raw as PageDocumentContent;
  const [version] = await tx
    .insert(pageVersion)
    .values({
      workspaceId: row.workspaceId,
      pageId: row.id,
      number,
      schemaVersion: Number(document.schemaVersion),
      document,
      datasetIds: declaredDatasetIds(doc),
      authorId: actor.userId,
      note,
    })
    .returning();
  if (!version) throw new AppError("internal", "The version was not saved");
  return version;
}

export interface NewPage extends Cancellable {
  workspaceId: string;
  name: string;
  slug: string;
  folder?: string | null | undefined;
  icon?: PageIcon | null | undefined;
  document: unknown;
  note?: string | null | undefined;
}

export interface SavedPageVersion {
  version: PageVersionSummary;
  check: PageCheck;
}

/**
 * The first address not used by a live page of the workspace: `base`, or `base` with a number. It
 * reserves nothing: whoever saves with it can still find it taken.
 */
export async function freePageSlug(
  db: DatabaseExecutor,
  workspaceId: string,
  base: string,
): Promise<string> {
  const live = await db
    .select({ slug: page.slug })
    .from(page)
    .where(and(eq(page.workspaceId, workspaceId), isNull(page.deletedAt)));
  const taken = new Set(live.map((each) => each.slug));
  let slug = base;
  for (let n = 2; taken.has(slug); n += 1) slug = numberedSlug(base, n);
  return slug;
}

/** Creates a page with its first version, unpublished. */
export async function createPage(
  deps: PageDeps,
  actor: Actor,
  input: NewPage,
): Promise<SavedPageVersion & { page: PageSummary }> {
  const name = cleanName(input.name);
  const slug = cleanSlug(input.slug);
  const folder = cleanFolder(input.folder);
  const note = cleanNote(input.note);
  await assertPage(deps.db, actor, "page.edit", input.workspaceId);
  // Before the transaction: the check waits for a thread. What it says is a warning (a page with
  // broken references is saved); publishing checks again.
  const result = await review(deps, actor, input.workspaceId, input.document, null, {
    signal: input.signal,
    saving: true,
  });
  assertValid(result);
  try {
    return await deps.db.transaction(async (tx) => {
      const current = await assertPage(tx, actor, "page.edit", input.workspaceId);
      // Declaring a dataset is giving its data to whoever sees the page (ADR 0183, point 3).
      assertReadsDatasets(current, input.workspaceId, declaredDatasetIds(result.doc));
      await assertReadsReferences(tx, current, input.workspaceId, result.doc);
      const [row] = await tx
        .insert(page)
        .values({
          workspaceId: input.workspaceId,
          name,
          slug,
          folder,
          icon: input.icon ?? null,
          createdBy: actor.userId,
        })
        .returning();
      if (!row) throw new AppError("internal", "The page was not saved");
      const version = await insertVersion(tx, actor, row, 1, input.document, result.doc, note);
      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: actor.userId,
        action: "page.created",
        entityType: "page",
        entityId: row.id,
        after: { name, slug, folder, versionId: version.id },
      });
      return {
        page: {
          id: row.id,
          name,
          slug,
          folder,
          ...withIcon(row.icon),
          published: null,
          latestNumber: 1,
        },
        version: await versionSummary(tx, version, null),
        check: result.check,
      };
    });
  } catch (error) {
    if (isUniqueViolation(error, "page_workspace_slug_unique")) {
      throw new AppError("conflict", "Another page already uses that address", {
        details: { reason: "slug_taken" },
      });
    }
    throw error;
  }
}

export interface PageVersionInput extends PageTarget, Cancellable {
  document: unknown;
  note?: string | null | undefined;
  /**
   * The number of the last version whoever saves saw. If there is already a newer one, it is
   * rejected.
   */
  baseNumber: number;
}

/** That nobody has saved after the version whoever saves saw. Returns the last one. */
async function assertBase(db: DatabaseExecutor, pageId: string, base: number): Promise<number> {
  const latest = await latestNumberOf(db, pageId);
  if (base !== latest) {
    throw new AppError("conflict", "The page changed since it was loaded", {
      details: { reason: "stale_page", latestNumber: latest },
    });
  }
  return latest;
}

/** Saves a new version. It does not change what is published. */
export async function savePageVersion(
  deps: PageDeps,
  actor: Actor,
  input: PageVersionInput,
): Promise<SavedPageVersion> {
  const note = cleanNote(input.note);
  await assertPage(deps.db, actor, "page.edit", input.workspaceId, input.pageId);
  const before = await findRow(deps.db, input);
  // Before occupying a thread; with the lock it is looked at again.
  await assertBase(deps.db, before.id, input.baseNumber);
  // Outside the transaction, as on creating: what it says is a warning.
  const result = await review(deps, actor, before.workspaceId, input.document, before.id, {
    signal: input.signal,
    saving: true,
  });
  return deps.db.transaction(async (tx) => {
    const current = await assertPage(tx, actor, "page.edit", input.workspaceId, input.pageId);
    // The page lock orders the version numbers and the publications.
    const row = await findRow(tx, input, true);
    const latest = await assertBase(tx, row.id, input.baseNumber);
    assertValid(result);
    assertReadsDatasets(current, row.workspaceId, declaredDatasetIds(result.doc));
    await assertReadsReferences(tx, current, row.workspaceId, result.doc);
    const version = await insertVersion(
      tx,
      actor,
      row,
      latest + 1,
      input.document,
      result.doc,
      note,
    );
    await tx.update(page).set({ updatedAt: new Date() }).where(eq(page.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "page.version_saved",
      entityType: "page",
      entityId: row.id,
      after: { versionId: version.id, number: version.number, note },
    });
    return {
      version: await versionSummary(tx, version, row.publishedVersionId),
      check: result.check,
    };
  });
}

// ── Change the sheet ───────────────────────────────────────────────────────────────────

export interface PageRename extends PageTarget, Cancellable {
  name: string;
  folder?: string | null | undefined;
  /** `null` takes it away; without it, it stays as it is. */
  icon?: PageIcon | null | undefined;
  /** What whoever asks was seeing: their list may be from a while ago. */
  from: { name: string; folder: string | null };
}

/**
 * Changes the name, the folder and the icon; not the address, which is what others have saved. The title that
 * is drawn belongs to the document and is born the same as the name: if nobody changed it, it
 * follows it with a new version, which like any version is seen only on publishing it (ADR 0252).
 */
export async function renamePage(
  deps: PageDeps,
  actor: Actor,
  input: PageRename,
): Promise<{ retitled: boolean }> {
  const name = cleanName(input.name);
  const folder = cleanFolder(input.folder);
  await assertPage(deps.db, actor, "page.edit", input.workspaceId, input.pageId);
  const before = await findRow(deps.db, input);
  const base = await latestNumberOf(deps.db, before.id);
  const [latest] = await deps.db
    .select({ document: pageVersion.document })
    .from(pageVersion)
    .where(and(eq(pageVersion.pageId, before.id), eq(pageVersion.number, base)));
  const stored = latest?.document as Record<string, unknown> | undefined;
  const document =
    name !== before.name && stored?.title === before.name ? { ...stored, title: name } : null;
  // Outside the transaction, as on saving: the check waits for a thread.
  const result =
    document === null
      ? null
      : await review(deps, actor, before.workspaceId, document, before.id, {
          signal: input.signal,
          saving: true,
        });
  return deps.db.transaction(async (tx) => {
    const current = await assertPage(tx, actor, "page.edit", input.workspaceId, input.pageId);
    const row = await findRow(tx, input, true);
    const icon = input.icon === undefined ? row.icon : input.icon;
    if (row.name === name && row.folder === folder && row.icon === icon) {
      return { retitled: false };
    }
    // Whoever asks changes what they were seeing, and what was checked came from `before`: if
    // another person changed something since then, it is rejected instead of undoing their change.
    const { from } = input;
    if (row.name !== from.name || row.folder !== from.folder || row.name !== before.name) {
      throw new AppError("conflict", "The page changed since it was loaded", {
        details: { reason: "stale_page" },
      });
    }
    let versionId: string | undefined;
    if (document !== null && result !== null) {
      await assertBase(tx, row.id, base);
      assertValid(result);
      // Every new version asks the same for its datasets (ADR 0183, point 3).
      assertReadsDatasets(current, row.workspaceId, declaredDatasetIds(result.doc));
      await assertReadsReferences(tx, current, row.workspaceId, result.doc);
      versionId = (await insertVersion(tx, actor, row, base + 1, document, result.doc, null)).id;
    }
    await tx
      .update(page)
      .set({ name, folder, icon, updatedAt: new Date() })
      .where(eq(page.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "page.renamed",
      entityType: "page",
      entityId: row.id,
      before: {
        name: row.name,
        folder: row.folder,
        ...(icon === row.icon ? {} : { icon: row.icon }),
      },
      after: {
        name,
        folder,
        ...(icon === row.icon ? {} : { icon }),
        ...(versionId === undefined ? {} : { versionId }),
      },
    });
    return { retitled: versionId !== undefined };
  });
}

// ── Delete and restore ─────────────────────────────────────────────────────────────────

/**
 * Deleting marks the page and removes nothing: its versions, what is published and what each person
 * remembered stay to restore it. From then on it does not open, gives no data or appears in lists
 * (ADR 0252).
 */
export async function deletePage(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  target: PageTarget,
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await assertPage(tx, actor, "page.edit", target.workspaceId, target.pageId);
    const row = await findRow(tx, target, true);
    const now = new Date();
    await tx.update(page).set({ deletedAt: now, updatedAt: now }).where(eq(page.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "page.deleted",
      entityType: "page",
      entityId: row.id,
      before: {
        name: row.name,
        slug: row.slug,
        folder: row.folder,
        publishedVersionId: row.publishedVersionId,
      },
    });
  });
}

/** How many times an address is looked for again if a new page takes it just before. */
const RESTORE_ATTEMPTS = 3;

/**
 * Brings back a deleted page as it was. If another took its address, it comes back with a number at
 * the end. Showing what is published again is giving its data to whoever sees it, so it asks the
 * same as publishing (ADR 0183, point 3). Restoring one that is not deleted does nothing.
 */
export async function restorePage(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  target: PageTarget,
): Promise<{ slug: string }> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await deps.db.transaction((tx) => restoreRow(tx, actor, target));
    } catch (error) {
      const taken = isUniqueViolation(error, "page_workspace_slug_unique");
      if (!taken || attempt === RESTORE_ATTEMPTS) throw error;
    }
  }
}

async function restoreRow(
  tx: Parameters<Parameters<PageDeps["db"]["transaction"]>[0]>[0],
  actor: Actor,
  target: PageTarget,
): Promise<{ slug: string }> {
  const current = await assertPage(tx, actor, "page.edit", target.workspaceId, target.pageId);
  if (!isUuid(target.pageId)) throw notFound();
  // The restores of a workspace go one at a time: several at once would choose the same free
  // address. `no key update` does not disturb whoever inserts workspace rows, like pages or audit.
  await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.id, target.workspaceId))
    .for("no key update");
  const [row] = await tx
    .select()
    .from(page)
    .where(and(eq(page.id, target.pageId), eq(page.workspaceId, target.workspaceId)))
    .for("update");
  if (!row) throw notFound();
  if (row.deletedAt === null) return { slug: row.slug };
  if (row.publishedVersionId !== null) {
    const published = await versionRow(tx, row.id, row.publishedVersionId);
    assertReadsDatasets(current, row.workspaceId, published.datasetIds);
    const { value } = pageDocument.parse(published.document);
    await assertReadsReferences(tx, current, row.workspaceId, value);
  }
  const slug = await freePageSlug(tx, row.workspaceId, row.slug);
  await tx
    .update(page)
    .set({ deletedAt: null, slug, updatedAt: new Date() })
    .where(eq(page.id, row.id));
  await recordAudit(tx, {
    workspaceId: row.workspaceId,
    actorId: actor.userId,
    action: "page.restored",
    entityType: "page",
    entityId: row.id,
    after: { name: row.name, slug, folder: row.folder },
  });
  return { slug };
}

export interface DeletedPage {
  id: string;
  name: string;
}

/** The deleted pages, from the most recent to the oldest: only for whoever can restore them. */
export async function listDeletedPages(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<DeletedPage[]> {
  await assertPage(deps.db, actor, "page.edit", workspaceId);
  return deps.db
    .select({ id: page.id, name: page.name })
    .from(page)
    .where(and(eq(page.workspaceId, workspaceId), isNotNull(page.deletedAt)))
    .orderBy(desc(page.deletedAt), page.id)
    .limit(PAGE_LIST_LIMIT);
}

// ── Publish and go back ──────────────────────────────────────────────────────────────────

/**
 * How many times it is checked again if what the page names changes while it is being checked. Past
 * them, the publication is rejected with `page_references_changed` and nothing changes.
 */
export const PUBLISH_REVIEW_ATTEMPTS = 3;

/** The check of the version to be published, or `null` if it is already the published one. */
async function reviewToPublish(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget & { versionId: string } & Cancellable,
): Promise<Review | null> {
  await assertPage(deps.db, actor, "page.edit", target.workspaceId, target.pageId);
  const row = await findRow(deps.db, target);
  const version = await versionRow(deps.db, row.id, target.versionId);
  if (row.publishedVersionId === version.id) return null;
  return review(deps, actor, row.workspaceId, version.document, row.id, {
    signal: target.signal,
    saving: false,
  });
}

/**
 * Publishes a version: from now on it is the one whoever can see the page sees. Publishing one older
 * than the current one is going back to it, and is noted that way. Both check the references against
 * what there is today. Publishing the one already published does nothing.
 *
 * The check waits for a thread, so it runs without a transaction or locks. Afterwards, with the
 * page, its rules and its datasets taken, what the page names is read again: it is only published if
 * it is exactly what was checked (the version does not change and the widget types are those of the
 * process). If it changed, it is checked again.
 */
export async function publishPageVersion(
  deps: PageDeps,
  actor: Actor,
  target: PublishTarget & Cancellable,
): Promise<PageVersionSummary> {
  for (let attempt = 0; attempt < PUBLISH_REVIEW_ATTEMPTS; attempt += 1) {
    const reviewed = await reviewToPublish(deps, actor, target);
    const published = await deps.db.transaction((tx) =>
      publishReviewed(tx, actor, target, reviewed),
    );
    if (published !== null) return published;
  }
  throw new AppError("conflict", "What the page uses kept changing while it was reviewed", {
    details: { reason: "page_references_changed" },
  });
}

export type PublishTarget = PageTarget & {
  versionId: string;
  /**
   * The last version whoever publishes what they have in sight saw. If there is already a newer
   * one, it is rejected. Without it the requested version is published: going back to an old one is
   * that (ADR 0236).
   */
  baseNumber?: number | undefined;
};

/** Publishes with what was checked, or returns `null` if it has to be checked again. */
async function publishReviewed(
  tx: DatabaseExecutor,
  actor: Actor,
  target: PublishTarget,
  reviewed: Review | null,
): Promise<PageVersionSummary | null> {
  const current = await assertPage(tx, actor, "page.edit", target.workspaceId, target.pageId);
  const row = await findRow(tx, target, true);
  const version = await versionRow(tx, row.id, target.versionId);
  // With the lock taken: nobody can save between this look and the publication.
  if (target.baseNumber !== undefined) await assertBase(tx, row.id, target.baseNumber);
  if (row.publishedVersionId === version.id) return versionSummary(tx, version, version.id);
  // The column the engine reads, as it was left saved: whoever publishes (also on going back to an
  // old version) has to be able to read each dataset that version opens to whoever sees it (ADR
  // 0183, point 3). With the page lock taken and whoever asks just read.
  assertReadsDatasets(current, row.workspaceId, version.datasetIds);
  await assertReadsReferences(
    tx,
    current,
    row.workspaceId,
    pageDocument.parse(version.document).value,
  );
  // It was the published one when it was looked at and no longer is: it remains to be checked.
  if (reviewed === null) return null;
  assertValid(reviewed);
  const facts = await loadFacts(tx, row.workspaceId, reviewed.doc, row.id, true);
  if (!isDeepStrictEqual(facts, reviewed.facts)) return null;
  if (!reviewed.check.publishable) {
    throw new AppError("validation_failed", "The page has broken references", {
      details: { reason: "page_not_publishable", problems: reviewed.check.problems },
    });
  }
  const previous =
    row.publishedVersionId === null ? null : await versionRow(tx, row.id, row.publishedVersionId);
  await tx.update(page).set({ publishedVersionId: version.id }).where(eq(page.id, row.id));
  await recordAudit(tx, {
    workspaceId: row.workspaceId,
    actorId: actor.userId,
    action: "page.published",
    entityType: "page",
    entityId: row.id,
    before: previous ? { id: previous.id, number: previous.number } : null,
    after: {
      versionId: version.id,
      number: version.number,
      // It goes back to a version older than the one that was published.
      rollback: previous !== null && version.number < previous.number,
    },
  });
  return versionSummary(tx, version, version.id);
}

// ── What a publication breaks ─────────────────────────────────────────────────────────

/** How many pages are looked at before publishing what they read. The rest are said not to be. */
export const IMPACT_MAX_PAGES = 200;

/** A page that stops showing something, by widget. Without a name if whoever asks cannot see it. */
export interface BrokenPage {
  readonly id: string;
  readonly name: string;
  /** Empty: what stops working is in no widget (the starting value of a variable). */
  readonly widgets: readonly {
    /** Its place in the document. */
    readonly index: number;
    readonly title: string | null;
    readonly type: string;
    /** What it would no longer find, by the name each one is known by. */
    readonly missing: readonly string[];
  }[];
}

/**
 * The pages that work today and would not with `change` published: each one is checked twice, with
 * what there is and with what there would be, by the same check that decides whether a page can be
 * published. What was already broken is not blamed on the change. It looks at what people see, the
 * published version, or at the last one of a page that has none.
 *
 * `complete: false`: not all could be looked at, by their number or because the thread group has no
 * room now.
 */
export async function pagesBrokenBy(
  deps: PageDeps,
  actor: Actor,
  workspaceId: string,
  change: PublishedChange,
  { signal }: Cancellable = {},
): Promise<{ pages: BrokenPage[]; complete: boolean }> {
  const datasetIds = [...(change.datasets?.keys() ?? [])];
  const uses: SQL[] = [...(change.models?.keys() ?? [])].map(versionDeclaresModel);
  for (const id of datasetIds) {
    uses.push(sql`${pageVersion.datasetIds} @> array[${id}]::uuid[]`);
    for (const model of await modelsReading(deps.db, workspaceId, id)) {
      uses.push(versionDeclaresModel(model.id));
    }
    const rules = await calendarRuleNames(deps.db, workspaceId, id);
    if (rules.length > 0) uses.push(versionNamesRule(rules.map((rule) => rule.name)));
  }
  if (uses.length === 0) return { pages: [], complete: true };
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
      and(eq(page.workspaceId, workspaceId), isNull(page.deletedAt), versionInUse(), or(...uses)),
    )
    // Those people see go first: with too many, they are the ones that have to be looked at.
    .orderBy(sql`${page.publishedVersionId} is null`, asc(page.name), asc(page.id))
    .limit(IMPACT_MAX_PAGES + 1);
  const resource = { type: "page", workspaceId } as const;
  const edits = can(actor, "page.edit", resource);
  const views = can(actor, "page.view", resource);
  const pages: BrokenPage[] = [];
  let complete = rows.length <= IMPACT_MAX_PAGES;
  for (const row of rows.slice(0, IMPACT_MAX_PAGES)) {
    const read = validatePage(row.document);
    if (!read.ok) continue;
    const doc = lowerIds(read.page);
    const today = await loadFacts(deps.db, workspaceId, doc, row.id, false);
    const then = await loadFacts(deps.db, workspaceId, doc, row.id, false, change);
    if (isDeepStrictEqual(today, then)) continue;
    let broken: PageReferenceProblem[];
    try {
      const mode = { signal, saving: false };
      broken = await referencesOf(deps, actor, doc, then, mode);
      // Most pages have nothing after the change, and those are not looked at a second time.
      if (broken.length === 0) continue;
      const known = new Set(
        (await referencesOf(deps, actor, doc, today, mode)).map((one) => JSON.stringify(one)),
      );
      broken = broken.filter((one) => !known.has(JSON.stringify(one)));
    } catch (error) {
      if (unavailableCause(error) === null) throw error;
      complete = false;
      break;
    }
    if (broken.some((one) => one.reason === "review_incomplete")) complete = false;
    broken = broken.filter((one) => one.reason !== "review_incomplete");
    if (broken.length === 0) continue;
    const visible = edits || (views && row.published !== null);
    pages.push(
      visible
        ? { id: row.id, name: row.name, widgets: brokenWidgets(doc, broken) }
        : { id: "", name: "", widgets: [] },
    );
  }
  return { pages, complete };
}

/** The problems of a page by the widget they are in; those of a variable are in none. */
function brokenWidgets(
  doc: Page,
  problems: readonly PageReferenceProblem[],
): BrokenPage["widgets"][number][] {
  const missing = new Map<number, Set<string>>();
  for (const { path, params, reason } of problems) {
    const [, section, at] = path.split("/");
    if (section !== "widgets" || at === undefined) continue;
    const names = missing.get(Number(at)) ?? new Set();
    // The rule is still there: what it lacks is the column of its calendar.
    const name = reason === "broken_comparison_calendar" ? params.column : params.name;
    if (typeof name === "string") names.add(name);
    missing.set(Number(at), names);
  }
  return [...missing].flatMap(([index, names]) => {
    const widget = doc.widgets[index];
    if (widget === undefined) return [];
    const { title, type } = widget;
    return [{ index, title: title ?? null, type, missing: [...names] }];
  });
}

// ── Where a dataset is used ────────────────────────────────────────────────────────────

/**
 * The pages whose published version or last version declare the dataset, or name a comparison rule
 * that reads it as a calendar. Old versions do not count: nobody sees them, and going back to one
 * checks it again. Each use carries name and id only if whoever asks can see where it comes from:
 * what is published asks for `page.view`; what is only in the last version, `page.edit`. Without
 * that they know there is a use (deleting still asks to confirm).
 */
export const pageDatasetUsages: DatasetUsageProvider = async (db, target) => {
  const latest = sql`${pageVersion.number} = (select max(v.number) from page_version v where v.page_id = ${page.id})`;
  const declares = sql`${pageVersion.datasetIds} @> array[${target.datasetId.toLowerCase()}]::uuid[]`;
  // The calendar of a rule the page names is also a dataset in use (ADR 0162).
  const rules = await calendarRuleNames(db, target.workspaceId, target.datasetId);
  const uses =
    rules.length === 0 ? declares : or(declares, versionNamesRule(rules.map((r) => r.name)));
  const rows = await db
    .select({
      id: page.id,
      name: page.name,
      published: sql<boolean>`coalesce(bool_or(${pageVersion.id} = ${page.publishedVersionId}), false)`,
    })
    .from(page)
    .innerJoin(pageVersion, eq(pageVersion.pageId, page.id))
    .where(
      and(
        eq(page.workspaceId, target.workspaceId),
        isNull(page.deletedAt),
        uses,
        or(eq(pageVersion.id, page.publishedVersionId), latest),
      ),
    )
    .groupBy(page.id)
    .orderBy(asc(page.name), asc(page.id))
    .limit(PAGE_LIST_LIMIT);
  const resource = { type: "page", workspaceId: target.workspaceId } as const;
  const views = can(target.actor, "page.view", resource);
  const edits = can(target.actor, "page.edit", resource);
  return rows.map((r) => {
    const visible = edits || (views && r.published);
    return { kind: "page", id: visible ? r.id : "", name: visible ? r.name : "" };
  });
};
