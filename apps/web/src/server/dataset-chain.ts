/**
 * Datasets que leen de otros datasets guardados (F4 tarea 4, ADR 0275): qué leen, quién puede
 * verlo, de qué depende que una copia suya siga valiendo y cómo se escribe su consulta sobre las
 * copias.
 *
 * Reglas que no cambian:
 *
 * - Cerrado por defecto: quien lee uno tiene que ver enteros (todas las filas, ninguna columna
 *   vacía) todos sus orígenes, directos e indirectos. Se comprueba en cada lectura, no al
 *   refrescar.
 * - La columna oculta de un origen no se lee: no entra en la consulta ni en los permisos de la
 *   credencial con que se corre.
 * - La base de datos lo hace cumplir: la consulta corre con una credencial que solo lee esas
 *   columnas de esas copias.
 */
import { createHash } from "node:crypto";
import type { ColumnInfo, ConnectorRegistry, SqlDialect } from "@mixto/connectors";
import {
  type AccessDecision,
  type Actor,
  AGENT_EXTREMES,
  AGENT_OUTPUT_LEVELS,
  AGENT_SUMMARY_INITIAL,
  type AgentOutputLevel,
  type AgentOutputPolicy,
  type AgentSummaryRule,
  AppError,
  can,
  type DatasetColumnType,
  type DatasetDefinition,
  type DatasetReference,
  datasetDefinitionDocument,
  findCycle,
  isAppError,
  isUuid,
} from "@mixto/core";
import {
  connection,
  type DatabaseExecutor,
  dataset,
  datasetSaved,
  datasetVersion,
} from "@mixto/db";
import type { MaterializationStore, SavedReadingOwner } from "@mixto/platform";
import { openAccessGate, type ParsedTemplate, parseTemplate, usedContext } from "@mixto/query";
import { and, asc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { type DataReader, datasetAccessDecision, datasetAccessFacts } from "./data-access";
import type { DatasetUsageProvider } from "./datasets";
import { currentConnectionStamp, queryContextOf } from "./query-context";
import {
  copyContext,
  copyFingerprint,
  copyTableOf,
  type SavedCopy,
  savedStateOf,
} from "./saved-copy";

export interface ChainDeps {
  readonly registry: ConnectorRegistry;
  readonly store?: MaterializationStore | undefined;
  /** El reloj. Para las pruebas. */
  readonly now?: (() => Date) | undefined;
}

export interface ChainTarget {
  readonly workspaceId: string;
  readonly datasetId: string;
}

const notFound = () => new AppError("not_found", "Dataset not found");

// ── Lo publicado ───────────────────────────────────────────────────────────────────────

/** La versión publicada de un dataset, leída para saber qué correría hoy. */
export interface PublishedQuery {
  /** `null` si el dataset lee de otros. */
  readonly connectionId: string | null;
  readonly versionId: string | null;
  readonly number: number | null;
  /** `null` si no hay versión publicada o su texto no se puede leer con el conector de hoy. */
  readonly template: ParsedTemplate | null;
  readonly definition: DatasetDefinition | null;
}

/** El dialecto en que está escrita la consulta: el de su conector o, si copia filas, el del almacén. */
function dialectOf(deps: ChainDeps, connectorId: string | null): SqlDialect | null {
  if (connectorId === null) return deps.store?.dialect ?? null;
  const manifest = deps.registry.get(connectorId)?.manifest;
  if (manifest === undefined) return null;
  return manifest.family === "sql" ? manifest.dialect : (deps.store?.dialect ?? null);
}

export async function publishedQuery(
  deps: ChainDeps,
  db: DatabaseExecutor,
  target: ChainTarget,
): Promise<PublishedQuery> {
  const [row] = await db
    .select({
      connectionId: dataset.connectionId,
      connectorId: connection.connectorId,
      versionId: datasetVersion.id,
      number: datasetVersion.number,
      text: datasetVersion.queryText,
      definition: datasetVersion.definition,
    })
    .from(dataset)
    .leftJoin(connection, eq(connection.id, dataset.connectionId))
    .leftJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId)));
  if (!row) throw notFound();
  const { connectionId, versionId, number, text } = row;
  if (versionId === null || text === null) {
    return { connectionId, versionId: null, number: null, template: null, definition: null };
  }
  const definition = datasetDefinitionDocument.parse(row.definition).value;
  const dialect = dialectOf(deps, row.connectorId);
  let template: ParsedTemplate | null = null;
  try {
    if (dialect !== null) template = parseTemplate(text, dialect);
  } catch (error) {
    // El texto no se lee con el conector de hoy: correrla lo va a decir con su propio error.
    if (!isAppError(error)) throw error;
  }
  return { connectionId, versionId, number, template, definition };
}

