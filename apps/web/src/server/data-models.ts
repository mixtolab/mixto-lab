/**
 * Saved data models (F5a task 3, ADR 0239): drafts, published versions that do not change, going
 * back to an earlier one and verified marks on their measures.
 *
 * - The document is `data-model` (ADR 0225). A named metric is a measure of its own, so it is
 *   versioned and returned with the model, whole or one by one.
 * - Each person has their **draft**. Publishing a version touches nobody's draft; leaving here the
 *   measures of a page adds them to that of whoever does it (`addDataModelMeasures`).
 * - Seeing and editing asks for `query.edit` in each dataset the model names. Publishing and
 *   deleting also ask to see everything there is in the connections of those datasets, the earlier
 *   ones and those of now. Changing `openTables` asks for `data_access.manage`, and stays in the
 *   audit.
 * - The verified mark is not turned off by hand when something changes: on reading, what was
 *   verified is compared with what is published today, and if the measure calculates something else
 *   it is left «por revisar».
 */
import type { SqlDialect } from "@mixto/connectors";
import {
  type Actor,
  AppError,
  assertCan,
  can,
  type DatasetDefinition,
  datasetDefinitionDocument,
  isUuid,
  type QuestionFormulas,
} from "@mixto/core";
import {
  checkDataModelDatasets,
  DATA_MODEL_DESCRIPTION_MAX_LENGTH,
  DATA_MODEL_NAME_MAX_LENGTH,
  DATA_MODEL_NOTE_MAX_LENGTH,
  type DataModel,
  type DataModelMeasure,
  type DataModelMeasureSettings,
  type DataModelProblem,
  dataModelDatasetIds,
  dataModelDocument,
  dataModelMeasureBasis,
  dataModelMeasureSettings,
  dataModelMeasureTables,
  dataModelOpened,
  emptyDataModel,
  serializeDataModel,
  validateDataModel,
} from "@mixto/core/data-model";
import { withMeasureNames } from "@mixto/core/formula";
import {
  connection,
  type Database,
  type DatabaseExecutor,
  dataModel,
  dataModelDraft,
  dataModelVerification,
  dataModelVersion,
  dataset,
  datasetVersion,
  findActor,
  page,
  pageVersion,
  recordAudit,
  user,
  workspace,
} from "@mixto/db";
import { parseTemplate } from "@mixto/query";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { askedNames, nameFor } from "@/lib/model-editor/document";
import { type ModelStart, type TwoTables, withTwoTables } from "@/lib/model-map/changes";
import { relationNames } from "@/lib/model-map/questions";
import { assertFullConnectionAccess } from "./data-access";
import type { DatasetUsageProvider } from "./datasets";
import { isUniqueViolation } from "./db-errors";
import { versionDeclaresModel } from "./page-models";
import { stable } from "./query-cache";

export interface DataModelDeps {
  db: Database;
  /**
   * The dialect in which the query of a dataset of this connector is written, or of the store with
   * `null` (a dataset that reads from others, ADR 0275); `null` if it is not known.
   */
  dialectOf: (connectorId: string | null) => SqlDialect | null;
}

export interface DataModelTarget {
  workspaceId: string;
  modelId: string;
}

export interface DataModelSummary {
  id: string;
  name: string;
  description: string | null;
  published: { versionId: string; number: number; at: Date } | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DataModelDraftState {
  modelId: string;
  document: DataModel;
  baseVersionId: string | null;
  revision: number;
  /** It differs from its base version (or has none). */
  dirty: boolean;
  /** What today prevents saving it as a version, looking at the published datasets. */
  problems: readonly DataModelProblem[];
  updatedAt: Date;
}

export interface DataModelVersionSummary {
  id: string;
  number: number;
  authorName: string | null;
  note: string | null;
  createdAt: Date;
  published: boolean;
}

export interface DataModelVersionDetail extends DataModelVersionSummary {
  document: DataModel;
}

export type MeasureVerificationStatus = "verified" | "needs_review";

export interface MeasureSummary {
  name: string;
  measure: DataModelMeasure;
  /** The published version of each dataset it depends on. Verifying returns it as is. */
  datasetVersions: Record<string, string | null>;
  /** The workspace settings it is calculated with today. Verifying returns them as is. */
  workspaceSettings: DataModelMeasureSettings;
  /** `null`: nobody has verified it. */
  verification: {
    status: MeasureVerificationStatus;
    verifiedByName: string | null;
    verifiedAt: Date;
    /** The model version that was looked at on verifying. */
    versionNumber: number;
  } | null;
}

export interface MeasureHistoryEntry {
  versionId: string;
  number: number;
  authorName: string | null;
  note: string | null;
  createdAt: Date;
  /** `null`: from this version the measure is no longer there. */
  measure: DataModelMeasure | null;
}

const notFound = () => new AppError("not_found", "Data model not found");
const versionNotFound = () => new AppError("not_found", "Version not found");
const measureNotFound = () => new AppError("not_found", "Measure not found");

function invalid(field: string, problem: string, message: string): AppError {
  return new AppError("validation_failed", message, {
    details: { reason: "invalid_fields", problems: [{ field, problem }] },
  });
}

function invalidModel(problems: readonly DataModelProblem[]): AppError {
  return new AppError("validation_failed", "The data model is not valid", {
    details: { reason: "invalid_model", problems },
  });
}

const alreadyJoined = () =>
  new AppError("conflict", "The tables are already joined", {
    details: { reason: "already_joined" },
  });

function staleDraft(revision?: number): AppError {
  return new AppError("conflict", "The draft changed since it was loaded", {
    details: { reason: "stale_draft", ...(revision === undefined ? {} : { revision }) },
  });
}

// ── Permissions ───────────────────────────────────────────────────────────────────────────

/** Reads again whoever asks and checks that they can edit queries. Returns their actor of today. */
async function assertEditor(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<Actor> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "query.edit", { type: "query", workspaceId });
  if (current === null) throw new AppError("forbidden", "Not allowed: query.edit");
  return current;
}

/**
 * Reads again whoever asks and checks that they can use the data. Without `query.edit` they reach
 * the published models and nothing of what is being written (ADR 0393): `writes` says which of the two.
 */
async function assertReader(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<{ current: Actor; writes: boolean }> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "query.use", { type: "query", workspaceId });
  if (current === null) throw new AppError("forbidden", "Not allowed: query.use");
  return { current, writes: can(current, "query.edit", { type: "query", workspaceId }) };
}

/** Whoever changes a model can edit queries in each dataset it names, and who sees it can use them. */
function assertOverDatasets(
  actor: Actor,
  workspaceId: string,
  model: DataModel,
  permission: "query.edit" | "query.use" = "query.edit",
): void {
  for (const id of dataModelDatasetIds(model)) {
    assertCan(actor, permission, { type: "query", workspaceId, id });
  }
}

export interface ModelDatasetRow {
  id: string;
  /** `null`: it reads from other datasets (ADR 0275); its data comes from their connections. */
  connectionId: string | null;
  connectorId: string | null;
  /** `null`: without a published version. */
  published: { versionId: string; query: string; definition: DatasetDefinition } | null;
}

