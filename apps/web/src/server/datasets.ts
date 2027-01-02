/**
 * Datasets: saved queries with versions. It is what the routes and screens of the dataset editor
 * use (F1 task 13), and what the query engine and the agent will use.
 *
 * How it is saved (ADR 0028):
 * - The **dataset** is the sheet: name, folder, description and connection. What changes over time
 *   lives in its versions.
 * - A **version** is immutable (a database trigger demands it) and carries a number that grows one
 *   by one. Saving a version freezes the draft of whoever saves.
 * - Each person has their **draft**: their working copy, which only they see and change. Publishing
 *   another person's version touches nobody's draft.
 * - The **published** one is the version pages and the agent see. Publishing is pointing at a
 *   version; going back to an earlier one is publishing an old version again.
 *
 * Everything asks for `query.edit` on the dataset. Each change leaves its audit row in the same
 * transaction. Whoever reads someone else's draft does not exist: a draft is always looked up by
 * the person who asks.
 *
 * Data access (ADR 0032): publishing a version, deleting a dataset or moving it to another
 * connection also asks to see everything there is in the connection. Without that, a person with a
 * limited reach could publish another query over the same connection, without a policy, and read
 * through it what the policy denies them; or take out of the way the dataset that protects it.
 */
import { type ConnectorRegistry, hasControlCharacters } from "@mixto/connectors";
import {
  type Actor,
  AppError,
  assertCan,
  can,
  checkDatasetDefinition,
  compareDatasetContents,
  DATASET_DESCRIPTION_MAX_LENGTH,
  DATASET_NAME_MAX_LENGTH,
  DATASET_NOTE_MAX_LENGTH,
  DATASET_QUERY_MAX_LENGTH,
  type DatasetColumn,
  type DatasetComparison,
  type DatasetContent,
  type DatasetDefinition,
  type DatasetParameter,
  type DatasetSchemaChangeDocument,
  datasetDefinitionDocument,
  emptyDatasetDefinition,
  isAppError,
  isUuid,
  normalizeDatasetFolder,
} from "@mixto/core";
import { checkCalculatedColumns, hasCalculated } from "@mixto/core/formula";
import {
  connection,
  type Database,
  type DatabaseExecutor,
  dataset,
  datasetDraft,
  datasetVersion,
  findActor,
  recordAudit,
  user,
  workspace,
} from "@mixto/db";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { assertFullConnectionAccess } from "./data-access";
import {
  assertNoCycle,
  assertPublishableChain,
  assertSeesSources,
  assertSeesWhole,
  assertSummaryMatches,
} from "./dataset-chain";
import { currentSchemaChange } from "./dataset-schema";
import { isConnectionDeleting, isUniqueViolation } from "./db-errors";

export type { DatasetColumn, DatasetComparison, DatasetDefinition, DatasetParameter };

/** Where a dataset is used. Each phase that consumes it (pages, agent) brings its own. */
export interface DatasetUsage {
  /** What kind of thing uses it: `page`, ... */
  kind: string;
  id: string;
  name: string;
}

export type DatasetUsageProvider = (
  db: DatabaseExecutor,
  /** `actor` is whoever asks: what they cannot see carries no name or id (ADR 0159). */
  target: { workspaceId: string; datasetId: string; actor: Actor },
) => Promise<DatasetUsage[]>;

export interface DatasetDeps {
  db: Database;
  /** To note with which connector each version was written. Without it, it is left unnoted. */
  registry?: ConnectorRegistry;
  /** Who says where a dataset is used. Without any, it is not used anywhere. */
  usageProviders?: readonly DatasetUsageProvider[];
}

export interface DatasetTarget {
  workspaceId: string;
  datasetId: string;
}

export interface VersionSummary {
  id: string;
  number: number;
  note: string | null;
  author: { id: string; name: string } | null;
  createdAt: Date;
  /** It is the one pages see now. */
  published: boolean;
  connectorId: string | null;
  connectorVersion: string | null;
}

export interface VersionDetail extends VersionSummary {
  query: string;
  definition: DatasetDefinition;
}

export interface DraftState {
  query: string;
  definition: DatasetDefinition;
  revision: number;
  /** The version the draft started from, if any. */
  baseVersion: { id: string; number: number } | null;
  /**
   * The draft differs from the version it started from (or from empty, if it started from none).
   */
  dirty: boolean;
  /** Another version was published after this draft started. */
  publishedChanged: boolean;
  updatedAt: Date;
}

export interface DatasetSummary {
  id: string;
  name: string;
  description: string | null;
  folder: string | null;
  /** `null` in a dataset that reads from other saved datasets (ADR 0275). */
  connectionId: string | null;
  connectionName: string | null;
  connectorId: string | null;
  published: { id: string; number: number; at: Date } | null;
  /** The number of the last saved version, or nothing if there is none. */
  latestNumber: number | null;
  /** The person who asks has a draft with changes not saved as a version. */
  hasDraft: boolean;
  /**
   * The source delivers columns other than those the published version saved. It names each column
   * that changed. `null` if they fit, if the published one was never run or if the notice is of a
   * version that is no longer the published one.
   */
  schemaChange: DatasetSchemaChangeDocument | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DatasetListFilter {
  /** Text to look for in the name, the description and the text of the query. */
  search?: string;
  /** Only this folder and those inside it. */
  folder?: string;
  /** Row cap. By default, 500. */
  limit?: number;
}

export interface NewDataset {
  workspaceId: string;
  /** `null`: it reads from other saved datasets, not from a connection. */
  connectionId: string | null;
  name: string;
  description?: string | null;
  folder?: string | null;
  /** Text the draft of whoever creates it starts with. */
  query?: string;
  definition?: DatasetDefinition;
}

export interface DatasetChange extends DatasetTarget {
  name?: string;
  description?: string | null;
  folder?: string | null;
  /** Moves the dataset to another connection. */
  connectionId?: string;
}

export interface ConnectionChoice {
  id: string;
  name: string;
  connectorId: string;
  /** The connector is installed; if not, the datasets of this connection cannot be run. */
  installed: boolean;
}

/** One of the two ends of a comparison. */
export type CompareRef =
  | { kind: "version"; id: string }
  | { kind: "published" }
  | { kind: "draft" };

type DatasetRow = typeof dataset.$inferSelect;
type VersionRow = typeof datasetVersion.$inferSelect;
type DraftRow = typeof datasetDraft.$inferSelect;

const DEFAULT_LIST_LIMIT = 500;
export const MAX_LIST_LIMIT = 1000;

const notFound = () => new AppError("not_found", "Dataset not found");

function invalid(field: string, problem: string, message: string): AppError {
  return new AppError("validation_failed", message, {
    details: { reason: "invalid_fields", problems: [{ field, problem }] },
  });
}

// ── Permissions and search ────────────────────────────────────────────────────────────────

/** Reads again whoever asks and checks that they can edit queries. Returns their actor of today. */
async function assertEditor(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  datasetId?: string,
): Promise<Actor> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "query.edit", {
    type: "query",
    workspaceId,
    ...(datasetId === undefined ? {} : { id: datasetId }),
  });
  if (current === null) throw new AppError("forbidden", "Not allowed: query.edit");
  return current;
}