// ── El mapa ────────────────────────────────────────────────────────────────────────────

/** Qué lee la versión publicada de cada dataset del espacio. */
export async function publishedDependencies(
  db: DatabaseExecutor,
  workspaceId: string,
): Promise<Map<string, string[]>> {
  const rows = await db
    .select({ id: dataset.id, definition: datasetVersion.definition })
    .from(dataset)
    .innerJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(
      and(
        eq(dataset.workspaceId, workspaceId),
        // Solo un dataset sin conexión lee de otros: los demás no se abren.
        sql`${dataset.connectionId} is null`,
        isNotNull(dataset.publishedVersionId),
      ),
    );
  return new Map(
    rows.map((row) => [
      row.id,
      datasetDefinitionDocument.parse(row.definition).value.references.map((r) => r.datasetId),
    ]),
  );
}

/**
 * Rechaza publicar lo que cerraría un ciclo. El camino va con los nombres de los datasets, que
 * quien edita ya ve.
 */
export async function assertNoCycle(
  db: DatabaseExecutor,
  target: ChainTarget,
  references: readonly DatasetReference[],
): Promise<void> {
  const map = await publishedDependencies(db, target.workspaceId);
  map.set(
    target.datasetId,
    references.map((reference) => reference.datasetId),
  );
  const cycle = findCycle(map, target.datasetId);
  if (cycle === null) return;
  const named = await db
    .select({ id: dataset.id, name: dataset.name })
    .from(dataset)
    .where(and(eq(dataset.workspaceId, target.workspaceId), inArray(dataset.id, cycle)));
  const names = new Map(named.map((row) => [row.id, row.name]));
  throw new AppError("validation_failed", "A dataset cannot read from itself", {
    details: { reason: "dataset_cycle", path: cycle.map((id) => names.get(id) ?? "?") },
  });
}

/** Los datasets que leen de este, en su versión publicada o en la última guardada. */
export const chainDatasetUsages: DatasetUsageProvider = async (db, target) => {
  const latest = sql`${datasetVersion.number} = (select max(v.number) from dataset_version v where v.dataset_id = ${dataset.id})`;
  const wanted = JSON.stringify([{ datasetId: target.datasetId.toLowerCase() }]);
  const reads = sql`${datasetVersion.definition} -> 'references' @> ${wanted}::jsonb`;
  const rows = await db
    .selectDistinct({ id: dataset.id, name: dataset.name })
    .from(dataset)
    .innerJoin(datasetVersion, eq(datasetVersion.datasetId, dataset.id))
    .where(
      and(
        eq(dataset.workspaceId, target.workspaceId),
        sql`${dataset.connectionId} is null`,
        or(eq(datasetVersion.id, dataset.publishedVersionId), latest),
        reads,
      ),
    )
    .orderBy(asc(dataset.name), asc(dataset.id));
  return rows.map((row) => {
    const resource = { type: "query", workspaceId: target.workspaceId, id: row.id } as const;
    const visible = can(target.actor, "query.edit", resource);
    return { kind: "dataset", id: visible ? row.id : "", name: visible ? row.name : "" };
  });
};

// ── Quién puede verlo ──────────────────────────────────────────────────────────────────

/** Lo que quien pide ve de los orígenes de un dataset, directos e indirectos. */
export interface SourcesSight {
  /** `all`: enteros. `restricted`: alguno no. `missing`: alguno ya no está o no está publicado. */
  sees: "all" | "restricted" | "missing";
  /** Si hay una política de por medio en alguno de los que se revisaron. */
  governed: boolean;
}