/** The workspace datasets among those asked for, with what they have published. */
export async function datasetsOf(
  db: DatabaseExecutor,
  workspaceId: string,
  ids: readonly string[],
): Promise<Map<string, ModelDatasetRow>> {
  const wanted = [...new Set(ids.filter(isUuid))];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({
      id: dataset.id,
      connectionId: dataset.connectionId,
      connectorId: connection.connectorId,
      versionId: datasetVersion.id,
      query: datasetVersion.queryText,
      definition: datasetVersion.definition,
    })
    .from(dataset)
    .leftJoin(connection, eq(connection.id, dataset.connectionId))
    .leftJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(and(eq(dataset.workspaceId, workspaceId), inArray(dataset.id, wanted)));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        connectionId: row.connectionId,
        connectorId: row.connectorId,
        published:
          row.versionId === null || row.query === null
            ? null
            : {
                versionId: row.versionId,
                query: row.query,
                definition: datasetDefinitionDocument.parse(row.definition).value,
              },
      },
    ]),
  );
}

/**
 * The connections the data of what those references name comes from, direct and indirect, without
 * repeating. `null` if some of the origins is no longer there or has no published version: then it
 * is not known where it comes from.
 */
export async function originConnections(
  db: DatabaseExecutor,
  workspaceId: string,
  references: readonly { datasetId: string }[],
): Promise<string[] | null> {
  const found = new Set<string>();
  const seen = new Set<string>();
  const pending = references.map((reference) => reference.datasetId);
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const [row] = isUuid(id)
      ? await db
          .select({ connectionId: dataset.connectionId, definition: datasetVersion.definition })
          .from(dataset)
          .leftJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
          .where(and(eq(dataset.id, id), eq(dataset.workspaceId, workspaceId)))
      : [];
    if (!row || row.definition === null) return null;
    if (row.connectionId !== null) found.add(row.connectionId);
    else {
      const deeper = datasetDefinitionDocument.parse(row.definition).value.references;
      if (deeper.length === 0) return null;
      pending.push(...deeper.map((reference) => reference.datasetId));
    }
  }
  return [...found].sort();
}

/** The connections a dataset's data comes from: its own, or those of its origins. */
export async function connectionsOf(
  db: DatabaseExecutor,
  workspaceId: string,
  row: ModelDatasetRow,
): Promise<string[] | null> {
  if (row.connectionId !== null) return [row.connectionId];
  if (row.published === null) return null;
  return originConnections(db, workspaceId, row.published.definition.references);
}

/**
 * Demands seeing everything there is in the connections of the datasets of these models. Of one
 * that reads from others, in those of its origins.
 */
async function assertFullAccessTo(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  models: readonly DataModel[],
): Promise<void> {
  const found = await datasetsOf(db, workspaceId, models.flatMap(dataModelDatasetIds));
  const connections = new Set<string>();
  for (const row of found.values()) {
    const own = await connectionsOf(db, workspaceId, row);
    if (own === null) {
      throw new AppError("conflict", "A dataset this one reads from is not available", {
        details: { reason: "source_missing" },
      });
    }
    for (const connectionId of own) connections.add(connectionId);
  }
  for (const connectionId of connections) {
    await assertFullConnectionAccess(db, actor, { workspaceId, connectionId });
  }
}

/**
 * The tables whose dataset filters by who asks (`{{user.*}}`): in a model they do not serve (ADR
 * 0225, point 1). If the query cannot be read, it counts as if it did.
 */
export function personTables(
  deps: Pick<DataModelDeps, "dialectOf">,
  model: DataModel,
  datasets: ReadonlyMap<string, ModelDatasetRow>,
): string[] {
  return Object.entries(model.tables)
    .filter(([, table]) => {
      const found = datasets.get(table.datasetId);
      if (!found?.published) return false;
      const dialect = deps.dialectOf(found.connectorId);
      if (dialect === null) return true;
      const template = parseTemplate(found.published.query, dialect);
      return template.contextVariables.some((name) => name.startsWith("user."));
    })
    .map(([name]) => name)
    .sort();
}

function assertNoPersonTables(
  deps: Pick<DataModelDeps, "dialectOf">,
  model: DataModel,
  datasets: ReadonlyMap<string, ModelDatasetRow>,
): void {
  const tables = personTables(deps, model, datasets);
  if (tables.length === 0) return;
  throw new AppError("validation_failed", "A dataset of the model filters by who is asking", {
    details: { reason: "dataset_uses_person_variables", tables },
  });
}

/** What prevents saving this model as a version, against what its datasets have published. */
async function datasetProblems(
  db: DatabaseExecutor,
  workspaceId: string,
  model: DataModel,
  datasets: ReadonlyMap<string, ModelDatasetRow>,
): Promise<readonly DataModelProblem[]> {
  // An amount that does not say its currency is in that of the workspace: a formula may join it
  // with another.
  const [space] = await db
    .select({ currency: workspace.currency })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  const definitions = new Map(
    [...datasets.values()].flatMap((one) =>
      one.published ? [[one.id, one.published.definition] as const] : [],
    ),
  );
  return checkDataModelDatasets(model, definitions, space?.currency ?? null).problems;
}

// ── Rows ──────────────────────────────────────────────────────────────────────────────

async function findRow(db: DatabaseExecutor, target: DataModelTarget, lock = false) {
  if (!isUuid(target.modelId) || !isUuid(target.workspaceId)) throw notFound();
  const query = db
    .select()
    .from(dataModel)
    .where(and(eq(dataModel.id, target.modelId), eq(dataModel.workspaceId, target.workspaceId)));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw notFound();
  return row;
}

type ModelRow = Awaited<ReturnType<typeof findRow>>;

async function versionRow(db: DatabaseExecutor, modelId: string, versionId: string) {
  if (!isUuid(versionId)) throw versionNotFound();
  const [row] = await db
    .select()
    .from(dataModelVersion)
    .where(and(eq(dataModelVersion.modelId, modelId), eq(dataModelVersion.id, versionId)));
  if (!row) throw versionNotFound();
  return row;
}

async function publishedModel(db: DatabaseExecutor, row: ModelRow): Promise<DataModel | null> {
  if (row.publishedVersionId === null) return null;
  return read((await versionRow(db, row.id, row.publishedVersionId)).document);
}

/**
 * What is published of a workspace model; `null` if it has no published version. It looks at no
 * permissions: the caller does.
 */
export async function publishedDataModel(
  db: DatabaseExecutor,
  target: DataModelTarget,
): Promise<{ versionId: string; model: DataModel } | null> {
  const row = await findRow(db, target);
  const model = await publishedModel(db, row);
  if (model === null || row.publishedVersionId === null) return null;
  return { versionId: row.publishedVersionId, model };
}

/**
 * What is published of each workspace model among those asked for: `null` if it has no published
 * version; the one not in the workspace does not appear. With `lock`, their rows are left taken
 * until the end of the transaction, in id order: deleting one waits. It looks at no permissions:
 * the caller does.
 */