/** What only whoever changes a table can ask of it, and whoever uses it cannot (ADR 0393). */
export async function assertChangesDataset(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  target: DatasetTarget,
): Promise<void> {
  await assertEditor(deps.db, actor, target.workspaceId, target.datasetId);
}

/**
 * Reads again whoever asks and checks that they can use the data. Without `query.edit` they reach
 * what is published and nothing of what is being written (ADR 0393): `writes` says which of the two.
 */
async function assertReader(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  datasetId?: string,
): Promise<{ writes: boolean }> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  const resource = {
    type: "query" as const,
    workspaceId,
    ...(datasetId === undefined ? {} : { id: datasetId }),
  };
  assertCan(current, "query.use", resource);
  return { writes: can(current, "query.edit", resource) };
}

/** The workspace dataset, optionally with a lock until the end of the transaction. */
async function findRow(db: DatabaseExecutor, target: DatasetTarget, lock = false) {
  if (!isUuid(target.datasetId)) throw notFound();
  const where = and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId));
  const [row] = lock
    ? await db.select().from(dataset).where(where).for("update")
    : await db.select().from(dataset).where(where);
  if (!row) throw notFound();
  return row;
}

// ── Texts that arrive from outside ────────────────────────────────────────────────────────

function cleanName(name: string): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (trimmed === "") throw invalid("name", "required", "The dataset needs a name");
  if (trimmed.length > DATASET_NAME_MAX_LENGTH) {
    throw invalid("name", "too_long", "The dataset name is too long");
  }
  if (hasControlCharacters(trimmed)) {
    throw invalid("name", "invalid_characters", "The dataset name is not valid");
  }
  return trimmed;
}

function cleanDescription(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw invalid("description", "invalid", "The dataset description must be text");
  }
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length > DATASET_DESCRIPTION_MAX_LENGTH) {
    throw invalid("description", "too_long", "The dataset description is too long");
  }
  return trimmed;
}

function cleanFolder(value: string | null | undefined): string | null {
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw invalid("folder", "invalid", "The folder is not valid");
  }
  const folder = normalizeDatasetFolder(value ?? null);
  if (folder === undefined) throw invalid("folder", "invalid", "The folder is not valid");
  return folder;
}

function cleanNote(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid("note", "invalid", "The note must be text");
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length > DATASET_NOTE_MAX_LENGTH) {
    throw invalid("note", "too_long", "The note is too long");
  }
  return trimmed;
}

/** The query text as is: nothing is trimmed or changed. */
function cleanQuery(query: string): string {
  if (typeof query !== "string") throw invalid("query", "required", "The query must be text");
  if (query.length > DATASET_QUERY_MAX_LENGTH) {
    throw invalid("query", "too_long", "The query is too long");
  }
  // Postgres does not save the null character in a text.
  if (query.includes("\u0000")) {
    throw invalid("query", "invalid_characters", "The query has characters that cannot be saved");
  }
  return query;
}

/** Checks the shape of the document and leaves it ready to save. */
function serializeDefinition(definition: DatasetDefinition): Record<string, unknown> {
  try {
    return datasetDefinitionDocument.serialize(definition);
  } catch (error) {
    if (error instanceof AppError) {
      throw new AppError("validation_failed", "The dataset definition is not valid", {
        details: { reason: "invalid_definition", issues: error.details.issues ?? [] },
      });
    }
    throw error;
  }
}

/**
 * What is missing for it to be saved as a version: the checks the schema does not make. `currency`: that of the
 * workspace, which is the one of an amount that does not say its own.
 */
function assertSavable(
  query: string,
  definition: DatasetDefinition,
  currency: string | null,
): void {
  const problems: { field: string; problem: string }[] = [];
  if (query.trim() === "") problems.push({ field: "query", problem: "required" });
  const { columns } = definition;
  for (const p of [
    ...checkDatasetDefinition(definition),
    ...checkCalculatedColumns(columns, currency),
  ]) {
    problems.push({ field: p.path, problem: p.problem });
  }
  if (problems.length > 0) {
    throw new AppError("validation_failed", "The dataset cannot be saved as a version yet", {
      details: { reason: "invalid_fields", problems },
    });
  }
}

/** Reads a saved document, in today's version. A newer version is rejected. */
function readDefinition(raw: unknown): DatasetDefinition {
  return datasetDefinitionDocument.parse(raw).value;
}

const contentOf = (query: string, raw: unknown): DatasetContent => ({
  query,
  definition: readDefinition(raw),
});

function nameTaken(error: unknown): unknown {
  // Someone started removing the connection just after it was chosen (ADR 0056).
  if (isConnectionDeleting(error)) {
    return invalid("connectionId", "not_found", "Connection not found");
  }
  return isUniqueViolation(error, "dataset_workspace_folder_name_idx")
    ? new AppError("conflict", "A dataset with that name already exists in that folder", {
        details: { reason: "name_taken" },
      })
    : error;
}

// ── Reads ───────────────────────────────────────────────────────────────────────────

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * A person's draft. With `lock`, it is left locked until the end of the transaction: everything
 * that changes it reads it that way, so that two changes at once do not overwrite each other
 * without warning.
 */
async function draftOf(db: DatabaseExecutor, datasetId: string, userId: string, lock = false) {
  const where = and(eq(datasetDraft.datasetId, datasetId), eq(datasetDraft.userId, userId));
  const [row] = lock
    ? await db.select().from(datasetDraft).where(where).for("update")
    : await db.select().from(datasetDraft).where(where);
  return row;
}