export async function sourcesSight(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  references: readonly DatasetReference[],
  reader: DataReader = "person",
): Promise<SourcesSight> {
  const seen = new Set<string>();
  const pending = references.map((reference) => reference.datasetId);
  let governed = false;
  for (let datasetId = pending.pop(); datasetId !== undefined; datasetId = pending.pop()) {
    if (seen.has(datasetId)) continue;
    seen.add(datasetId);
    const [row] = isUuid(datasetId)
      ? await db
          .select({ definition: datasetVersion.definition })
          .from(dataset)
          .leftJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
          .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, workspaceId)))
      : [];
    if (!row || row.definition === null) return { sees: "missing", governed };
    const definition = datasetDefinitionDocument.parse(row.definition).value;
    const access = await sourceAccess(db, actor, { workspaceId, datasetId }, definition, reader);
    if (!access.whole) return { sees: "restricted", governed: true };
    governed ||= access.governed;
    pending.push(...definition.references.map((reference) => reference.datasetId));
  }
  return { sees: "all", governed };
}

/**
 * Exige ver enteros todos los orígenes, directos e indirectos. No dice cuáles son los que no: a
 * quien no puede verlos tampoco se le cuenta su nombre.
 */
export async function assertSeesSources(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  references: readonly DatasetReference[],
  reader: DataReader = "person",
): Promise<{ governed: boolean }> {
  const { sees, governed } = await sourcesSight(db, actor, workspaceId, references, reader);
  if (sees === "restricted") throw restricted();
  if (sees === "missing") {
    throw new AppError("conflict", "A dataset this one reads from is not available", {
      details: { reason: "source_missing" },
    });
  }
  return { governed };
}

/** Si quien pide recibe entero lo publicado de un dataset, y si hay una política de por medio. */
export async function sourceAccess(
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
  definition: DatasetDefinition,
  reader: DataReader = "person",
): Promise<{ whole: boolean; governed: boolean }> {
  // La decisión primero: es la que dice si hay política, y con ella, si las columnas sirven.
  const access = await datasetAccessDecision(db, actor, target, reader);
  if (access === null) return { whole: true, governed: false };
  if (access.rows.kind !== "all" || access.masked.length > 0) {
    return { whole: false, governed: true };
  }
  // Sin columnas medidas no hay contra qué comparar aquí: se compara al leer la copia.
  const fits = definition.columns.length === 0 || policyFits(access, definition.columns);
  return { whole: fits, governed: true };
}

/**
 * Una política que no calza con su resultado no deja pasar nada, tampoco por aquí: una columna
 * oculta que cambió de nombre volvería a verse. No se dice cuál: nombraría columnas del origen.
 */
function policyFits(
  access: AccessDecision,
  columns: readonly { name: string; type: DatasetColumnType }[],
): boolean {
  try {
    openAccessGate(access, columns as readonly ColumnInfo[]);
    return true;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return false;
  }
}

const restricted = () =>
  new AppError("forbidden", "Not allowed: a dataset this one reads from has data you cannot see", {
    details: { reason: "source_access_restricted" },
  });

/** Las columnas que la política de un origen deja fuera para todos. */
export async function hiddenColumns(
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
): Promise<string[]> {
  const { policy } = await datasetAccessFacts(db, actor, target);
  return policy.columns
    .filter((rule) => rule.class === "hidden")
    .map((rule) => rule.column)
    .sort();
}

// ── De qué depende una copia ───────────────────────────────────────────────────────────

/** Lo que un origen pone en la huella de quien lo lee. */
interface SourceStamp {
  readonly datasetId: string;
  /** De qué sale su copia (`copyFingerprint`). */
  readonly fingerprint: string;
  /** Sus columnas ocultas, en orden. */
  readonly hidden: readonly string[];
}

/**
 * Lo que ya se averiguó de cada dataset en un mismo recorrido; `null` si no tiene huella. Dos
 * caminos que llegan al mismo dataset lo averiguan una vez: sin esto, una cadena en capas cuesta el
 * doble por cada capa. Vale para una sola respuesta y no se guarda: lo que decide si una copia se
 * pone se vuelve a leer con sus candados (`putCopy`).
 */