export async function publishedDataModels(
  db: DatabaseExecutor,
  workspaceId: string,
  ids: readonly string[],
  lock = false,
): Promise<Map<string, DataModel | null>> {
  const wanted = [...new Set(ids.filter(isUuid))];
  if (wanted.length === 0) return new Map();
  const query = db
    .select()
    .from(dataModel)
    .where(and(eq(dataModel.workspaceId, workspaceId), inArray(dataModel.id, wanted)))
    .orderBy(asc(dataModel.id));
  const rows = lock ? await query.for("share") : await query;
  const found = new Map<string, DataModel | null>();
  for (const row of rows) found.set(row.id, await publishedModel(db, row));
  return found;
}

/** Reads a saved document, in today's version. A newer version is rejected. */
const read = (raw: unknown): DataModel => dataModelDocument.parse(raw).value;

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(stable(a)) === JSON.stringify(stable(b));

async function draftRow(db: DatabaseExecutor, modelId: string, userId: string, lock = false) {
  const query = db
    .select()
    .from(dataModelDraft)
    .where(and(eq(dataModelDraft.modelId, modelId), eq(dataModelDraft.userId, userId)));
  const [row] = lock ? await query.for("update") : await query;
  return row;
}

async function namesOf(
  db: DatabaseExecutor,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(inArray(user.id, wanted));
  return new Map(rows.map((row) => [row.id, row.name]));
}

// ── Models ────────────────────────────────────────────────────────────────────────────

function cleanName(name: string): string {
  const clean = name.trim();
  if (clean === "") throw invalid("name", "required", "A name is required");
  if ([...clean].length > DATA_MODEL_NAME_MAX_LENGTH) {
    throw invalid("name", "too_long", "The name is too long");
  }
  return clean;
}

function cleanText(field: string, value: string | null | undefined, max: number): string | null {
  const clean = value?.trim() ?? "";
  if ([...clean].length > max) throw invalid(field, "too_long", `The ${field} is too long`);
  return clean === "" ? null : clean;
}

function nameTaken(error: unknown): unknown {
  return isUniqueViolation(error, "data_model_workspace_name_idx")
    ? new AppError("conflict", "A data model with that name already exists", {
        details: { reason: "name_taken" },
      })
    : error;
}

async function summaries(
  db: DatabaseExecutor,
  workspaceId: string,
  modelId?: string,
): Promise<DataModelSummary[]> {
  const rows = await db
    .select({
      id: dataModel.id,
      name: dataModel.name,
      description: dataModel.description,
      createdAt: dataModel.createdAt,
      updatedAt: dataModel.updatedAt,
      versionId: dataModelVersion.id,
      number: dataModelVersion.number,
      at: dataModelVersion.createdAt,
    })
    .from(dataModel)
    .leftJoin(dataModelVersion, eq(dataModelVersion.id, dataModel.publishedVersionId))
    .where(
      and(
        eq(dataModel.workspaceId, workspaceId),
        ...(modelId === undefined ? [] : [eq(dataModel.id, modelId)]),
      ),
    )
    .orderBy(asc(sql`lower(${dataModel.name})`), asc(dataModel.id));
  return rows.map(({ versionId, number, at, ...row }) => ({
    ...row,
    published:
      versionId === null || number === null || at === null ? null : { versionId, number, at },
  }));
}

export async function listDataModels(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<DataModelSummary[]> {
  const { writes } = await assertReader(deps.db, actor, workspaceId);
  const all = await summaries(deps.db, workspaceId);
  return writes ? all : all.filter((one) => one.published !== null);
}

/**
 * Every model with what whoever asks would see of it: what is published or, while nothing is, their
 * draft and, without one, the last version. It writes nothing. `null` if there is nothing yet, or if
 * it names a dataset they cannot use. Whoever only uses the data has the published ones and no other.
 */
export async function seenDataModels(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<(DataModelSummary & { document: DataModel | null })[]> {
  const { current, writes } = await assertReader(deps.db, actor, workspaceId);
  const all = await summaries(deps.db, workspaceId);
  const listed = writes ? all : all.filter((one) => one.published !== null);
  if (listed.length === 0) return [];
  const versions = listed.flatMap((one) => (one.published ? [one.published.versionId] : []));
  const pending = listed.flatMap((one) => (one.published ? [] : [one.id]));
  const [published, drafts, last] = await Promise.all([
    versions.length === 0
      ? []
      : deps.db
          .select({ modelId: dataModelVersion.modelId, document: dataModelVersion.document })
          .from(dataModelVersion)
          .where(inArray(dataModelVersion.id, versions)),
    pending.length === 0
      ? []
      : deps.db
          .select({ modelId: dataModelDraft.modelId, document: dataModelDraft.document })
          .from(dataModelDraft)
          .where(
            and(inArray(dataModelDraft.modelId, pending), eq(dataModelDraft.userId, actor.userId)),
          ),
    pending.length === 0
      ? []
      : deps.db
          .selectDistinctOn([dataModelVersion.modelId], {
            modelId: dataModelVersion.modelId,
            document: dataModelVersion.document,
          })
          .from(dataModelVersion)
          .where(inArray(dataModelVersion.modelId, pending))
          .orderBy(dataModelVersion.modelId, desc(dataModelVersion.number)),
  ]);
  const documents = new Map([...last, ...drafts, ...published].map((one) => [one.modelId, one]));
  return listed.map((one) => {
    const found = documents.get(one.id);
    if (found === undefined) return { ...one, document: null };
    const document = read(found.document);
    const sees = dataModelDatasetIds(document).every((id) =>
      can(current, "query.use", { type: "query", workspaceId, id }),
    );
    return { ...one, document: sees ? document : null };
  });
}

export async function getDataModel(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  target: DataModelTarget,
): Promise<DataModelSummary> {
  const { writes } = await assertReader(deps.db, actor, target.workspaceId);
  await findRow(deps.db, target);
  const [found] = await summaries(deps.db, target.workspaceId, target.modelId);
  if (!found || (!writes && found.published === null)) throw notFound();
  return found;
}

export async function createDataModel(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  input: { workspaceId: string; name: string; description?: string | null | undefined },
): Promise<DataModelSummary> {
  const name = cleanName(input.name);
  const description = cleanText(
    "description",
    input.description,
    DATA_MODEL_DESCRIPTION_MAX_LENGTH,
  );
  try {
    return await deps.db.transaction(async (tx) => {
      await assertEditor(tx, actor, input.workspaceId);
      const [row] = await tx
        .insert(dataModel)
        .values({ workspaceId: input.workspaceId, name, description, createdBy: actor.userId })
        .returning();
      if (!row) throw new AppError("internal", "The data model was not saved");
      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: actor.userId,
        action: "data_model.created",
        entityType: "data_model",
        entityId: row.id,
        after: { name },
      });
      const [summary] = await summaries(tx, row.workspaceId, row.id);
      if (!summary) throw new AppError("internal", "The data model was not saved");
      return summary;
    });
  } catch (error) {
    throw nameTaken(error);
  }
}