async function versionRow(db: DatabaseExecutor, datasetId: string, versionId: string) {
  if (!isUuid(versionId)) throw new AppError("not_found", "Version not found");
  const [row] = await db
    .select()
    .from(datasetVersion)
    .where(and(eq(datasetVersion.id, versionId), eq(datasetVersion.datasetId, datasetId)));
  if (!row) throw new AppError("not_found", "Version not found");
  return row;
}

async function latestNumberOf(db: DatabaseExecutor, datasetId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`coalesce(max(${datasetVersion.number}), 0)::int` })
    .from(datasetVersion)
    .where(eq(datasetVersion.datasetId, datasetId));
  return row?.n ?? 0;
}

async function authorsOf(
  db: DatabaseExecutor,
  ids: readonly (string | null)[],
): Promise<Map<string, { id: string; name: string }>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(inArray(user.id, wanted));
  return new Map(rows.map((r) => [r.id, r]));
}

function versionSummary(
  row: Pick<
    VersionRow,
    "id" | "number" | "note" | "authorId" | "createdAt" | "connectorId" | "connectorVersion"
  >,
  authors: Map<string, { id: string; name: string }>,
  publishedId: string | null,
): VersionSummary {
  return {
    id: row.id,
    number: row.number,
    note: row.note,
    author: (row.authorId !== null ? authors.get(row.authorId) : undefined) ?? null,
    createdAt: row.createdAt,
    published: row.id === publishedId,
    connectorId: row.connectorId,
    connectorVersion: row.connectorVersion,
  };
}

/**
 * The state of a person's draft with respect to what is published and to its base version.
 * `baseRow` is the version it started from, already read; it is not used if it started from empty.
 */
function draftStateOf(
  row: DatasetRow,
  draft: DraftRow,
  baseRow: Pick<VersionRow, "id" | "number" | "queryText" | "definition"> | undefined,
): DraftState {
  const content = contentOf(draft.queryText, draft.definition);
  let base: DraftState["baseVersion"] = null;
  let reference: DatasetContent = { query: "", definition: emptyDatasetDefinition() };
  if (draft.baseVersionId !== null) {
    if (!baseRow || baseRow.id !== draft.baseVersionId) {
      throw new AppError("not_found", "Version not found");
    }
    base = { id: baseRow.id, number: baseRow.number };
    reference = contentOf(baseRow.queryText, baseRow.definition);
  }
  return {
    query: content.query,
    definition: content.definition,
    revision: draft.revision,
    baseVersion: base,
    dirty: !compareDatasetContents(reference, content).identical,
    publishedChanged:
      row.publishedVersionId !== null && row.publishedVersionId !== draft.baseVersionId,
    updatedAt: draft.updatedAt,
  };
}

async function draftState(
  db: DatabaseExecutor,
  row: DatasetRow,
  draft: DraftRow,
): Promise<DraftState> {
  const base =
    draft.baseVersionId === null ? undefined : await versionRow(db, row.id, draft.baseVersionId);
  return draftStateOf(row, draft, base);
}

interface SummaryRow {
  d: DatasetRow;
  connectionName: string | null;
  connectorId: string | null;
}

/** The order in which datasets are listed: by folder and, inside, by name. */
const LIST_ORDER = [
  asc(sql`coalesce(lower(${dataset.folder}), '')`),
  asc(sql`lower(${dataset.name})`),
  asc(dataset.id),
] as const;

/** The sheets that meet the condition, with their connection, in the order of the list. */
function summaryRows(
  db: DatabaseExecutor,
  where: SQL | undefined,
  limit: number,
): Promise<SummaryRow[]> {
  return db
    .select({ d: dataset, connectionName: connection.name, connectorId: connection.connectorId })
    .from(dataset)
    .leftJoin(
      connection,
      and(eq(connection.id, dataset.connectionId), eq(connection.workspaceId, dataset.workspaceId)),
    )
    .where(where)
    .orderBy(...LIST_ORDER)
    .limit(limit);
}

/**
 * Builds the summary of each sheet for whoever asks: what is published, the last version and
 * whether they have unsaved changes. Four queries in total, no matter how many sheets there are.
 */
async function summarize(
  db: DatabaseExecutor,
  actor: Actor,
  rows: readonly SummaryRow[],
): Promise<DatasetSummary[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.d.id);
  const latestRows = await db
    .select({
      datasetId: datasetVersion.datasetId,
      number: sql<number>`max(${datasetVersion.number})::int`,
    })
    .from(datasetVersion)
    .where(inArray(datasetVersion.datasetId, ids))
    .groupBy(datasetVersion.datasetId);
  const latest = new Map(latestRows.map((v) => [v.datasetId, v.number]));

  const publishedIds = rows.flatMap((r) =>
    r.d.publishedVersionId === null ? [] : [r.d.publishedVersionId],
  );
  const publishedRows =
    publishedIds.length === 0
      ? []
      : await db
          .select({
            id: datasetVersion.id,
            number: datasetVersion.number,
            createdAt: datasetVersion.createdAt,
          })
          .from(datasetVersion)
          .where(inArray(datasetVersion.id, publishedIds));
  const published = new Map(publishedRows.map((v) => [v.id, v]));

  const drafts = await db
    .select()
    .from(datasetDraft)
    .where(and(inArray(datasetDraft.datasetId, ids), eq(datasetDraft.userId, actor.userId)));
  const draftByDataset = new Map(drafts.map((d) => [d.datasetId, d]));
  const baseIds = drafts.flatMap((d) => (d.baseVersionId === null ? [] : [d.baseVersionId]));
  const baseRows =
    baseIds.length === 0
      ? []
      : await db
          .select({
            id: datasetVersion.id,
            number: datasetVersion.number,
            queryText: datasetVersion.queryText,
            definition: datasetVersion.definition,
          })
          .from(datasetVersion)
          .where(inArray(datasetVersion.id, baseIds));
  const bases = new Map(baseRows.map((v) => [v.id, v]));

  return rows.map((r) => {
    const publishedRow =
      r.d.publishedVersionId === null ? undefined : published.get(r.d.publishedVersionId);
    const draft = draftByDataset.get(r.d.id);
    let hasDraft = false;
    if (draft) {
      try {
        const base = draft.baseVersionId === null ? undefined : bases.get(draft.baseVersionId);
        hasDraft = draftStateOf(r.d, draft, base).dirty;
      } catch {
        // A draft this app version cannot read exists all the same: it is warned that it is there.
        hasDraft = true;
      }
    }
    return {
      id: r.d.id,
      name: r.d.name,
      description: r.d.description,
      folder: r.d.folder,
      connectionId: r.d.connectionId,
      connectionName: r.connectionName,
      connectorId: r.connectorId,
      published: publishedRow
        ? { id: publishedRow.id, number: publishedRow.number, at: publishedRow.createdAt }
        : null,
      latestNumber: latest.get(r.d.id) ?? null,
      hasDraft,
      schemaChange: currentSchemaChange(r.d.schemaChange, publishedRow?.number ?? null),
      createdAt: r.d.createdAt,
      updatedAt: r.d.updatedAt,
    };
  });
}