export type KnownStamps = Map<string, SourceStamp | null>;

/** La huella de unas fuentes, una vez cada una y sin que importe en qué orden se nombraron. */
function stampOf(sources: readonly SourceStamp[]): string {
  const each = new Map(sources.map((source) => [source.datasetId, source]));
  const ordered = [...each.keys()].sort().flatMap((id) => each.get(id) ?? []);
  return createHash("sha256")
    .update(
      JSON.stringify([
        "chain/v1",
        ordered.map(({ datasetId, fingerprint, hidden }) => [datasetId, fingerprint, hidden]),
      ]),
      "utf8",
    )
    .digest("hex");
}

/**
 * La huella que tendría hoy una copia de lo publicado, o `null` si no hay nada que guardar o algo
 * de lo que lee ya no está. Es con lo que se compara la de una copia para saber si vale.
 */
export async function fingerprintToday(
  deps: ChainDeps,
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  query: PublishedQuery,
  reading: ReadonlySet<string> = new Set(),
  known: KnownStamps = new Map(),
): Promise<string | null> {
  if (query.versionId === null || query.definition === null) return null;
  const { connectionId, versionId, template, definition } = query;
  const stamp =
    connectionId === null
      ? await chainStamp(deps, db, actor, workspaceId, definition.references, reading, known)
      : await currentConnectionStamp(db, { workspaceId, connectionId });
  if (stamp === null) return null;
  const context =
    template === null
      ? {}
      : usedContext(
          template,
          await queryContextOf({ db, ...(deps.now ? { now: deps.now } : {}) }, actor, workspaceId),
        );
  return copyFingerprint({
    connectionId,
    connectionStamp: stamp,
    versionId,
    context: copyContext(context),
  });
}

/**
 * Lo que cambia la copia de un dataset que lee de otros: qué se publicó en cada fuente, de dónde
 * lee ella y qué columnas suyas quedaron ocultas. No entra qué copia se leyó: una fuente
 * refrescada deja atrás a quien la usa, no lo invalida.
 *
 * Es la de hoy, para comparar. La que se anota en una copia nueva no sale de aquí sino de lo que
 * esa copia leyó (`chainReading`): averiguarla aparte anotaría un cambio que la lectura no vio.
 */
export async function chainStamp(
  deps: ChainDeps,
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  references: readonly DatasetReference[],
  reading: ReadonlySet<string> = new Set(),
  known: KnownStamps = new Map(),
): Promise<string | null> {
  const sources: SourceStamp[] = [];
  for (const { datasetId } of references) {
    // Un ciclo no debería existir; si existe, no hay huella y no hay copia que valga. Todo el que
    // llega a un ciclo queda sin huella, por cualquier camino: también eso se puede recordar.
    if (reading.has(datasetId)) return null;
    let source = known.get(datasetId);
    if (source === undefined) {
      source = await sourceStamp(deps, db, actor, { workspaceId, datasetId }, reading, known);
      known.set(datasetId, source);
    }
    if (source === null) return null;
    sources.push(source);
  }
  return stampOf(sources);
}

/** Lo que un origen pone hoy en la huella de quien lo lee, o `null` si no hay huella que darle. */
async function sourceStamp(
  deps: ChainDeps,
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
  reading: ReadonlySet<string>,
  known: KnownStamps,
): Promise<SourceStamp | null> {
  const { workspaceId, datasetId } = target;
  const [found] = await db
    .select({ id: dataset.id })
    .from(dataset)
    .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, workspaceId)));
  if (!found) return null;
  const query = await publishedQuery(deps, db, target);
  const path = new Set([...reading, datasetId]);
  const fingerprint = await fingerprintToday(deps, db, actor, workspaceId, query, path, known);
  if (fingerprint === null) return null;
  return { datasetId, fingerprint, hidden: await hiddenColumns(db, actor, target) };
}

// ── Publicar, mover y borrar ───────────────────────────────────────────────────────────