export async function updateDataModel(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  change: DataModelTarget & { name?: string; description?: string | null },
): Promise<DataModelSummary> {
  const name = change.name === undefined ? undefined : cleanName(change.name);
  const description =
    change.description === undefined
      ? undefined
      : cleanText("description", change.description, DATA_MODEL_DESCRIPTION_MAX_LENGTH);
  try {
    return await deps.db.transaction(async (tx) => {
      await assertEditor(tx, actor, change.workspaceId);
      const row = await findRow(tx, change, true);
      const next = {
        name: name ?? row.name,
        description: description === undefined ? row.description : description,
      };
      if (next.name !== row.name || next.description !== row.description) {
        await tx.update(dataModel).set(next).where(eq(dataModel.id, row.id));
        await recordAudit(tx, {
          workspaceId: row.workspaceId,
          actorId: actor.userId,
          action: "data_model.updated",
          entityType: "data_model",
          entityId: row.id,
          before: { name: row.name, description: row.description },
          after: next,
        });
      }
      const [summary] = await summaries(tx, row.workspaceId, row.id);
      if (!summary) throw notFound();
      return summary;
    });
  } catch (error) {
    throw nameTaken(error);
  }
}

/** Deletes the model with its versions, drafts and marks. */
export async function deleteDataModel(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  target: DataModelTarget,
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, target.workspaceId);
    const row = await findRow(tx, target, true);
    // Others use what was published: whoever does not see everything behind it does not delete it.
    const published = await publishedModel(tx, row);
    if (published) {
      assertOverDatasets(current, row.workspaceId, published);
      await assertFullAccessTo(tx, current, row.workspaceId, [published]);
    }
    // A published page that uses it would stop showing its figures. It is looked at with the model
    // lock taken: publishing a page takes it for share.
    const using = await tx
      .select({ id: page.id })
      .from(page)
      .innerJoin(pageVersion, eq(pageVersion.id, page.publishedVersionId))
      .where(
        and(
          eq(page.workspaceId, row.workspaceId),
          // A deleted page holds nothing back (ADR 0252).
          isNull(page.deletedAt),
          versionDeclaresModel(row.id),
        ),
      );
    if (using.length > 0) {
      throw new AppError("conflict", "Published pages use the data model", {
        details: { reason: "model_in_use", pages: using.length },
      });
    }
    await tx.delete(dataModel).where(eq(dataModel.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "data_model.deleted",
      entityType: "data_model",
      entityId: row.id,
      before: { name: row.name },
      after: null,
    });
  });
}

// ── Draft ───────────────────────────────────────────────────────────────────────────

async function draftState(
  db: DatabaseExecutor,
  row: ModelRow,
  draft: NonNullable<Awaited<ReturnType<typeof draftRow>>>,
): Promise<DataModelDraftState> {
  const document = read(draft.document);
  const base =
    draft.baseVersionId === null
      ? null
      : read((await versionRow(db, row.id, draft.baseVersionId)).document);
  const datasets = await datasetsOf(db, row.workspaceId, dataModelDatasetIds(document));
  return {
    modelId: row.id,
    document,
    baseVersionId: draft.baseVersionId,
    revision: draft.revision,
    dirty: base === null || !same(document, base),
    problems: await datasetProblems(db, row.workspaceId, document, datasets),
    updatedAt: draft.updatedAt,
  };
}

/**
 * The draft of whoever asks; if they have none, it is built from what is published, the last version
 * or empty.
 */
async function ensureDraft(db: DatabaseExecutor, row: ModelRow, userId: string) {
  const existing = await draftRow(db, row.id, userId, true);
  if (existing) return existing;
  const [base] =
    row.publishedVersionId === null
      ? await db
          .select()
          .from(dataModelVersion)
          .where(eq(dataModelVersion.modelId, row.id))
          .orderBy(desc(dataModelVersion.number))
          .limit(1)
      : [await versionRow(db, row.id, row.publishedVersionId)];
  const document = serializeDataModel(base ? read(base.document) : emptyDataModel());
  await db
    .insert(dataModelDraft)
    .values({
      workspaceId: row.workspaceId,
      modelId: row.id,
      userId,
      baseVersionId: base?.id ?? null,
      schemaVersion: document.schemaVersion,
      document,
      revision: 1,
    })
    .onConflictDoNothing();
  const draft = await draftRow(db, row.id, userId, true);
  if (!draft) throw new AppError("internal", "The draft was not saved");
  return draft;
}

export async function openDataModelDraft(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  target: DataModelTarget,
): Promise<DataModelDraftState> {
  return deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, target.workspaceId);
    const row = await findRow(tx, target);
    const state = await draftState(tx, row, await ensureDraft(tx, row, actor.userId));
    assertOverDatasets(current, row.workspaceId, state.document);
    return state;
  });
}

async function writeDraft(
  db: DatabaseExecutor,
  draft: NonNullable<Awaited<ReturnType<typeof draftRow>>>,
  change: { model: DataModel; baseVersionId?: string | null },
) {
  const document = serializeDataModel(change.model);
  const [updated] = await db
    .update(dataModelDraft)
    .set({
      document,
      schemaVersion: document.schemaVersion,
      revision: draft.revision + 1,
      ...(change.baseVersionId === undefined ? {} : { baseVersionId: change.baseVersionId }),
    })
    .where(and(eq(dataModelDraft.modelId, draft.modelId), eq(dataModelDraft.userId, draft.userId)))
    .returning();
  if (!updated) throw new AppError("internal", "The draft was not saved");
  return updated;
}

/** Saves the draft of whoever asks. It does not create a version: it is the working copy. */
/**
 * What enters the draft new has to be a dataset of this workspace. One that was already there and
 * was deleted afterwards stays, and comes out as a problem of the draft.
 */
async function assertKnownDatasets(
  db: DatabaseExecutor,
  workspaceId: string,
  before: DataModel,
  after: DataModel,
): Promise<void> {
  const kept = new Set(dataModelDatasetIds(before));
  const ids = dataModelDatasetIds(after);
  const here = await datasetsOf(db, workspaceId, ids);
  // The check only looks at which ids there are: the columns of each one do not matter here.
  const none: Pick<DatasetDefinition, "columns" | "parameters"> = { columns: [], parameters: [] };
  const known = new Map(
    ids.filter((id) => kept.has(id) || here.has(id)).map((id) => [id, none] as const),
  );
  const foreign = checkDataModelDatasets(after, known).problems.filter(
    (problem) => problem.reason === "unknown_dataset",
  );
  if (foreign.length > 0) throw invalidModel(foreign);
}

export async function saveDataModelDraft(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  change: DataModelTarget & { document: unknown; expectedRevision: number },
): Promise<DataModelDraftState> {
  const checked = validateDataModel(change.document);
  if (!checked.ok) throw invalidModel(checked.problems);
  return deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, change.workspaceId);
    assertOverDatasets(current, change.workspaceId, checked.model);
    const row = await findRow(tx, change);
    const draft = await draftRow(tx, row.id, actor.userId, true);
    if (!draft) throw new AppError("not_found", "Draft not found");
    if (draft.revision !== change.expectedRevision) throw staleDraft(draft.revision);
    // A draft written by a newer version of the app is not saved over.
    const before = read(draft.document);
    await assertKnownDatasets(tx, row.workspaceId, before, checked.model);
    return draftState(tx, row, await writeDraft(tx, draft, { model: checked.model }));
  });
}

