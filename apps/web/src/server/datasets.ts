/**
 * Datasets: consultas guardadas con versiones. Es lo que usan las rutas y pantallas del editor
 * de datasets (tarea 13 de F1), y lo que usarán el motor de consultas y el agente.
 *
 * Cómo se guarda (ADR 0028):
 * - El **dataset** es la ficha: nombre, carpeta, descripción y conexión. Lo que cambia con el
 *   tiempo vive en sus versiones.
 * - Una **versión** es inmutable (lo exige un disparador de la base) y lleva un número que crece
 *   de uno en uno. Guardar una versión congela el borrador de quien guarda.
 * - Cada persona tiene su **borrador**: su copia de trabajo, que solo ella ve y cambia. Publicar
 *   la versión de otra persona no toca el borrador de nadie.
 * - La **publicada** es la versión que ven las páginas y el agente. Publicar es apuntar a una
 *   versión; volver a una anterior es publicar de nuevo una versión vieja.
 *
 * Todo pide `query.edit` sobre el dataset. Cada cambio deja su fila de auditoría en la misma
 * transacción. Quien lee un borrador ajeno no existe: un borrador se busca siempre por la
 * persona que pregunta.
 *
 * Acceso a datos (ADR 0032): publicar una versión, borrar un dataset o moverlo a otra conexión
 * pide además ver todo lo que hay en la conexión. Sin eso, una persona con un alcance limitado
 * podría publicar otra consulta sobre la misma conexión, sin política, y leer por ahí lo que la
 * política le niega; o quitar del medio el dataset que la protege.
 */
import { type ConnectorRegistry, hasControlCharacters } from "@mixto/connectors";
import {
  type Actor,
  AppError,
  assertCan,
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

/** Dónde se usa un dataset. Cada fase que lo consume (páginas, agente) aporta el suyo. */
export interface DatasetUsage {
  /** Qué tipo de cosa lo usa: `page`, ... */
  kind: string;
  id: string;
  name: string;
}

export type DatasetUsageProvider = (
  db: DatabaseExecutor,
  /** `actor` es quien pregunta: lo que no puede ver no lleva nombre ni id (ADR 0159). */
  target: { workspaceId: string; datasetId: string; actor: Actor },
) => Promise<DatasetUsage[]>;

export interface DatasetDeps {
  db: Database;
  /** Para anotar con qué conector se escribió cada versión. Sin él, queda sin anotar. */
  registry?: ConnectorRegistry;
  /** Quién dice dónde se usa un dataset. Sin ninguno, no se usa en ninguna parte. */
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
  /** Es la que ven las páginas ahora. */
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
  /** La versión de la que partió el borrador, si alguna. */
  baseVersion: { id: string; number: number } | null;
  /** El borrador es distinto de la versión de la que partió (o de vacío, si no partió de una). */
  dirty: boolean;
  /** Se publicó otra versión después de que este borrador partió. */
  publishedChanged: boolean;
  updatedAt: Date;
}

export interface DatasetSummary {
  id: string;
  name: string;
  description: string | null;
  folder: string | null;
  /** `null` en un dataset que lee de otros datasets guardados (ADR 0275). */
  connectionId: string | null;
  connectionName: string | null;
  connectorId: string | null;
  published: { id: string; number: number; at: Date } | null;
  /** El número de la última versión guardada, o nada si no hay. */
  latestNumber: number | null;
  /** La persona que pregunta tiene un borrador con cambios sin guardar como versión. */
  hasDraft: boolean;
  /**
   * La fuente entrega otras columnas que las que guardó la versión publicada. Nombra cada
   * columna que cambió. `null` si calzan, si nunca se ejecutó la publicada o si el aviso es de
   * una versión que ya no es la publicada.
   */
  schemaChange: DatasetSchemaChangeDocument | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DatasetListFilter {
  /** Texto a buscar en el nombre, la descripción y el texto de la consulta. */
  search?: string;
  /** Solo esta carpeta y las que están dentro. */
  folder?: string;
  /** Tope de filas. Por defecto, 500. */
  limit?: number;
}

export interface NewDataset {
  workspaceId: string;
  /** `null`: lee de otros datasets guardados, no de una conexión. */
  connectionId: string | null;
  name: string;
  description?: string | null;
  folder?: string | null;
  /** Texto con que parte el borrador de quien lo crea. */
  query?: string;
  definition?: DatasetDefinition;
}

export interface DatasetChange extends DatasetTarget {
  name?: string;
  description?: string | null;
  folder?: string | null;
  /** Mueve el dataset a otra conexión. */
  connectionId?: string;
}

export interface ConnectionChoice {
  id: string;
  name: string;
  connectorId: string;
  /** El conector está instalado; si no, los datasets de esta conexión no se pueden ejecutar. */
  installed: boolean;
}

/** Una de las dos puntas de una comparación. */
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

// ── Permisos y búsqueda ────────────────────────────────────────────────────────────────

/** Vuelve a leer a quien pide y comprueba que puede editar consultas. Devuelve su actor de hoy. */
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

/** El dataset del espacio, opcionalmente con candado hasta el fin de la transacción. */
async function findRow(db: DatabaseExecutor, target: DatasetTarget, lock = false) {
  if (!isUuid(target.datasetId)) throw notFound();
  const where = and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId));
  const [row] = lock
    ? await db.select().from(dataset).where(where).for("update")
    : await db.select().from(dataset).where(where);
  if (!row) throw notFound();
  return row;
}