/** Si quien pide recibe todas las filas y ninguna columna vacía del dataset mismo. */
export async function assertSeesWhole(
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
): Promise<void> {
  const access = await datasetAccessDecision(db, actor, target);
  if (access !== null && (access.rows.kind !== "all" || access.masked.length > 0)) {
    throw new AppError("forbidden", "Not allowed: this dataset has data you cannot see in full", {
      details: { reason: "data_access_restricted" },
    });
  }
}

/**
 * Lo que un dataset que lee de otros tiene que cumplir para publicarse: nombra al menos un origen,
 * cada uno existe, está publicado y en modo guardado, ninguno cierra un ciclo y quien publica los
 * ve enteros.
 */
export async function assertPublishableChain(
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
  definition: DatasetDefinition,
): Promise<void> {
  const { workspaceId } = target;
  const { references } = definition;
  if (references.length === 0) {
    throw new AppError("validation_failed", "This dataset does not read from any other", {
      details: { reason: "no_sources" },
    });
  }
  await assertNoCycle(db, target, references);
  await assertSeesSources(db, actor, workspaceId, references);
  await assertSeesWhole(db, actor, target);
  const rows = await db
    .select({ id: dataset.id, enabled: datasetSaved.enabled })
    .from(dataset)
    .leftJoin(datasetSaved, eq(datasetSaved.datasetId, dataset.id))
    .where(
      and(
        eq(dataset.workspaceId, workspaceId),
        inArray(
          dataset.id,
          references.map((reference) => reference.datasetId),
        ),
      ),
    );
  const saved = new Set(rows.filter((row) => row.enabled === true).map((row) => row.id));
  const notSaved = references.filter((reference) => !saved.has(reference.datasetId));
  if (notSaved.length > 0) {
    throw new AppError("validation_failed", "A dataset this one reads from is not saved", {
      details: { reason: "source_not_saved", tables: notSaved.map((reference) => reference.name) },
    });
  }
}

const NUMERIC: readonly DatasetColumnType[] = ["integer", "decimal", "float"];
const DATES: readonly DatasetColumnType[] = ["date", "datetime"];
const ORDERED: readonly DatasetColumnType[] = [...NUMERIC, ...DATES, "time"];

/**
 * Lo que un resumen dice del detalle calza con las columnas publicadas de ese detalle. Lo que se
 * puede revisar sin leer datos: que cada columna exista y su tipo admita lo que se declaró.
 */
export async function assertSummaryMatches(
  db: DatabaseExecutor,
  target: ChainTarget,
  definition: DatasetDefinition,
): Promise<void> {
  const summary = definition.summaryOf;
  if (summary === null) return;
  const [detail] =
    summary.datasetId === target.datasetId
      ? []
      : await db
          .select({ definition: datasetVersion.definition })
          .from(dataset)
          .innerJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
          .where(
            and(eq(dataset.id, summary.datasetId), eq(dataset.workspaceId, target.workspaceId)),
          );
  if (!detail) {
    throw new AppError("validation_failed", "The dataset it summarizes is not available", {
      details: { reason: "summary_detail_missing" },
    });
  }
  const columns = datasetDefinitionDocument.parse(detail.definition).value.columns;
  const problems: { column: string; problem: string }[] = [];
  for (const rule of summary.columns) {
    if (rule.source === null) continue;
    const bad = (problem: string) => problems.push({ column: rule.column, problem });
    const [from, again] = columns.filter((column) => column.name === rule.source);
    const own = definition.columns.find((column) => column.name === rule.column);
    if (from === undefined || again !== undefined || own === undefined) {
      bad("source_column_missing");
    } else if (rule.kind === "sum" && !NUMERIC.includes(from.type)) {
      bad("source_not_a_number");
    } else if (rule.kind === "min" || rule.kind === "max") {
      const sameKind = NUMERIC.includes(from.type)
        ? NUMERIC.includes(own.type)
        : from.type === own.type;
      if (!ORDERED.includes(from.type) || !sameKind) bad("source_type");
    } else if (rule.kind === "group") {
      if (rule.cut === null) {
        if (from.type !== own.type) bad("source_type");
      } else if (!DATES.includes(from.type)) {
        bad("source_not_a_date");
      } else if (from.type === "date" && rule.cut.zone !== null) {
        bad("zone_on_a_date");
      }
    }
  }
  if (problems.length > 0) {
    throw new AppError(
      "validation_failed",
      "The summary does not match the dataset it summarizes",
      {
        details: { reason: "summary_mismatch", problems },
      },
    );
  }
}