/**
 * A document nobody saved yet, checked as if it were going to be published, to ask it (ADR 0360). It
 * saves nothing, and it opens nothing: which tables whoever cannot see a row may count is decided by
 * whoever administers the access when publishing, so what is published today rules here.
 */
export async function draftedDataModel(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  target: DataModelTarget & { document: unknown },
): Promise<DataModel> {
  const checked = validateDataModel(target.document);
  if (!checked.ok) throw invalidModel(checked.problems);
  const { model } = checked;
  const current = await assertEditor(deps.db, actor, target.workspaceId);
  assertOverDatasets(current, target.workspaceId, model);
  const published = await publishedDataModel(deps.db, target);
  const datasets = await datasetsOf(deps.db, target.workspaceId, dataModelDatasetIds(model));
  const problems = await datasetProblems(deps.db, target.workspaceId, model, datasets);
  if (problems.length > 0) throw invalidModel(problems);
  const opened = published?.model.openTables ?? [];
  return {
    ...model,
    openTables: opened.filter(({ table }) => {
      const before = published?.model.tables[table]?.datasetId;
      return before !== undefined && model.tables[table]?.datasetId === before;
    }),
  };
}

// ── Versions ──────────────────────────────────────────────────────────────────────────

type VersionRow = Awaited<ReturnType<typeof versionRow>>;

function versionSummary(
  version: VersionRow,
  names: ReadonlyMap<string, string>,
  publishedId: string | null,
): DataModelVersionSummary {
  return {
    id: version.id,
    number: version.number,
    authorName: version.authorId === null ? null : (names.get(version.authorId) ?? null),
    note: version.note,
    createdAt: version.createdAt,
    published: version.id === publishedId,
  };
}

/** All the versions, from the newest to the oldest. */
export async function listDataModelVersions(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  target: DataModelTarget,
): Promise<DataModelVersionSummary[]> {
  await assertEditor(deps.db, actor, target.workspaceId);
  const row = await findRow(deps.db, target);
  const rows = await deps.db
    .select()
    .from(dataModelVersion)
    .where(eq(dataModelVersion.modelId, row.id))
    .orderBy(desc(dataModelVersion.number));
  const names = await namesOf(
    deps.db,
    rows.map((one) => one.authorId),
  );
  return rows.map((one) => versionSummary(one, names, row.publishedVersionId));
}

export async function getDataModelVersion(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  target: DataModelTarget & { versionId: string },
): Promise<DataModelVersionDetail> {
  const { current, writes } = await assertReader(deps.db, actor, target.workspaceId);
  const row = await findRow(deps.db, target);
  // For whoever only uses the data, the only one there is is the published one.
  if (!writes && row.publishedVersionId !== target.versionId) throw notFound();
  const version = await versionRow(deps.db, row.id, target.versionId);
  const document = read(version.document);
  assertOverDatasets(current, row.workspaceId, document, "query.use");
  const names = await namesOf(deps.db, [version.authorId]);
  return { ...versionSummary(version, names, row.publishedVersionId), document };
}

/**
 * Publishes a version: from now on it is the one that answers questions. Publishing one older than
 * the current one is going back to it, and is noted that way.
 */
async function publishRow(
  tx: DatabaseExecutor,
  deps: Pick<DataModelDeps, "dialectOf">,
  actor: Actor,
  row: ModelRow,
  version: VersionRow,
): Promise<void> {
  const model = read(version.document);
  const previousVersion =
    row.publishedVersionId === null ? null : await versionRow(tx, row.id, row.publishedVersionId);
  const previous = previousVersion === null ? null : read(previousVersion.document);
  const models = previous === null ? [model] : [model, previous];
  for (const one of models) assertOverDatasets(actor, row.workspaceId, one);
  await assertFullAccessTo(tx, actor, row.workspaceId, models);
  // A dataset may have changed since the version was saved: it is looked at again.
  assertNoPersonTables(
    deps,
    model,
    await datasetsOf(tx, row.workspaceId, dataModelDatasetIds(model)),
  );
  const before = previous === null ? [] : dataModelOpened(previous);
  const after = dataModelOpened(model);
  if (!same(before, after)) {
    assertCan(actor, "data_access.manage", { type: "workspace", workspaceId: row.workspaceId });
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "data_model.open_tables_changed",
      entityType: "data_model",
      entityId: row.id,
      before: { open: before },
      after: { open: after },
    });
  }
  await tx
    .update(dataModel)
    .set({ publishedVersionId: version.id })
    .where(eq(dataModel.id, row.id));
  await recordAudit(tx, {
    workspaceId: row.workspaceId,
    actorId: actor.userId,
    action: "data_model.published",
    entityType: "data_model",
    entityId: row.id,
    before:
      previousVersion === null ? null : { id: previousVersion.id, number: previousVersion.number },
    after: {
      versionId: version.id,
      number: version.number,
      rollback: previousVersion !== null && version.number < previousVersion.number,
    },
  });
}

/** Writes a version after the last one, once it is known that its datasets hold it. */
async function insertVersion(
  tx: DatabaseExecutor,
  deps: Pick<DataModelDeps, "dialectOf">,
  actor: Actor,
  row: ModelRow,
  { model, note }: { model: DataModel; note: string | null },
): Promise<VersionRow> {
  const datasets = await datasetsOf(tx, row.workspaceId, dataModelDatasetIds(model));
  const problems = await datasetProblems(tx, row.workspaceId, model, datasets);
  if (problems.length > 0) throw invalidModel(problems);
  assertNoPersonTables(deps, model, datasets);
  const [latest] = await tx
    .select({ number: dataModelVersion.number })
    .from(dataModelVersion)
    .where(eq(dataModelVersion.modelId, row.id))
    .orderBy(desc(dataModelVersion.number))
    .limit(1);
  const number = (latest?.number ?? 0) + 1;
  const document = serializeDataModel(model);
  const [version] = await tx
    .insert(dataModelVersion)
    .values({
      workspaceId: row.workspaceId,
      modelId: row.id,
      number,
      schemaVersion: document.schemaVersion,
      document,
      datasetIds: dataModelDatasetIds(model),
      authorId: actor.userId,
      note,
    })
    .returning();
  if (!version) throw new AppError("internal", "The version was not saved");
  await recordAudit(tx, {
    workspaceId: row.workspaceId,
    actorId: actor.userId,
    action: "data_model.version_saved",
    entityType: "data_model",
    entityId: row.id,
    after: { versionId: version.id, number, note },
  });
  return version;
}