export async function listDatasets(
  deps: Pick<DatasetDeps, "db" | "registry">,
  actor: Actor,
  workspaceId: string,
  filter: DatasetListFilter = {},
): Promise<DatasetSummary[]> {
  const { writes } = await assertReader(deps.db, actor, workspaceId);
  const conditions: (SQL | undefined)[] = [
    eq(dataset.workspaceId, workspaceId),
    writes ? undefined : isNotNull(dataset.publishedVersionId),
  ];
  const folder = filter.folder === undefined ? null : cleanFolder(filter.folder);
  if (folder !== null) {
    conditions.push(
      or(
        sql`lower(${dataset.folder}) = lower(${folder})`,
        sql`lower(${dataset.folder}) like lower(${`${escapeLike(folder)}/%`}) escape '\\'`,
      ),
    );
  }
  const search = filter.search?.trim() ?? "";
  if (search !== "") {
    const pattern = `%${escapeLike(search)}%`;
    // The text of the current query: that of the published one or, if there is none, that of the
    // last version; and that of the draft of whoever searches.
    const current = deps.db
      .select({ one: sql`1` })
      .from(datasetVersion)
      .where(
        and(
          eq(datasetVersion.datasetId, dataset.id),
          ilike(datasetVersion.queryText, pattern),
          or(
            eq(datasetVersion.id, dataset.publishedVersionId),
            and(
              isNull(dataset.publishedVersionId),
              sql`${datasetVersion.number} = (select max(v2.number) from dataset_version v2 where v2.dataset_id = ${dataset.id})`,
            ),
          ),
        ),
      );
    const inDraft = deps.db
      .select({ one: sql`1` })
      .from(datasetDraft)
      .where(
        and(
          eq(datasetDraft.datasetId, dataset.id),
          eq(datasetDraft.userId, actor.userId),
          ilike(datasetDraft.queryText, pattern),
        ),
      );
    conditions.push(
      or(
        ilike(dataset.name, pattern),
        ilike(dataset.description, pattern),
        // That a query has a text would say what is in it.
        ...(writes ? [exists(current), exists(inDraft)] : []),
      ),
    );
  }
  const asked =
    typeof filter.limit === "number" && Number.isFinite(filter.limit)
      ? Math.trunc(filter.limit)
      : DEFAULT_LIST_LIMIT;
  const limit = Math.min(Math.max(asked, 1), MAX_LIST_LIMIT);
  return summarize(deps.db, actor, await summaryRows(deps.db, and(...conditions), limit));
}

/**
 * Searches among all the workspace datasets by their name, their description and their folder,
 * without looking at the text of the queries (the `listDatasets` search does look at it). `matches`
 * decides with those texts and the cap is applied afterwards: none is left out of its reach, and
 * `total` counts all that match.
 */
export async function findDatasets(
  deps: Pick<DatasetDeps, "db" | "registry">,
  actor: Actor,
  workspaceId: string,
  wanted: { matches: (texts: readonly (string | null)[]) => boolean; limit: number },
): Promise<{ datasets: DatasetSummary[]; total: number }> {
  const { writes } = await assertReader(deps.db, actor, workspaceId);
  const all = await deps.db
    .select({
      id: dataset.id,
      name: dataset.name,
      description: dataset.description,
      folder: dataset.folder,
    })
    .from(dataset)
    .where(
      and(
        eq(dataset.workspaceId, workspaceId),
        writes ? undefined : isNotNull(dataset.publishedVersionId),
      ),
    )
    .orderBy(...LIST_ORDER);
  const found = all.filter((d) => wanted.matches([d.name, d.description, d.folder]));
  const ids = found.slice(0, wanted.limit).map((d) => d.id);
  const rows =
    ids.length === 0 ? [] : await summaryRows(deps.db, inArray(dataset.id, ids), ids.length);
  return { datasets: await summarize(deps.db, actor, rows), total: found.length };
}

/**
 * The folders there are in the workspace, with how many datasets each one has. The folders do not
 * distinguish case (the same as the rule of non-repeated names): if they were left written in two
 * ways, they come out as a single one.
 */