// ── Qué recibe un agente ───────────────────────────────────────────────────────────────

/**
 * Lo que un agente puede recibir de un dataset que lee de otros (ADR 0271 y 0275): lo más estricto
 * entre todas las conexiones de las que salen sus datos, directas e indirectas, como estén hoy. El
 * nivel es el más cerrado; con «Solo cifras resumidas», el mínimo de filas es el más alto y el
 * menor y el mayor, lo menos que alguna dé. Si algún origen no se puede determinar, nada.
 */
export async function chainAgentPolicy(
  db: DatabaseExecutor,
  workspaceId: string,
  references: readonly DatasetReference[],
  installation: AgentOutputLevel,
): Promise<AgentOutputPolicy> {
  const unknown: AgentOutputPolicy = { level: "structure", ...AGENT_SUMMARY_INITIAL };
  if (references.length === 0) return unknown;
  let level: AgentOutputLevel = "rows";
  // Las reglas de las que piden cifras resumidas: las de una que da filas no están en uso.
  const rules: AgentSummaryRule[] = [];
  const seen = new Set<string>();
  const pending = references.map((reference) => reference.datasetId);
  for (let datasetId = pending.pop(); datasetId !== undefined; datasetId = pending.pop()) {
    if (seen.has(datasetId)) continue;
    seen.add(datasetId);
    const [row] = isUuid(datasetId)
      ? await db
          .select({
            connectionId: dataset.connectionId,
            definition: datasetVersion.definition,
            agentOutput: connection.agentOutput,
            agentMinRows: connection.agentMinRows,
            agentExtremes: connection.agentExtremes,
            deletingAt: connection.deletingAt,
          })
          .from(dataset)
          .leftJoin(connection, eq(connection.id, dataset.connectionId))
          .leftJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
          .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, workspaceId)))
      : [];
    if (!row || row.definition === null) return unknown;
    if (row.connectionId === null) {
      const { references: deeper } = datasetDefinitionDocument.parse(row.definition).value;
      if (deeper.length === 0) return unknown;
      pending.push(...deeper.map((reference) => reference.datasetId));
      continue;
    }
    const { agentMinRows: minRows, agentExtremes: extremes } = row;
    if (row.deletingAt !== null || minRows === null || extremes === null) return unknown;
    const own = row.agentOutput ?? installation;
    if (AGENT_OUTPUT_LEVELS.indexOf(own) < AGENT_OUTPUT_LEVELS.indexOf(level)) level = own;
    if (own === "aggregates") rules.push({ minRows, extremes });
  }
  if (level !== "aggregates") return { level, ...AGENT_SUMMARY_INITIAL };
  return {
    level,
    minRows: Math.max(...rules.map((rule) => rule.minRows)),
    extremes:
      AGENT_EXTREMES[Math.min(...rules.map((rule) => AGENT_EXTREMES.indexOf(rule.extremes)))] ??
      "none",
  };
}

// ── Leer las copias ────────────────────────────────────────────────────────────────────

/** Una fuente lista para leerse: su copia de hoy y las columnas que se le dejan ver. */
export interface ChainSource {
  readonly name: string;
  readonly datasetId: string;
  readonly copy: SavedCopy;
  readonly columns: readonly string[];
}

export interface ChainReading {
  readonly owner: SavedReadingOwner;
  readonly sources: readonly ChainSource[];
  /**
   * La huella de lo que se lee: de cada origen, la de la copia elegida y las columnas ocultas que se
   * dejaron fuera. Es la que se anota en una copia que salga de aquí. Si algo cambió después de
   * elegir, no calza con la de hoy (`chainStamp`) y esa copia no se pone.
   */
  readonly stamp: string;
}