// ── Textos que llegan de afuera ────────────────────────────────────────────────────────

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

/** El texto de la consulta tal cual: no se recorta ni se cambia nada. */
function cleanQuery(query: string): string {
  if (typeof query !== "string") throw invalid("query", "required", "The query must be text");
  if (query.length > DATASET_QUERY_MAX_LENGTH) {
    throw invalid("query", "too_long", "The query is too long");
  }
  // Postgres no guarda el carácter nulo en un texto.
  if (query.includes("\u0000")) {
    throw invalid("query", "invalid_characters", "The query has characters that cannot be saved");
  }
  return query;
}

/** Revisa la forma del documento y lo deja listo para guardar. */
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

/** Lo que falta para que quede guardada como versión: las revisiones que el esquema no hace. */
function assertSavable(query: string, definition: DatasetDefinition): void {
  const problems: { field: string; problem: string }[] = [];
  if (query.trim() === "") problems.push({ field: "query", problem: "required" });
  for (const p of checkDatasetDefinition(definition)) {
    problems.push({ field: p.path, problem: p.problem });
  }
  if (problems.length > 0) {
    throw new AppError("validation_failed", "The dataset cannot be saved as a version yet", {
      details: { reason: "invalid_fields", problems },
    });
  }
}

/** Lee un documento guardado, en la versión de hoy. Una versión más nueva se rechaza. */
function readDefinition(raw: unknown): DatasetDefinition {
  return datasetDefinitionDocument.parse(raw).value;
}

const contentOf = (query: string, raw: unknown): DatasetContent => ({
  query,
  definition: readDefinition(raw),
});

function nameTaken(error: unknown): unknown {
  // Alguien empezó a quitar la conexión justo después de que se la eligió (ADR 0056).
  if (isConnectionDeleting(error)) {
    return invalid("connectionId", "not_found", "Connection not found");
  }
  return isUniqueViolation(error, "dataset_workspace_folder_name_idx")
    ? new AppError("conflict", "A dataset with that name already exists in that folder", {
        details: { reason: "name_taken" },
      })
    : error;
}

// ── Lecturas ───────────────────────────────────────────────────────────────────────────

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * El borrador de una persona. Con `lock`, queda con candado hasta el fin de la transacción: todo
 * lo que lo cambia lo lee así, para que dos cambios a la vez no se pisen sin avisar.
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
 * El estado del borrador de una persona respecto de lo publicado y de su versión base. `baseRow`
 * es la versión de la que partió, ya leída; no se usa si partió de vacío.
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

/** El orden en que se listan los datasets: por carpeta y, dentro, por nombre. */
const LIST_ORDER = [
  asc(sql`coalesce(lower(${dataset.folder}), '')`),
  asc(sql`lower(${dataset.name})`),
  asc(dataset.id),
] as const;

/** Las fichas que cumplen la condición, con su conexión, en el orden de la lista. */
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
 * Arma el resumen de cada ficha para quien pregunta: lo publicado, la última versión y si tiene
 * cambios sin guardar. Cuatro consultas en total, sin importar cuántas fichas sean.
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
        // Un borrador que esta versión de la app no sabe leer existe igual: se avisa que está.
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
  await assertEditor(deps.db, actor, workspaceId);
  const conditions: (SQL | undefined)[] = [eq(dataset.workspaceId, workspaceId)];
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
    // El texto de la consulta vigente: el de la publicada o, si no hay, el de la última versión;
    // y el del borrador de quien busca.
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
        exists(current),
        exists(inDraft),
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
 * Busca entre todos los datasets del espacio por su nombre, su descripción y su carpeta, sin mirar
 * el texto de las consultas (la búsqueda de `listDatasets` sí lo mira). `matches` decide con esos
 * textos y el tope se aplica después: ninguno queda fuera de su alcance, y `total` cuenta todos los
 * que cumplen.
 */