export async function listDatasetFolders(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<{ folder: string; count: number }[]> {
  await assertEditor(deps.db, actor, workspaceId);
  const rows = await deps.db
    .select({
      // With a fixed ordering rule, so that the chosen form does not depend on the installation.
      folder: sql<string | null>`min(${dataset.folder} collate "C")`,
      count: sql<number>`count(*)::int`,
    })
    .from(dataset)
    .where(and(eq(dataset.workspaceId, workspaceId), isNotNull(dataset.folder)))
    .groupBy(sql`lower(${dataset.folder})`)
    .orderBy(asc(sql`lower(${dataset.folder})`));
  return rows.flatMap((r) => (r.folder === null ? [] : [{ folder: r.folder, count: r.count }]));
}

export async function getDataset(
  deps: Pick<DatasetDeps, "db" | "registry">,
  actor: Actor,
  target: DatasetTarget,
): Promise<DatasetSummary> {
  const { writes } = await assertReader(deps.db, actor, target.workspaceId, target.datasetId);
  const row = await findRow(deps.db, target);
  // For whoever only uses the data, one that is not published is not there yet.
  if (!writes && row.publishedVersionId === null) throw notFound();
  const rows = await summaryRows(
    deps.db,
    and(eq(dataset.id, row.id), eq(dataset.workspaceId, row.workspaceId)),
    1,
  );
  const [summary] = await summarize(deps.db, actor, rows);
  if (!summary) throw notFound();
  return summary;
}

/**
 * The connections that can be chosen from on creating or moving a dataset. Whoever only uses the data
 * sees where it comes from: those of some published dataset.
 */
export async function listConnectionChoices(
  deps: Pick<DatasetDeps, "db" | "registry">,
  actor: Actor,
  workspaceId: string,
): Promise<ConnectionChoice[]> {
  const { writes } = await assertReader(deps.db, actor, workspaceId);
  const inUse = deps.db
    .select({ one: sql`1` })
    .from(dataset)
    .where(and(eq(dataset.connectionId, connection.id), isNotNull(dataset.publishedVersionId)));
  const rows = await deps.db
    .select({ id: connection.id, name: connection.name, connectorId: connection.connectorId })
    .from(connection)
    .where(
      and(
        eq(connection.workspaceId, workspaceId),
        isNull(connection.deletingAt),
        writes ? undefined : exists(inUse),
      ),
    )
    .orderBy(asc(sql`lower(${connection.name})`), asc(connection.id));
  return rows.map((r) => ({
    ...r,
    installed: deps.registry?.get(r.connectorId) !== undefined,
  }));
}

async function assertConnection(
  db: DatabaseExecutor,
  workspaceId: string,
  connectionId: string,
): Promise<{ id: string; connectorId: string }> {
  if (!isUuid(connectionId)) throw invalid("connectionId", "not_found", "Connection not found");
  const [row] = await db
    .select({ id: connection.id, connectorId: connection.connectorId })
    .from(connection)
    .where(
      and(
        eq(connection.id, connectionId),
        eq(connection.workspaceId, workspaceId),
        // A connection being removed (ADR 0056) no longer receives datasets.
        isNull(connection.deletingAt),
      ),
    );
  if (!row) throw invalid("connectionId", "not_found", "Connection not found");
  return row;
}

// ── Create, change and delete ────────────────────────────────────────────────────────────

export async function createDataset(
  deps: DatasetDeps,
  actor: Actor,
  input: NewDataset,
): Promise<DatasetSummary> {
  const name = cleanName(input.name);
  const description = cleanDescription(input.description);
  const folder = cleanFolder(input.folder);
  const query = cleanQuery(input.query ?? "");
  const definition = serializeDefinition(input.definition ?? emptyDatasetDefinition());
  try {
    const row = await deps.db.transaction(async (tx) => {
      await assertEditor(tx, actor, input.workspaceId);
      if (input.connectionId !== null) {
        await assertConnection(tx, input.workspaceId, input.connectionId);
      }
      const [created] = await tx
        .insert(dataset)
        .values({
          workspaceId: input.workspaceId,
          connectionId: input.connectionId,
          name,
          description,
          folder,
          createdBy: actor.userId,
        })
        .returning();
      if (!created) throw new AppError("internal", "The dataset was not saved");
      await tx.insert(datasetDraft).values({
        workspaceId: created.workspaceId,
        datasetId: created.id,
        userId: actor.userId,
        baseVersionId: null,
        queryText: query,
        definition,
        revision: 1,
      });
      await recordAudit(tx, {
        workspaceId: created.workspaceId,
        actorId: actor.userId,
        action: "dataset.created",
        entityType: "dataset",
        entityId: created.id,
        after: { name, folder, description, connectionId: created.connectionId },
      });
      return created;
    });
    return await getDataset(deps, actor, { workspaceId: row.workspaceId, datasetId: row.id });
  } catch (error) {
    throw nameTaken(error);
  }
}

export async function updateDataset(
  deps: DatasetDeps,
  actor: Actor,
  change: DatasetChange,
): Promise<DatasetSummary> {
  const name = change.name === undefined ? undefined : cleanName(change.name);
  const description =
    change.description === undefined ? undefined : cleanDescription(change.description);
  const folder = change.folder === undefined ? undefined : cleanFolder(change.folder);
  try {
    await deps.db.transaction(async (tx) => {
      const current = await assertEditor(tx, actor, change.workspaceId, change.datasetId);
      const row = await findRow(tx, change, true);
      if (change.connectionId !== undefined) {
        // One that reads from others does not move to a connection: its query is written over its
        // origins.
        if (row.connectionId === null) {
          throw invalid("connectionId", "not_a_connection_dataset", "It reads from other datasets");
        }
        await assertConnection(tx, row.workspaceId, change.connectionId);
      }
      if (
        change.connectionId !== undefined &&
        row.connectionId !== null &&
        change.connectionId !== row.connectionId
      ) {
        // Moving a dataset changes what each connection protects: it asks to see both whole.
        for (const connectionId of [row.connectionId, change.connectionId]) {
          await assertFullConnectionAccess(tx, current, {
            workspaceId: row.workspaceId,
            connectionId,
          });
        }
      }
      const set = {
        ...(name === undefined ? {} : { name }),
        ...(description === undefined ? {} : { description }),
        ...(folder === undefined ? {} : { folder }),
        ...(change.connectionId === undefined ? {} : { connectionId: change.connectionId }),
      };
      const changes = (Object.keys(set) as (keyof typeof set)[]).filter(
        (key) => set[key] !== row[key],
      );
      if (changes.length === 0) return;
      await tx.update(dataset).set(set).where(eq(dataset.id, row.id));
      const pick = (r: Pick<DatasetRow, "name" | "description" | "folder" | "connectionId">) => ({
        name: r.name,
        description: r.description,
        folder: r.folder,
        connectionId: r.connectionId,
      });
      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: actor.userId,
        action: "dataset.updated",
        entityType: "dataset",
        entityId: row.id,
        before: pick(row),
        after: pick({ ...row, ...set }),
      });
    });
  } catch (error) {
    throw nameTaken(error);
  }
  return getDataset(deps, actor, { workspaceId: change.workspaceId, datasetId: change.datasetId });
}

/** Where the dataset is used, according to everything that consumes it. */
export async function getDatasetUsages(
  deps: Pick<DatasetDeps, "db" | "usageProviders">,
  actor: Actor,
  target: DatasetTarget,
): Promise<DatasetUsage[]> {
  const current = await assertEditor(deps.db, actor, target.workspaceId, target.datasetId);
  await findRow(deps.db, target);
  const asker = { ...target, actor: current };
  const lists = await Promise.all((deps.usageProviders ?? []).map((p) => p(deps.db, asker)));
  return lists.flat();
}

/**
 * Deletes the dataset with its versions and drafts. If something uses it, it asks for confirmation
 * (`confirm`) and the error says what it is.
 */