/**
 * Las copias de hoy de lo que lee un dataset. Cada origen tiene que estar en modo guardado con una
 * copia que valga: se lee lo guardado, no la fuente. Quien llama ya comprobó el acceso.
 */
export async function chainReading(
  deps: ChainDeps,
  db: DatabaseExecutor,
  actor: Actor,
  target: ChainTarget,
  references: readonly DatasetReference[],
  avoid: ReadonlySet<string>,
  reader: DataReader,
): Promise<ChainReading> {
  const { workspaceId } = target;
  if (references.length === 0) {
    throw new AppError("validation_failed", "This dataset does not read from any other", {
      details: { reason: "no_sources" },
    });
  }
  // Cada origen se elige una vez, aunque la consulta lo nombre con dos nombres: lo que se lee y lo
  // que se anota como leído tienen que ser lo mismo.
  const chosen = new Map<string, Omit<ChainSource, "name"> & { stamp: SourceStamp }>();
  const known: KnownStamps = new Map();
  for (const { name, datasetId } of references) {
    if (chosen.has(datasetId)) continue;
    const query = await publishedQuery(deps, db, { workspaceId, datasetId });
    const { versionId, definition, connectionId, template } = query;
    if (versionId === null || definition === null) {
      throw new AppError("conflict", "A dataset this one reads from is not available", {
        details: { reason: "source_missing", table: name },
      });
    }
    const context =
      template === null
        ? {}
        : usedContext(
            template,
            await queryContextOf(
              { db, ...(deps.now ? { now: deps.now } : {}) },
              actor,
              workspaceId,
            ),
          );
    const state = await savedStateOf(
      db,
      {
        workspaceId,
        datasetId,
        connectionId,
        versionId,
        context,
        connectionStamp: () =>
          connectionId === null
            ? chainStamp(
                deps,
                db,
                actor,
                workspaceId,
                definition.references,
                new Set([datasetId]),
                known,
              )
            : currentConnectionStamp(db, { workspaceId, connectionId }),
      },
      avoid,
    );
    if (state.kind !== "copy") {
      throw new AppError(
        "conflict",
        "A dataset this one reads from has no saved copy that is up to date",
        {
          details: {
            reason: state.kind === "live" ? "source_not_saved" : "source_copy_missing",
            table: name,
          },
        },
      );
    }
    const access = await datasetAccessDecision(db, actor, { workspaceId, datasetId }, reader);
    if (access !== null && !policyFits(access, state.copy.described)) throw restricted();
    const hidden = await hiddenColumns(db, actor, { workspaceId, datasetId });
    const columns = state.copy.columns.filter((column) => !hidden.includes(column));
    if (columns.length === 0) throw restricted();
    const { copy } = state;
    const stamp = { datasetId, fingerprint: copy.fingerprint, hidden };
    chosen.set(datasetId, { datasetId, copy, columns, stamp });
  }
  const read = [...chosen.values()];
  return {
    owner: {
      workspaceId,
      readingOf: target.datasetId,
      sources: read.map(({ datasetId, copy, columns }) => ({
        datasetId,
        table: copyTableOf(copy.id),
        columns,
      })),
    },
    sources: references.flatMap(({ name, datasetId }) => {
      const source = chosen.get(datasetId);
      if (source === undefined) return [];
      return [{ name, datasetId, copy: source.copy, columns: source.columns }];
    }),
    stamp: stampOf(read.map((source) => source.stamp)),
  };
}

/**
 * La consulta sobre las copias: cada origen es una tabla con su nombre, con solo las columnas que
 * se dejan ver, y el texto del dataset va entero dentro de unos paréntesis, con su propio `with` y
 * su orden.
 */
export function chainStatement(
  sql: string,
  sources: readonly ChainSource[],
  quote: (name: string) => string,
): string {
  const tables = sources.map(
    (source) =>
      `${quote(source.name)} as (select ${source.columns.map(quote).join(", ")} from ${quote(copyTableOf(source.copy.id))})`,
  );
  return `with ${tables.join(", ")} (\n${sql}\n)`;
}