/** Saves the draft of whoever asks as a new version, and publishes it if asked. */
export async function saveDataModelVersion(
  deps: DataModelDeps,
  actor: Actor,
  input: DataModelTarget & {
    expectedRevision?: number | undefined;
    note?: string | null | undefined;
    publish?: boolean | undefined;
  },
): Promise<{ version: DataModelVersionSummary; created: boolean; published: boolean }> {
  const note = cleanText("note", input.note, DATA_MODEL_NOTE_MAX_LENGTH);
  return deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, input.workspaceId);
    // The model lock orders the version numbers and the publications.
    const row = await findRow(tx, input, true);
    const draft = await draftRow(tx, row.id, actor.userId, true);
    if (!draft) throw new AppError("not_found", "Draft not found");
    if (input.expectedRevision !== undefined && draft.revision !== input.expectedRevision) {
      throw staleDraft(draft.revision);
    }
    const model = read(draft.document);
    assertOverDatasets(current, row.workspaceId, model);
    const base =
      draft.baseVersionId === null ? null : await versionRow(tx, row.id, draft.baseVersionId);

    let created = true;
    let version: VersionRow;
    if (base !== null && same(model, read(base.document))) {
      created = false;
      version = base;
    } else {
      version = await insertVersion(tx, deps, current, row, { model, note });
      await tx
        .update(dataModelDraft)
        .set({ baseVersionId: version.id })
        .where(and(eq(dataModelDraft.modelId, row.id), eq(dataModelDraft.userId, actor.userId)));
    }
    let published = row.publishedVersionId === version.id;
    if (input.publish === true && !published) {
      await publishRow(tx, deps, current, row, version);
      published = true;
    }
    const names = await namesOf(tx, [version.authorId]);
    return {
      version: versionSummary(version, names, published ? version.id : row.publishedVersionId),
      created,
      published,
    };
  });
}

/** A change that is published right away, over each document; `null` if it does not go in that one. */
type Extension = (to: DataModel) => ReturnType<typeof validateDataModel> | null;

/**
 * A version of what is published with something more and nothing else, published (ADR 0390 and 0391).
 * It does not go through the draft of whoever asks, which may have changes that are not ready; the
 * draft receives it so that publishing it later does not take it away.
 */
async function extendPublished<T>(
  deps: DataModelDeps,
  actor: Actor,
  input: DataModelTarget & {
    note?: string | null | undefined;
    /** What has to be true with it, or not at all: it is written in the same transaction. */
    settle?: ((tx: DatabaseExecutor) => Promise<void>) | undefined;
  },
  prepare: (
    tx: DatabaseExecutor,
    row: ModelRow,
    published: DataModel,
    drafted: DataModel | null,
  ) => Promise<{ readonly extend: Extension; readonly said: T }>,
): Promise<{ version: DataModelVersionSummary; said: T }> {
  const note = cleanText("note", input.note, DATA_MODEL_NOTE_MAX_LENGTH);
  return deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, input.workspaceId);
    // The model lock orders the version numbers, and with it two people cannot take the same name.
    const row = await findRow(tx, input, true);
    const published = await publishedModel(tx, row);
    if (published === null || row.publishedVersionId === null) throw versionNotFound();
    assertOverDatasets(current, row.workspaceId, published);
    const before = await versionRow(tx, row.id, row.publishedVersionId);
    const draft = await draftRow(tx, row.id, actor.userId, true);
    const drafted = draft === undefined ? null : read(draft.document);

    const { extend, said } = await prepare(tx, row, published, drafted);
    const checked = extend(published);
    if (checked === null) throw new AppError("internal", "The model was not extended");
    if (!checked.ok) throw invalidModel(checked.problems);
    const version = await insertVersion(tx, deps, current, row, { model: checked.model, note });
    await publishRow(tx, deps, current, row, version);

    if (draft !== undefined && drafted !== null) {
      const base =
        draft.baseVersionId === null ? null : await versionRow(tx, row.id, draft.baseVersionId);
      // Without changes of its own and not ahead of what was published, it follows it.
      const follows =
        base !== null && base.number <= before.number && same(drafted, read(base.document));
      const next = follows ? checked : extend(drafted);
      // One that took away what this needs keeps what it was doing: on publishing it, the person is
      // told which pages stop working.
      if (next?.ok === true) {
        const moves = follows || base?.id === before.id;
        await writeDraft(tx, draft, {
          model: next.model,
          ...(moves ? { baseVersionId: version.id } : {}),
        });
      }
    }
    await input.settle?.(tx);
    const authors = await namesOf(tx, [version.authorId]);
    return { version: versionSummary(version, authors, version.id), said };
  });
}

/** Leaves measures of a page in its model, for all the pages (ADR 0390). */
export async function addDataModelMeasures(
  deps: DataModelDeps,
  actor: Actor,
  input: DataModelTarget & {
    measures: QuestionFormulas;
    note?: string | null | undefined;
    settle?: ((tx: DatabaseExecutor) => Promise<void>) | undefined;
  },
): Promise<{ version: DataModelVersionSummary; names: Record<string, string> }> {
  const brought = Object.entries(input.measures);
  if (brought.length === 0) throw invalid("measures", "required", "A measure is required");
  const { version, said } = await extendPublished(
    deps,
    actor,
    input,
    async (_tx, _row, published, drafted) => {
      const taken = new Set([
        ...askedNames(published),
        ...(drafted === null ? [] : askedNames(drafted)),
      ]);
      const names = new Map<string, string>();
      for (const [own, { label }] of brought) {
        const name = nameFor(label, taken);
        names.set(own, name);
        taken.add(name);
      }
      const measures = Object.fromEntries(
        brought.map(([own, { kind, formula, ...said }]) => [
          names.get(own) ?? own,
          {
            ...said,
            value: { kind, formula: withMeasureNames(formula, (n) => names.get(n) ?? n) },
          },
        ]),
      );
      return {
        extend: (to) =>
          validateDataModel(
            serializeDataModel({ ...to, measures: { ...to.measures, ...measures } }),
          ),
        said: Object.fromEntries(names),
      };
    },
  );
  return { version, names: said };
}

/** Everything in a model that has a name, so that what goes in does not take one. */
const takenNames = (model: DataModel): string[] => [
  ...askedNames(model),
  ...relationNames(model),
  ...Object.keys(model.tables),
];

/**
 * Joins two tables in a model that is published, for all its pages (ADR 0391): the one that is not
 * there goes in, and a relation that looks up one from the other.
 */
export async function joinInDataModel(
  deps: DataModelDeps,
  actor: Actor,
  input: DataModelTarget & { tables: TwoTables; start: ModelStart },
): Promise<DataModelVersionSummary> {
  const { version } = await extendPublished(
    deps,
    actor,
    input,
    async (tx, row, published, drafted) => {
      const reserved = new Set([
        ...takenNames(published),
        ...(drafted === null ? [] : takenNames(drafted)),
      ]);
      const next = withTwoTables(published, input.tables, input.start, reserved);
      if (next === null) throw alreadyJoined();
      await assertKnownDatasets(tx, row.workspaceId, published, next);
      const more = <T>(after: Readonly<Record<string, T>>, before: Readonly<Record<string, T>>) =>
        Object.fromEntries(Object.entries(after).filter(([name]) => !Object.hasOwn(before, name)));
      const tables = more(next.tables, published.tables);
      const dimensions = more(next.dimensions, published.dimensions);
      const relations = more(next.relations, published.relations);
      return {
        // With the same names in both: what a page asks of one is the same in the other.
        extend: (to) => {
          // Somebody was already putting that table in their draft: it is left as they have it.
          const has = new Set(dataModelDatasetIds(to));
          if (Object.values(tables).some((one) => has.has(one.datasetId.toLowerCase())))
            return null;
          const time = to.time ?? next.time;
          return validateDataModel(
            serializeDataModel({
              ...to,
              tables: { ...to.tables, ...tables },
              dimensions: { ...to.dimensions, ...dimensions },
              relations: { ...to.relations, ...relations },
              ...(time === undefined ? {} : { time }),
            }),
          );
        },
        said: null,
      };
    },
  );
  return version;
}