export async function findDatasets(
  deps: Pick<DatasetDeps, "db" | "registry">,
  actor: Actor,
  workspaceId: string,
  wanted: { matches: (texts: readonly (string | null)[]) => boolean; limit: number },
): Promise<{ datasets: DatasetSummary[]; total: number }> {
  await assertEditor(deps.db, actor, workspaceId);
  const all = await deps.db
    .select({
      id: dataset.id,
      name: dataset.name,
      description: dataset.description,
      folder: dataset.folder,
    })
    .from(dataset)
    .where(eq(dataset.workspaceId, workspaceId))
    .orderBy(...LIST_ORDER);
  const found = all.filter((d) => wanted.matches([d.name, d.description, d.folder]));
  const ids = found.slice(0, wanted.limit).map((d) => d.id);
  const rows =
    ids.length === 0 ? [] : await summaryRows(deps.db, inArray(dataset.id, ids), ids.length);
  return { datasets: await summarize(deps.db, actor, rows), total: found.length };
}

/**
 * Las carpetas que hay en el espacio, con cuántos datasets tiene cada una. Las carpetas no
 * distinguen mayúsculas (igual que la regla de nombres sin repetir): si quedaron escritas de dos
 * formas, salen como una sola.
 */
export async function listDatasetFolders(
  deps: Pick<DatasetDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<{ folder: string; count: number }[]> {
  await assertEditor(deps.db, actor, workspaceId);
  const rows = await deps.db
    .select({
      // Con una regla de orden fija, para que la forma elegida no dependa de la instalación.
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
  await assertEditor(deps.db, actor, target.workspaceId, target.datasetId);
  const row = await findRow(deps.db, target);
  const rows = await summaryRows(
    deps.db,
    and(eq(dataset.id, row.id), eq(dataset.workspaceId, row.workspaceId)),
    1,
  );
  const [summary] = await summarize(deps.db, actor, rows);
  if (!summary) throw notFound();
  return summary;
}

/** Las conexiones entre las que se puede elegir al crear o mover un dataset. */
export async function listConnectionChoices(
  deps: Pick<DatasetDeps, "db" | "registry">,
  actor: Actor,
  workspaceId: string,
): Promise<ConnectionChoice[]> {
  await assertEditor(deps.db, actor, workspaceId);
  const rows = await deps.db
    .select({ id: connection.id, name: connection.name, connectorId: connection.connectorId })
    .from(connection)
    .where(and(eq(connection.workspaceId, workspaceId), isNull(connection.deletingAt)))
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
        // Una conexión que se está quitando (ADR 0056) ya no recibe datasets.
        isNull(connection.deletingAt),
      ),
    );
  if (!row) throw invalid("connectionId", "not_found", "Connection not found");
  return row;
}

// ── Crear, cambiar y borrar ────────────────────────────────────────────────────────────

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
        // Uno que lee de otros no pasa a una conexión: su consulta está escrita sobre sus orígenes.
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
        // Mover un dataset cambia qué protege cada conexión: pide ver las dos enteras.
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

/** Dónde se usa el dataset, según todo lo que lo consume. */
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
 * Borra el dataset con sus versiones y borradores. Si algo lo usa, pide confirmación (`confirm`)
 * y el error dice qué es.
 */
export async function deleteDataset(
  deps: Pick<DatasetDeps, "db" | "usageProviders">,
  actor: Actor,
  target: DatasetTarget & { confirm?: boolean },
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const current = await assertEditor(tx, actor, target.workspaceId, target.datasetId);
    const row = await findRow(tx, target, true);
    // Borrar un dataset se lleva su política: no lo hace quien esa política limita.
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

// ── Borrador ───────────────────────────────────────────────────────────────────────────

/** El contenido con que parte un borrador nuevo: lo publicado, o la última versión, o nada. */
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
 * El borrador de quien pregunta. Si todavía no tiene uno, se le arma con lo publicado (o la
 * última versión, o vacío).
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
  /** La revisión que quien edita tiene a la vista. Si ya cambió, se rechaza. */
  expectedRevision: number;
}

/** Guarda el borrador de quien pregunta. No crea versión: es la copia de trabajo. */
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
    // Un borrador escrito por una versión más nueva de la app no se guarda encima.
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

// ── Versiones ──────────────────────────────────────────────────────────────────────────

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
  /** Publicar la versión recién guardada. */
  publish?: boolean;
  /**
   * La revisión del borrador que quien guarda tiene a la vista. Sin ella, se guarda lo último que
   * haya.
   */
  expectedRevision?: number;
}