export async function deleteDataset(
  deps: Pick<DatasetDeps, "db" | "usageProviders">,
  actor: Actor,
  target: DatasetTarget & { confirm?: boolean },
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, target.workspaceId, target.datasetId);
    const row = await findRow(tx, target, true);
    // Deleting a dataset takes its policy with it: whoever that policy limits does not do it.
    await assertSeesDataset(tx, current, row);
    if (target.confirm !== true) {
      const asker = { ...target, actor: current };
      const lists = await Promise.all((deps.usageProviders ?? []).map((p) => p(tx, asker)));
      const usages = lists.flat();
      if (usages.length > 0) {
        throw new AppError("conflict", "The dataset is in use", {
          details: { reason: "in_use", usages },
        });
      }
    }
    const latest = await latestNumberOf(tx, row.id);
    await tx.delete(dataset).where(eq(dataset.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "dataset.deleted",
      entityType: "dataset",
      entityId: row.id,
      before: {
        name: row.name,
        folder: row.folder,
        connectionId: row.connectionId,
        versions: latest,
      },
      after: null,
    });
  });
}

// ── Draft ───────────────────────────────────────────────────────────────────────────

/** The content a new draft starts with: what is published, or the last version, or nothing. */
async function startingPoint(
  db: DatabaseExecutor,
  row: DatasetRow,
): Promise<{ baseVersionId: string | null; query: string; definition: Record<string, unknown> }> {
  let base: VersionRow | undefined;
  if (row.publishedVersionId !== null) base = await versionRow(db, row.id, row.publishedVersionId);
  else {
    [base] = await db
      .select()
      .from(datasetVersion)
      .where(eq(datasetVersion.datasetId, row.id))
      .orderBy(desc(datasetVersion.number))
      .limit(1);
  }
  if (!base) {
    return {
      baseVersionId: null,
      query: "",
      definition: serializeDefinition(emptyDatasetDefinition()),
    };
  }
  return {
    baseVersionId: base.id,
    query: base.queryText,
    definition: serializeDefinition(readDefinition(base.definition)),
  };
}

/**
 * The draft of whoever asks. If they do not have one yet, it is built for them from what is
 * published (or the last version, or empty).
 */
export async function openDraft(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  target: DatasetTarget,
): Promise<DraftState> {
  return deps.db.transaction(async (tx) => {
    await assertEditor(tx, actor, target.workspaceId, target.datasetId);
    const row = await findRow(tx, target);
    let draft = await draftOf(tx, row.id, actor.userId);
    if (!draft) {
      const start = await startingPoint(tx, row);
      await tx
        .insert(datasetDraft)
        .values({
          workspaceId: row.workspaceId,
          datasetId: row.id,
          userId: actor.userId,
          baseVersionId: start.baseVersionId,
          queryText: start.query,
          definition: start.definition,
          revision: 1,
        })
        .onConflictDoNothing();
      draft = await draftOf(tx, row.id, actor.userId);
    }
    if (!draft) throw new AppError("internal", "The draft was not saved");
    return draftState(tx, row, draft);
  });
}

export interface DraftChange extends DatasetTarget {
  query: string;
  definition: DatasetDefinition;
  /** The revision whoever edits has in sight. If it already changed, it is rejected. */
  expectedRevision: number;
}

/** Saves the draft of whoever asks. It does not create a version: it is the working copy. */
export async function saveDraft(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  change: DraftChange,
): Promise<DraftState> {
  const query = cleanQuery(change.query);
  const definition = serializeDefinition(change.definition);
  return deps.db.transaction(async (tx) => {
    await assertEditor(tx, actor, change.workspaceId, change.datasetId);
    const row = await findRow(tx, change);
    const draft = await draftOf(tx, row.id, actor.userId, true);
    if (!draft) throw new AppError("not_found", "Draft not found");
    if (draft.revision !== change.expectedRevision) {
      throw new AppError("conflict", "The draft changed since it was loaded", {
        details: { reason: "stale_draft", revision: draft.revision },
      });
    }
    // A draft written by a newer version of the app is not saved over.
    readDefinition(draft.definition);
    const [updated] = await tx
      .update(datasetDraft)
      .set({ queryText: query, definition, revision: draft.revision + 1 })
      .where(and(eq(datasetDraft.datasetId, row.id), eq(datasetDraft.userId, actor.userId)))
      .returning();
    if (!updated) throw new AppError("internal", "The draft was not saved");
    return draftState(tx, row, updated);
  });
}

// ── Versions ──────────────────────────────────────────────────────────────────────────

export async function listVersions(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  target: DatasetTarget,
): Promise<VersionSummary[]> {
  await assertEditor(deps.db, actor, target.workspaceId, target.datasetId);
  const row = await findRow(deps.db, target);
  const rows = await deps.db
    .select({
      id: datasetVersion.id,
      number: datasetVersion.number,
      note: datasetVersion.note,
      authorId: datasetVersion.authorId,
      createdAt: datasetVersion.createdAt,
      connectorId: datasetVersion.connectorId,
      connectorVersion: datasetVersion.connectorVersion,
    })
    .from(datasetVersion)
    .where(eq(datasetVersion.datasetId, row.id))
    .orderBy(desc(datasetVersion.number));
  const authors = await authorsOf(
    deps.db,
    rows.map((r) => r.authorId),
  );
  return rows.map((r) => versionSummary(r, authors, row.publishedVersionId));
}

/** The columns and the values of what is published: what using it needs, without its query. */
export async function publishedDefinition(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  target: DatasetTarget,
): Promise<DatasetDefinition> {
  await assertReader(deps.db, actor, target.workspaceId, target.datasetId);
  const row = await findRow(deps.db, target);
  if (row.publishedVersionId === null) throw notFound();
  const { definition } = await versionRow(deps.db, row.id, row.publishedVersionId);
  return readDefinition(definition);
}

export async function getVersion(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  target: DatasetTarget & { versionId: string },
): Promise<VersionDetail> {
  await assertEditor(deps.db, actor, target.workspaceId, target.datasetId);
  const row = await findRow(deps.db, target);
  const v = await versionRow(deps.db, row.id, target.versionId);
  const authors = await authorsOf(deps.db, [v.authorId]);
  return {
    ...versionSummary(v, authors, row.publishedVersionId),
    query: v.queryText,
    definition: readDefinition(v.definition),
  };
}

export interface SaveVersionInput extends DatasetTarget {
  note?: string | null;
  /** Publish the version just saved. */
  publish?: boolean;
  /**
   * The draft revision whoever saves has in sight. Without it, the latest there is is saved.
   */
  expectedRevision?: number;
}