/** A model that is born with two tables joined, published (ADR 0391). */
export async function createJoinedDataModel(
  deps: DataModelDeps,
  actor: Actor,
  input: { workspaceId: string; name: string; tables: TwoTables; start: ModelStart },
): Promise<DataModelSummary> {
  const { workspaceId, name } = input;
  const document = withTwoTables(emptyDataModel(), input.tables, input.start);
  if (document === null) throw alreadyJoined();
  const created = await createDataModel(deps, actor, { workspaceId, name });
  const target = { workspaceId, modelId: created.id };
  try {
    const draft = await openDataModelDraft(deps, actor, target);
    await saveDataModelDraft(deps, actor, {
      ...target,
      document: serializeDataModel(document),
      expectedRevision: draft.revision,
    });
    await saveDataModelVersion(deps, actor, { ...target, publish: true });
  } catch (error) {
    // Half a model is of no use to anyone. If it cannot be taken away either, the first failure is
    // the one that matters.
    await deleteDataModel(deps, actor, target).catch(() => undefined);
    throw error;
  }
  return getDataModel(deps, actor, target);
}

export async function publishDataModelVersion(
  deps: DataModelDeps,
  actor: Actor,
  target: DataModelTarget & { versionId: string },
): Promise<DataModelVersionSummary> {
  return deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, target.workspaceId);
    const row = await findRow(tx, target, true);
    const version = await versionRow(tx, row.id, target.versionId);
    if (row.publishedVersionId !== version.id) await publishRow(tx, deps, current, row, version);
    const names = await namesOf(tx, [version.authorId]);
    return versionSummary(version, names, version.id);
  });
}

/**
 * Puts a version in the draft of whoever asks, whole or only one measure. It does not change what
 * is published. Whole, if the draft has unsaved changes, `force` is asked for to overwrite them; a
 * single measure leaves the rest of the draft as it is.
 */
export async function restoreDataModelVersion(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  target: DataModelTarget & {
    versionId: string;
    measure?: string | undefined;
    force?: boolean | undefined;
  },
): Promise<DataModelDraftState> {
  return deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, target.workspaceId);
    const row = await findRow(tx, target);
    const version = await versionRow(tx, row.id, target.versionId);
    const old = read(version.document);
    assertOverDatasets(current, row.workspaceId, old);
    const draft = await ensureDraft(tx, row, actor.userId);
    const model = read(draft.document);
    if (target.measure === undefined) {
      const state = await draftState(tx, row, draft);
      // A draft without a base version has changes only if it is no longer empty.
      const changed = draft.baseVersionId === null ? !same(model, emptyDataModel()) : state.dirty;
      if (changed && target.force !== true) {
        throw new AppError("conflict", "The draft has changes that were not saved as a version", {
          details: { reason: "draft_has_changes" },
        });
      }
      return draftState(
        tx,
        row,
        await writeDraft(tx, draft, { model: old, baseVersionId: version.id }),
      );
    }
    const measure = Object.hasOwn(old.measures, target.measure)
      ? old.measures[target.measure]
      : undefined;
    if (measure === undefined) throw measureNotFound();
    // The earlier measure may name tables or relationships the draft no longer has.
    const checked = validateDataModel(
      serializeDataModel({
        ...model,
        measures: { ...model.measures, [target.measure]: measure },
      }),
    );
    if (!checked.ok) throw invalidModel(checked.problems);
    assertOverDatasets(current, row.workspaceId, checked.model);
    return draftState(tx, row, await writeDraft(tx, draft, { model: checked.model }));
  });
}

// ── Measures ────────────────────────────────────────────────────────────────────────────

/** The published version of each dataset a measure can depend on. */
function datasetVersionsOf(
  model: DataModel,
  measure: string,
  datasets: ReadonlyMap<string, ModelDatasetRow>,
): Record<string, string | null> {
  const ids = (dataModelMeasureTables(model, measure) ?? []).flatMap((name) => {
    const table = model.tables[name];
    return table ? [table.datasetId] : [];
  });
  return Object.fromEntries(
    [...new Set(ids)].sort().map((id) => [id, datasets.get(id)?.published?.versionId ?? null]),
  );
}

/** The workspace settings that can change the figure of a measure. */
async function settingsReader(db: DatabaseExecutor, workspaceId: string) {
  const [row] = await db
    .select({
      timezone: workspace.timezone,
      weekStart: workspace.weekStart,
      currency: workspace.currency,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (!row) throw new AppError("not_found", "Workspace not found");
  return (model: DataModel, measure: string): DataModelMeasureSettings => {
    const settings = dataModelMeasureSettings(model, measure, row);
    if (settings === null) throw measureNotFound();
    return settings;
  };
}

/** The measures of the published version, with their mark. */
export async function listDataModelMeasures(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  target: DataModelTarget,
): Promise<{ versionId: string | null; measures: MeasureSummary[] }> {
  const { current } = await assertReader(deps.db, actor, target.workspaceId);
  const row = await findRow(deps.db, target);
  const model = await publishedModel(deps.db, row);
  if (model === null) return { versionId: null, measures: [] };
  assertOverDatasets(current, row.workspaceId, model, "query.use");
  const datasets = await datasetsOf(deps.db, row.workspaceId, dataModelDatasetIds(model));
  const settingsOf = await settingsReader(deps.db, row.workspaceId);
  const marks = await deps.db
    .select({
      measure: dataModelVerification.measure,
      datasetVersions: dataModelVerification.datasetVersions,
      workspaceSettings: dataModelVerification.workspaceSettings,
      verifiedBy: dataModelVerification.verifiedBy,
      verifiedAt: dataModelVerification.verifiedAt,
      number: dataModelVersion.number,
      document: dataModelVersion.document,
    })
    .from(dataModelVerification)
    .innerJoin(dataModelVersion, eq(dataModelVersion.id, dataModelVerification.versionId))
    .where(eq(dataModelVerification.modelId, row.id));
  const names = await namesOf(
    deps.db,
    marks.map((mark) => mark.verifiedBy),
  );
  const byMeasure = new Map(marks.map((mark) => [mark.measure, mark]));
  const measures = Object.entries(model.measures)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, measure]): MeasureSummary => {
      const mark = byMeasure.get(name);
      const datasetVersions = datasetVersionsOf(model, name, datasets);
      const workspaceSettings = settingsOf(model, name);
      const seen = { name, measure, datasetVersions, workspaceSettings };
      if (!mark) return { ...seen, verification: null };
      const holds =
        same(
          dataModelMeasureBasis(model, name),
          dataModelMeasureBasis(read(mark.document), name),
        ) &&
        same(mark.datasetVersions, datasetVersions) &&
        same(mark.workspaceSettings, workspaceSettings);
      return {
        ...seen,
        verification: {
          status: holds ? "verified" : "needs_review",
          verifiedByName: mark.verifiedBy === null ? null : (names.get(mark.verifiedBy) ?? null),
          verifiedAt: mark.verifiedAt,
          versionNumber: mark.number,
        },
      };
    });
  return { versionId: row.publishedVersionId, measures };
}