export interface SaveVersionResult {
  version: VersionSummary;
  /**
   * `false` si el borrador era igual a la versión de la que partió: no se crea otra versión
   * idéntica, y `version` es esa.
   */
  created: boolean;
  published: boolean;
}

/**
 * Congela el borrador de quien pregunta como una versión nueva. Con `publish`, la publica en la
 * misma transacción. El borrador queda como estaba, ahora con esta versión como base.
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
    // El candado del dataset ordena los números de versión y las publicaciones.
    const row = await findRow(tx, input, true);
    const draft = await draftOf(tx, row.id, actor.userId, true);
    if (!draft) throw new AppError("not_found", "Draft not found");
    if (input.expectedRevision !== undefined && draft.revision !== input.expectedRevision) {
      throw new AppError("conflict", "The draft changed since it was loaded", {
        details: { reason: "stale_draft", revision: draft.revision },
      });
    }
    const content = contentOf(draft.queryText, draft.definition);
    assertSavable(content.query, content.definition);

    let created = true;
    let version: VersionRow;
    const state = await draftState(tx, row, draft);
    if (!state.dirty && draft.baseVersionId !== null) {
      created = false;
      version = await versionRow(tx, row.id, draft.baseVersionId);
    } else {
      // Un dataset que lee de otros no tiene conector: corre en el almacén.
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

/** Ver todo lo que entrega el dataset: la conexión entera, o sus orígenes y él mismo. */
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
    // Con un origen que ya no está, borrar el que quedó roto no puede quedar prohibido.
    await assertSeesSources(db, actor, workspaceId, references).catch((error: unknown) => {
      if (!isAppError(error) || error.details.reason !== "source_missing") throw error;
    });
  }
  await assertSeesWhole(db, actor, { workspaceId, datasetId: row.id });
}

/**
 * Publicar lo que lee de otros ordena las publicaciones del espacio, para que dos a la vez no
 * cierren un ciclo que ninguna ve. Se toma antes que el dataset, en el mismo orden que quien pone
 * una copia: el espacio y después lo suyo. Que un dataset lea de una conexión o de otros no cambia.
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
 * Publica una versión. `actor` es el de hoy, ya vuelto a leer. Lo que se publica lo leen todos
 * los que pueden leer el dataset, así que publicar pide ver toda la conexión (ADR 0032).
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
      // Se vuelve a una versión más vieja que la que estaba publicada.
      rollback: previous !== null && version.number < previous.number,
    },
  });
}

/**
 * Publica una versión guardada: desde ahora es la que ven las páginas. Publicar una versión más
 * vieja que la actual es volver a ella, y queda anotado así. Los borradores no se tocan.
 * Publicar la que ya está publicada no hace nada.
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
 * Pone una versión en el borrador de quien pregunta, para verla o seguir desde ahí. No cambia lo
 * publicado. Si el borrador tiene cambios sin guardar como versión, se pide `force` para pisarlos.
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
    // Con candado: si otra pestaña guarda el borrador a la vez, uno de los dos espera y ve lo
    // que dejó el otro, en vez de pisarlo con el mismo número de revisión.
    const existing = await draftOf(tx, row.id, actor.userId, true);
    if (existing) {
      // Un borrador escrito por una versión más nueva de la app no se pisa, ni con `force`.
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
    // Sin fila: otra pestaña abrió el borrador en el mismo instante. Se pide de nuevo.
    if (!saved) {
      throw new AppError("conflict", "The draft changed since it was loaded", {
        details: { reason: "stale_draft" },
      });
    }
    return draftState(tx, row, saved);
  });
}

// ── Comparar ───────────────────────────────────────────────────────────────────────────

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

/** Compara dos versiones, o una versión con lo publicado o con el borrador de quien pregunta. */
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

// ── Para el motor de consultas ─────────────────────────────────────────────────────────

export interface ResolvedDataset {
  datasetId: string;
  /** `null` en un dataset que lee de otros. */
  connectionId: string | null;
  /** `null` cuando se resuelve el borrador. */
  versionId: string | null;
  number: number | null;
  query: string;
  definition: DatasetDefinition;
  source: "published" | "draft";
}

/**
 * Identifica qué texto y qué parámetros se ejecutan: la versión publicada o el borrador de la
 * persona. Es el primer paso del motor ("resolver"), y no pregunta por el permiso de ejecutar:
 * quien llama lo pregunta antes con `can`. El borrador solo lo ve su dueña y pide `query.edit`.
 *
 * Lo publicado se entrega solo a quien hoy es miembro del espacio del dataset: aunque quien
 * llama se equivoque de espacio, el texto de una consulta nunca cruza de un espacio a otro.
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