export interface SaveVersionResult {
  version: VersionSummary;
  /**
   * `false` if the draft was the same as the version it started from: another identical version is
   * not created, and `version` is that one.
   */
  created: boolean;
  published: boolean;
}

/**
 * Freezes the draft of whoever asks as a new version. With `publish`, it publishes it in the same
 * transaction. The draft stays as it was, now with this version as its base.
 */
export async function saveVersion(
  deps: DatasetDeps,
  actor: Actor,
  input: SaveVersionInput,
): Promise<SaveVersionResult> {
  const note = cleanNote(input.note);
  return deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, input.workspaceId, input.datasetId);
    await lockChainPublications(tx, input);
    // The dataset lock orders the version numbers and the publications.
    const row = await findRow(tx, input, true);
    const draft = await draftOf(tx, row.id, actor.userId, true);
    if (!draft) throw new AppError("not_found", "Draft not found");
    if (input.expectedRevision !== undefined && draft.revision !== input.expectedRevision) {
      throw new AppError("conflict", "The draft changed since it was loaded", {
        details: { reason: "stale_draft", revision: draft.revision },
      });
    }
    const content = contentOf(draft.queryText, draft.definition);
    const [settings] = hasCalculated(content.definition.columns)
      ? await tx
          .select({ currency: workspace.currency })
          .from(workspace)
          .where(eq(workspace.id, row.workspaceId))
      : [];
    assertSavable(content.query, content.definition, settings?.currency ?? null);

    let created = true;
    let version: VersionRow;
    const state = await draftState(tx, row, draft);
    if (!state.dirty && draft.baseVersionId !== null) {
      created = false;
      version = await versionRow(tx, row.id, draft.baseVersionId);
    } else {
      // A dataset that reads from others has no connector: it runs in the store.
      const connectionRow =
        row.connectionId === null
          ? null
          : await assertConnection(tx, row.workspaceId, row.connectionId);
      if (connectionRow === null) {
        const target = { workspaceId: row.workspaceId, datasetId: row.id };
        await assertNoCycle(tx, target, content.definition.references);
      } else if (content.definition.references.length > 0) {
        throw referencesWithConnection();
      }
      const manifest =
        connectionRow === null
          ? undefined
          : deps.registry?.get(connectionRow.connectorId)?.manifest;
      const number = (await latestNumberOf(tx, row.id)) + 1;
      const [inserted] = await tx
        .insert(datasetVersion)
        .values({
          workspaceId: row.workspaceId,
          datasetId: row.id,
          number,
          queryText: content.query,
          definition: serializeDefinition(content.definition),
          connectorId: connectionRow?.connectorId ?? null,
          connectorVersion: manifest?.version ?? null,
          authorId: actor.userId,
          note,
        })
        .returning();
      if (!inserted) throw new AppError("internal", "The version was not saved");
      version = inserted;
      await tx
        .update(datasetDraft)
        .set({ baseVersionId: version.id })
        .where(and(eq(datasetDraft.datasetId, row.id), eq(datasetDraft.userId, actor.userId)));
      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: actor.userId,
        action: "dataset.version_saved",
        entityType: "dataset",
        entityId: row.id,
        after: { versionId: version.id, number, note },
      });
    }
    let published = row.publishedVersionId === version.id;
    if (input.publish === true && !published) {
      await publishRow(tx, current, row, version);
      published = true;
    }
    const authors = await authorsOf(tx, [version.authorId]);
    return {
      version: versionSummary(version, authors, published ? version.id : row.publishedVersionId),
      created,
      published,
    };
  });
}

const referencesWithConnection = () =>
  invalid("definition", "references_with_connection", "A connection query reads no dataset");

/** Seeing everything the dataset delivers: the whole connection, or its origins and itself. */
async function assertSeesDataset(
  db: DatabaseExecutor,
  actor: Actor,
  row: DatasetRow,
): Promise<void> {
  const { workspaceId, connectionId } = row;
  if (connectionId !== null) {
    await assertFullConnectionAccess(db, actor, { workspaceId, connectionId });
    return;
  }
  if (row.publishedVersionId !== null) {
    const version = await versionRow(db, row.id, row.publishedVersionId);
    const { references } = readDefinition(version.definition);
    // With an origin that is no longer there, deleting the one left broken cannot be forbidden.
    await assertSeesSources(db, actor, workspaceId, references).catch((error: unknown) => {
      if (!isAppError(error) || error.details.reason !== "source_missing") throw error;
    });
  }
  await assertSeesWhole(db, actor, { workspaceId, datasetId: row.id });
}

/**
 * Publishing what reads from others orders the publications of the workspace, so that two at once
 * do not close a cycle neither sees. It is taken before the dataset, in the same order as whoever
 * puts a copy: the workspace and then its own. Whether a dataset reads from a connection or from
 * others does not change.
 */
async function lockChainPublications(db: DatabaseExecutor, target: DatasetTarget): Promise<void> {
  const row = await findRow(db, target);
  if (row.connectionId !== null) return;
  await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.id, row.workspaceId))
    .for("no key update");
}

/**
 * Publishes a version. `actor` is today's, already read again. What is published is read by all who
 * can read the dataset, so publishing asks to see the whole connection (ADR 0032).
 */
async function publishRow(
  tx: DatabaseExecutor,
  actor: Actor,
  row: DatasetRow,
  version: VersionRow,
): Promise<void> {
  const target = { workspaceId: row.workspaceId, datasetId: row.id };
  const definition = readDefinition(version.definition);
  if (row.connectionId === null) {
    await assertPublishableChain(tx, actor, target, definition);
  } else {
    await assertFullConnectionAccess(tx, actor, {
      workspaceId: row.workspaceId,
      connectionId: row.connectionId,
    });
    if (definition.references.length > 0) throw referencesWithConnection();
  }
  await assertSummaryMatches(tx, target, definition);
  let previous: { id: string; number: number } | null = null;
  if (row.publishedVersionId !== null) {
    const p = await versionRow(tx, row.id, row.publishedVersionId);
    previous = { id: p.id, number: p.number };
  }
  await tx.update(dataset).set({ publishedVersionId: version.id }).where(eq(dataset.id, row.id));
  await recordAudit(tx, {
    workspaceId: row.workspaceId,
    actorId: actor.userId,
    action: "dataset.published",
    entityType: "dataset",
    entityId: row.id,
    before: previous,
    after: {
      versionId: version.id,
      number: version.number,
      // It goes back to a version older than the one that was published.
      rollback: previous !== null && version.number < previous.number,
    },
  });
}