async function assertVerifier(db: DatabaseExecutor, actor: Actor, workspaceId: string) {
  const current = await assertEditor(db, actor, workspaceId);
  assertCan(current, "content.verify", { type: "workspace", workspaceId });
  return current;
}

/**
 * Marks as verified a measure of what is published. `versionId`, `datasetVersions` and
 * `workspaceSettings` are what whoever verifies has in sight: if another version of the model or of
 * some of its datasets was already published, or the workspace settings changed, it is rejected, so
 * as not to mark something nobody looked at.
 */
export async function verifyDataModelMeasure(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  target: DataModelTarget & {
    measure: string;
    versionId: string;
    datasetVersions: Readonly<Record<string, string | null>>;
    workspaceSettings: DataModelMeasureSettings;
  },
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const current = await assertVerifier(tx, actor, target.workspaceId);
    const row = await findRow(tx, target, true);
    const model = await publishedModel(tx, row);
    if (model === null || row.publishedVersionId !== target.versionId) {
      throw new AppError("conflict", "That is not the published version", {
        details: { reason: "stale_version" },
      });
    }
    const measure = Object.hasOwn(model.measures, target.measure)
      ? model.measures[target.measure]
      : undefined;
    if (measure === undefined) throw measureNotFound();
    if (measure.description === undefined) {
      throw invalid("description", "required", "A measure needs a description to be verified");
    }
    assertOverDatasets(current, row.workspaceId, model);
    // Whoever says the figure is right has to be able to see it whole.
    await assertFullAccessTo(tx, current, row.workspaceId, [model]);
    const datasets = await datasetsOf(tx, row.workspaceId, dataModelDatasetIds(model));
    const datasetVersions = datasetVersionsOf(model, target.measure, datasets);
    if (!same(datasetVersions, target.datasetVersions)) {
      throw new AppError("conflict", "A dataset of the measure was published again", {
        details: { reason: "stale_version" },
      });
    }
    const workspaceSettings = (await settingsReader(tx, row.workspaceId))(model, target.measure);
    if (!same(workspaceSettings, target.workspaceSettings)) {
      throw new AppError("conflict", "The workspace settings changed", {
        details: { reason: "stale_version" },
      });
    }
    const mark = {
      versionId: target.versionId,
      datasetVersions,
      workspaceSettings,
      verifiedBy: actor.userId,
      verifiedAt: new Date(),
    };
    await tx
      .insert(dataModelVerification)
      .values({
        workspaceId: row.workspaceId,
        modelId: row.id,
        measure: target.measure,
        ...mark,
      })
      .onConflictDoUpdate({
        target: [dataModelVerification.modelId, dataModelVerification.measure],
        set: mark,
      });
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "data_model.measure_verified",
      entityType: "data_model",
      entityId: row.id,
      after: { measure: target.measure, versionId: target.versionId },
    });
  });
}

export async function unverifyDataModelMeasure(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  target: DataModelTarget & { measure: string },
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await assertVerifier(tx, actor, target.workspaceId);
    const row = await findRow(tx, target, true);
    const removed = await tx
      .delete(dataModelVerification)
      .where(
        and(
          eq(dataModelVerification.modelId, row.id),
          eq(dataModelVerification.measure, target.measure),
        ),
      )
      .returning({ versionId: dataModelVerification.versionId });
    const [mark] = removed;
    if (!mark) return;
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "data_model.measure_unverified",
      entityType: "data_model",
      entityId: row.id,
      before: { measure: target.measure, versionId: mark.versionId },
      after: null,
    });
  });
}

/** The versions in which what a measure calculates changed, from the newest to the oldest. */
export async function dataModelMeasureHistory(
  deps: Pick<DataModelDeps, "db">,
  actor: Actor,
  target: DataModelTarget & { measure: string },
): Promise<MeasureHistoryEntry[]> {
  const current = await assertEditor(deps.db, actor, target.workspaceId);
  const row = await findRow(deps.db, target);
  const rows = await deps.db
    .select()
    .from(dataModelVersion)
    .where(eq(dataModelVersion.modelId, row.id))
    .orderBy(asc(dataModelVersion.number));
  const names = await namesOf(
    deps.db,
    rows.map((one) => one.authorId),
  );
  const out: MeasureHistoryEntry[] = [];
  let last = "null";
  for (const version of rows) {
    const model = read(version.document);
    assertOverDatasets(current, row.workspaceId, model);
    const basis = JSON.stringify(stable(dataModelMeasureBasis(model, target.measure)));
    if (basis === last) continue;
    last = basis;
    const summary = versionSummary(version, names, row.publishedVersionId);
    out.push({
      versionId: summary.id,
      number: summary.number,
      authorName: summary.authorName,
      note: summary.note,
      createdAt: summary.createdAt,
      measure: Object.hasOwn(model.measures, target.measure)
        ? (model.measures[target.measure] ?? null)
        : null,
    });
  }
  if (out.length === 0) throw measureNotFound();
  return out.reverse();
}

// ── What a publication breaks ─────────────────────────────────────────────────────────

/** The published models that read a dataset, with their document. It looks at no permissions. */
export async function modelsReading(
  db: DatabaseExecutor,
  workspaceId: string,
  datasetId: string,
): Promise<{ id: string; name: string; model: DataModel }[]> {
  const rows = await db
    .select({ id: dataModel.id, name: dataModel.name, document: dataModelVersion.document })
    .from(dataModel)
    .innerJoin(dataModelVersion, eq(dataModelVersion.id, dataModel.publishedVersionId))
    .where(
      and(
        eq(dataModel.workspaceId, workspaceId),
        sql`${dataModelVersion.datasetIds} @> array[${datasetId.toLowerCase()}]::uuid[]`,
      ),
    )
    .orderBy(asc(dataModel.name), asc(dataModel.id));
  return rows.map(({ document, ...row }) => ({ ...row, model: read(document) }));
}

// ── Where a dataset is used ────────────────────────────────────────────────────────────

/** The models that use a dataset in what is published or in their last version. */
export const dataModelDatasetUsages: DatasetUsageProvider = async (db, target) => {
  const latest = sql`${dataModelVersion.number} = (select max(v.number) from data_model_version v where v.model_id = ${dataModel.id})`;
  const declares = sql`${dataModelVersion.datasetIds} @> array[${target.datasetId.toLowerCase()}]::uuid[]`;
  const rows = await db
    .selectDistinct({ id: dataModel.id, name: dataModel.name })
    .from(dataModel)
    .innerJoin(dataModelVersion, eq(dataModelVersion.modelId, dataModel.id))
    .where(
      and(
        eq(dataModel.workspaceId, target.workspaceId),
        declares,
        sql`(${dataModelVersion.id} = ${dataModel.publishedVersionId} or ${latest})`,
      ),
    )
    .orderBy(asc(dataModel.name), asc(dataModel.id));
  const visible = can(target.actor, "query.edit", {
    type: "query",
    workspaceId: target.workspaceId,
  });
  return rows.map((row) => ({
    kind: "data_model",
    id: visible ? row.id : "",
    name: visible ? row.name : "",
  }));
};