/**
 * Publishes a saved version: from now on it is the one pages see. Publishing a version older than
 * the current one is going back to it, and is noted that way. The drafts are not touched.
 * Publishing the one already published does nothing.
 */
export async function publishVersion(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  target: DatasetTarget & { versionId: string },
): Promise<VersionSummary> {
  return deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, target.workspaceId, target.datasetId);
    await lockChainPublications(tx, target);
    const row = await findRow(tx, target, true);
    const version = await versionRow(tx, row.id, target.versionId);
    if (row.publishedVersionId !== version.id) await publishRow(tx, current, row, version);
    const authors = await authorsOf(tx, [version.authorId]);
    return versionSummary(version, authors, version.id);
  });
}

/**
 * Puts a version in the draft of whoever asks, to see it or go on from there. It does not change
 * what is published. If the draft has changes not saved as a version, `force` is asked for to
 * overwrite them.
 */
export async function restoreVersionToDraft(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  target: DatasetTarget & { versionId: string; force?: boolean },
): Promise<DraftState> {
  return deps.db.transaction(async (tx) => {
    await assertEditor(tx, actor, target.workspaceId, target.datasetId);
    const row = await findRow(tx, target);
    const version = await versionRow(tx, row.id, target.versionId);
    // With a lock: if another tab saves the draft at the same time, one of the two waits and sees
    // what the other left, instead of overwriting it with the same revision number.
    const existing = await draftOf(tx, row.id, actor.userId, true);
    if (existing) {
      // A draft written by a newer version of the app is not overwritten, not even with `force`.
      const state = await draftState(tx, row, existing);
      if (state.dirty && target.force !== true) {
        throw new AppError("conflict", "The draft has changes that were not saved as a version", {
          details: { reason: "draft_has_changes" },
        });
      }
    }
    const content = {
      queryText: version.queryText,
      definition: serializeDefinition(readDefinition(version.definition)),
      baseVersionId: version.id,
    };
    const [saved] = existing
      ? await tx
          .update(datasetDraft)
          .set({ ...content, revision: existing.revision + 1 })
          .where(and(eq(datasetDraft.datasetId, row.id), eq(datasetDraft.userId, actor.userId)))
          .returning()
      : await tx
          .insert(datasetDraft)
          .values({
            ...content,
            workspaceId: row.workspaceId,
            datasetId: row.id,
            userId: actor.userId,
            revision: 1,
          })
          .onConflictDoNothing()
          .returning();
    // No row: another tab opened the draft at the same instant. It is asked for again.
    if (!saved) {
      throw new AppError("conflict", "The draft changed since it was loaded", {
        details: { reason: "stale_draft" },
      });
    }
    return draftState(tx, row, saved);
  });
}

// ── Compare ───────────────────────────────────────────────────────────────────────────

async function contentOfRef(
  db: DatabaseExecutor,
  row: DatasetRow,
  actor: Actor,
  ref: CompareRef,
): Promise<DatasetContent> {
  if (ref.kind === "draft") {
    const draft = await draftOf(db, row.id, actor.userId);
    if (!draft) throw new AppError("not_found", "Draft not found");
    return contentOf(draft.queryText, draft.definition);
  }
  if (ref.kind === "published") {
    if (row.publishedVersionId === null) {
      throw new AppError("not_found", "The dataset has no published version", {
        details: { reason: "not_published" },
      });
    }
    const v = await versionRow(db, row.id, row.publishedVersionId);
    return contentOf(v.queryText, v.definition);
  }
  const v = await versionRow(db, row.id, ref.id);
  return contentOf(v.queryText, v.definition);
}

/** Compares two versions, or a version with what is published or with the draft of whoever asks. */
export async function compareVersions(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  target: DatasetTarget & { from: CompareRef; to: CompareRef },
): Promise<DatasetComparison> {
  await assertEditor(deps.db, actor, target.workspaceId, target.datasetId);
  const row = await findRow(deps.db, target);
  const [from, to] = await Promise.all([
    contentOfRef(deps.db, row, actor, target.from),
    contentOfRef(deps.db, row, actor, target.to),
  ]);
  return compareDatasetContents(from, to);
}

// ── For the query engine ─────────────────────────────────────────────────────────

export interface ResolvedDataset {
  datasetId: string;
  /** `null` in a dataset that reads from others. */
  connectionId: string | null;
  /** `null` when the draft is resolved. */
  versionId: string | null;
  number: number | null;
  query: string;
  definition: DatasetDefinition;
  source: "published" | "draft";
}

/**
 * Identifies which text and which parameters are run: the published version or the person's draft.
 * It is the first step of the engine ("resolve"), and it does not ask about the permission to run:
 * the caller asks that first with `can`. The draft is seen only by its owner and asks for
 * `query.edit`.
 *
 * What is published is delivered only to whoever is today a member of the dataset's workspace: even
 * if the caller gets the workspace wrong, the text of a query never crosses from one workspace to
 * another.
 */
export async function resolveDataset(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  target: DatasetTarget & { source: "published" | "draft" },
): Promise<ResolvedDataset> {
  if (target.source === "draft") {
    await assertEditor(deps.db, actor, target.workspaceId, target.datasetId);
  } else {
    const current = await findActor(deps.db, {
      userId: actor.userId,
      workspaceId: actor.workspaceId,
    });
    if (current === null || current.workspaceId !== target.workspaceId) {
      throw new AppError("forbidden", "Not a member of this workspace", {
        details: { reason: current === null ? "not_member" : "other_workspace" },
      });
    }
  }
  const row = await findRow(deps.db, target);
  if (target.source === "draft") {
    const draft = await draftOf(deps.db, row.id, actor.userId);
    if (!draft) throw new AppError("not_found", "Draft not found");
    const content = contentOf(draft.queryText, draft.definition);
    return {
      datasetId: row.id,
      connectionId: row.connectionId,
      versionId: null,
      number: null,
      query: content.query,
      definition: content.definition,
      source: "draft",
    };
  }
  if (row.publishedVersionId === null) {
    throw new AppError("not_found", "The dataset has no published version", {
      details: { reason: "not_published" },
    });
  }
  const v = await versionRow(deps.db, row.id, row.publishedVersionId);
  return {
    datasetId: row.id,
    connectionId: row.connectionId,
    versionId: v.id,
    number: v.number,
    query: v.queryText,
    definition: readDefinition(v.definition),
    source: "published",
  };
}
