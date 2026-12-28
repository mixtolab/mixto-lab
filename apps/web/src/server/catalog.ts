/**
 * El catálogo de una conexión: leerlo de la fuente a través de su conector, guardar su foto y
 * servirla para explorarla y buscar (tarea 7 de F1).
 *
 * - `refreshCatalog` es lo único que habla con la fuente: abre una sesión con la bóveda (el
 *   conector va envuelto, así que nada de lo que diga lleva un secreto), pide el catálogo con un
 *   tope de recursos y plazo, y reemplaza la foto de la conexión.
 * - `getCatalog` y `getCatalogResource` leen solo la foto. Nunca van a la fuente: explorar no
 *   cuesta una consulta ni depende de que la fuente esté disponible.
 *
 * La foto es el documento `catalog-snapshot` (ADR 0005). Para buscar con fluidez, la foto leída
 * se guarda ya armada en memoria del proceso (`CatalogIndex`), una por conexión y por lectura:
 * pedir otra página o buscar de nuevo no vuelve a leer ni a validar el documento.
 *
 * Todo pide `connection.manage`, como el resto de las rutas de conexiones, salvo `getCatalogHints`
 * (tarea 31): los nombres que ofrece el editor de datasets, para quien edita consultas.
 */
import {
  type Catalog,
  type CatalogResource,
  type ConnectorNetwork,
  type ConnectorRegistry,
  isCommonType,
  toSourceErrorData,
} from "@mixto/connectors";
import {
  type Actor,
  AppError,
  assertCan,
  CATALOG_DESCRIPTION_MAX_LENGTH,
  CATALOG_MAX_COLUMNS,
  CATALOG_MAX_PATH_DEPTH,
  CATALOG_MAX_RESOURCES,
  CATALOG_NAME_MAX_LENGTH,
  type CatalogColumn,
  type CatalogResourceEntry,
  type CatalogSnapshot,
  catalogSnapshotDocument,
  isAppError,
  isUuid,
  type Logger,
  type SecretBox,
} from "@mixto/core";
import { catalogSnapshot, connection, type Database, findActor, recordAudit } from "@mixto/db";
import { CLOSE_GRACE_MS, closeWithin, withinTime } from "@mixto/query";
import { and, eq, isNull } from "drizzle-orm";
import {
  buildCatalogIndex,
  type CatalogIndex,
  type CatalogSearch,
  type CatalogSearchResult,
  findResource,
  fold,
  searchCatalog,
} from "./catalog-search";
import { openConnectionSession } from "./connection-vault";
import { assertManager } from "./connections";
import { assertFullConnectionAccess } from "./data-access";
import { violatesConstraint } from "./db-errors";

/** Cuánto puede tardar la lectura del catálogo, abrir la sesión incluido. */
export const CATALOG_TIMEOUT_MS = 60_000;

export interface CatalogDeps {
  db: Database;
  box: SecretBox;
  registry: ConnectorRegistry;
  network: ConnectorNetwork;
  logger: Logger;
  /** Plazo de la lectura. Sin él, `CATALOG_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Tope de recursos que se piden a la fuente. Sin él, `CATALOG_MAX_RESOURCES`. */
  maxResources?: number;
}

interface Target {
  workspaceId: string;
  connectionId: string;
}

/** Lo que se sabe de la foto sin abrirla. */
export interface CatalogSummary {
  connectionId: string;
  connectorId: string;
  /** Cuándo se leyó de la fuente. */
  readAt: Date;
  resourceCount: number;
  /** La fuente tiene más recursos que los guardados: lo que quedó fuera no se puede explorar. */
  truncated: boolean;
}

export type CatalogPage = CatalogSummary & CatalogSearchResult;

const notFound = () => new AppError("not_found", "Connection not found");

// ── Foto armada en memoria ─────────────────────────────────────────────────────────────

const INDEX_CACHE_SIZE = 8;
const holder = globalThis as typeof globalThis & {
  __mixtoCatalogIndexes?: Map<string, { version: string; index: CatalogIndex }>;
};

function indexCache(): Map<string, { version: string; index: CatalogIndex }> {
  if (!holder.__mixtoCatalogIndexes) holder.__mixtoCatalogIndexes = new Map();
  return holder.__mixtoCatalogIndexes;
}

function remember(connectionId: string, version: string, index: CatalogIndex): void {
  const cache = indexCache();
  cache.delete(connectionId);
  cache.set(connectionId, { version, index });
  // Se sale la que hace más tiempo que nadie usa.
  for (const key of cache.keys()) {
    if (cache.size <= INDEX_CACHE_SIZE) break;
    cache.delete(key);
  }
}

/**
 * Las columnas de resumen de la foto, y su "versión": `revision`, un valor al azar que la base le
 * pone a la fila en cada escritura (ADR 0078). No es la hora de lectura ni el número de
 * transacción: los dos pueden repetirse, y con ellos se serviría un índice viejo.
 */
const SUMMARY = {
  connectorId: catalogSnapshot.connectorId,
  resourceCount: catalogSnapshot.resourceCount,
  truncated: catalogSnapshot.truncated,
  readAt: catalogSnapshot.readAt,
  version: catalogSnapshot.revision,
};

async function loadSummary(
  db: Database,
  target: Target,
): Promise<(CatalogSummary & { version: string }) | null> {
  if (!isUuid(target.connectionId)) throw notFound();
  // Primero la conexión, con o sin foto: una que se está quitando (ADR 0056) ya no muestra la
  // última foto que se le sacó.
  const [exists] = await db
    .select({ id: connection.id })
    .from(connection)
    .where(
      and(
        eq(connection.id, target.connectionId),
        eq(connection.workspaceId, target.workspaceId),
        isNull(connection.deletingAt),
      ),
    );
  if (!exists) throw notFound();
  const [row] = await db
    .select(SUMMARY)
    .from(catalogSnapshot)
    .where(
      and(
        eq(catalogSnapshot.connectionId, target.connectionId),
        eq(catalogSnapshot.workspaceId, target.workspaceId),
      ),
    );
  // Sin foto: todavía no se leyó.
  if (!row) return null;
  return { ...row, connectionId: target.connectionId };
}

/** La foto lista para buscar: de la memoria si es la misma lectura, y si no, de la base. */
async function loadIndex(
  db: Database,
  target: Target,
  summary: CatalogSummary & { version: string },
): Promise<{ index: CatalogIndex; summary: CatalogSummary & { version: string } } | null> {
  const cached = indexCache().get(target.connectionId);
  if (cached && cached.version === summary.version) return { index: cached.index, summary };
  // La lectura del contenido y su versión van juntas: si alguien refrescó entre las dos
  // consultas, lo que se guarda en memoria es lo que de verdad se leyó.
  const [row] = await db
    .select({ ...SUMMARY, content: catalogSnapshot.content })
    .from(catalogSnapshot)
    .where(
      and(
        eq(catalogSnapshot.connectionId, target.connectionId),
        eq(catalogSnapshot.workspaceId, target.workspaceId),
      ),
    );
  if (!row) return null;
  // Un documento de una versión anterior se convierte en memoria (ADR 0005).
  const { value } = catalogSnapshotDocument.parse(row.content);
  const index = buildCatalogIndex(value);
  remember(target.connectionId, row.version, index);
  const { content: _content, ...rest } = row;
  return { index, summary: { ...rest, connectionId: target.connectionId } };
}

function publicSummary(summary: CatalogSummary): CatalogSummary {
  return {
    connectionId: summary.connectionId,
    connectorId: summary.connectorId,
    readAt: summary.readAt,
    resourceCount: summary.resourceCount,
    truncated: summary.truncated,
  };
}

// ── Leer la foto ───────────────────────────────────────────────────────────────────────

/**
 * Una página del catálogo guardado, con búsqueda. `null` si todavía no se leyó de la fuente
 * (se lee con `refreshCatalog`): pedir la foto nunca llama a la fuente.
 */
export async function getCatalog(
  deps: Pick<CatalogDeps, "db">,
  actor: Actor,
  target: Target & CatalogSearch,
): Promise<CatalogPage | null> {
  await assertManager(deps.db, actor, target.workspaceId, target.connectionId);
  const first = await loadSummary(deps.db, target);
  if (!first) return null;
  const loaded = await loadIndex(deps.db, target, first);
  if (!loaded) return null;
  const found = searchCatalog(loaded.index, {
    ...(target.q === undefined ? {} : { q: target.q }),
    ...(target.group === undefined ? {} : { group: target.group }),
    ...(target.offset === undefined ? {} : { offset: target.offset }),
    ...(target.limit === undefined ? {} : { limit: target.limit }),
  });
  return { ...publicSummary(loaded.summary), ...found };
}

/** Un recurso con todas sus columnas. Lanza `not_found` si la foto no lo tiene. */
export async function getCatalogResource(
  deps: Pick<CatalogDeps, "db">,
  actor: Actor,
  target: Target & { path: readonly string[] },
): Promise<{ summary: CatalogSummary; resource: CatalogResourceEntry }> {
  await assertManager(deps.db, actor, target.workspaceId, target.connectionId);
  const first = await loadSummary(deps.db, target);
  const loaded = first ? await loadIndex(deps.db, target, first) : null;
  const resource = loaded ? findResource(loaded.index, target.path) : null;
  if (!loaded || !resource) {
    throw new AppError("not_found", "The catalog has no such resource", {
      details: { reason: "no_such_resource" },
    });
  }
  return { summary: publicSummary(loaded.summary), resource };
}

// ── Los nombres del editor ─────────────────────────────────────────────────────────────

/** Cuántas tablas devuelve una búsqueda de nombres para el editor, como máximo. */
export const CATALOG_HINT_TABLES_MAX = 40;
/** Cuántas tablas pide el editor con sus columnas en una sola llamada, como máximo. */
export const CATALOG_HINT_RESOURCES_MAX = 8;
/** Cuántas columnas de una tabla se ofrecen, como máximo. */
export const CATALOG_HINT_COLUMNS_MAX = 1000;

export interface CatalogHints {
  readAt: Date;
  truncated: boolean;
  /** Tablas cuyo nombre calza con la búsqueda, por cercanía. */
  tables: { path: string[]; kind: CatalogResourceEntry["kind"] }[];
  /** Las columnas de las tablas que se pidieron por su ruta, si la foto las tiene. */
  resources: { path: string[]; columns: { name: string; type: CatalogColumn["type"] }[] }[];
}

/**
 * Los nombres de tablas y columnas que ofrece el editor de datasets (tarea 31). Lee solo la foto
 * guardada, nunca la fuente. Lo que pide es lo que pide escribir una consulta con SQL libre: poder
 * editar consultas **y ver toda la conexión** (`assertFullConnectionAccess`, la misma vara del
 * borrador y de publicar). Una conexión con una regla de fila o una clase de columna protegida no
 * le da nombres de tablas ni de columnas a quien no la ve entera: lo que no puede consultar, no
 * se lo nombra. No hay permiso nuevo. `null` si todavía no se leyó el catálogo.
 */
export async function getCatalogHints(
  deps: Pick<CatalogDeps, "db">,
  actor: Actor,
  target: Target & { q?: string | undefined; tables?: readonly (readonly string[])[] | undefined },
): Promise<CatalogHints | null> {
  const current = await findActor(deps.db, {
    userId: actor.userId,
    workspaceId: actor.workspaceId,
  });
  assertCan(current, "query.edit", { type: "query", workspaceId: target.workspaceId });
  if (current === null) throw new AppError("forbidden", "Not allowed");
  const first = await loadSummary(deps.db, target);
  // El acceso se mira antes de decir si hay foto: sin él no se responde nada de la conexión.
  await assertFullConnectionAccess(deps.db, current, target);
  if (!first) return null;
  const loaded = await loadIndex(deps.db, target, first);
  if (!loaded) return null;
  const term = fold(target.q ?? "").trim();
  const ranked: { entry: CatalogIndex["entries"][number]; score: number }[] = [];
  for (const entry of loaded.index.entries) {
    if (term === "") ranked.push({ entry, score: 0 });
    else if (entry.name === term) ranked.push({ entry, score: 0 });
    else if (entry.name.startsWith(term)) ranked.push({ entry, score: 1 });
    else if (entry.path.includes(term)) ranked.push({ entry, score: 2 });
  }
  if (term !== "") ranked.sort((a, b) => a.score - b.score);
  const tables = ranked.slice(0, CATALOG_HINT_TABLES_MAX).map(({ entry }) => ({
    path: [...entry.resource.path],
    kind: entry.resource.kind,
  }));
  const resources: CatalogHints["resources"] = [];
  for (const path of (target.tables ?? []).slice(0, CATALOG_HINT_RESOURCES_MAX)) {
    const resource = findResource(loaded.index, path);
    if (!resource) continue;
    resources.push({
      path: [...resource.path],
      columns: resource.columns
        .slice(0, CATALOG_HINT_COLUMNS_MAX)
        .map((column) => ({ name: column.name, type: column.type })),
    });
  }
  return {
    readAt: loaded.summary.readAt,
    truncated: loaded.summary.truncated,
    tables,
    resources,
  };
}

// ── Leer de la fuente ──────────────────────────────────────────────────────────────────

/** Una mitad de un carácter que va en dos partes, sin su pareja. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Un texto de la fuente, listo para guardarse: sin el carácter nulo ni medias parejas, que la
 * base no acepta en un JSON y tumbarían la foto entera, y corto al tope. El corte no parte un
 * carácter que va en dos partes (un emoji, por ejemplo).
 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return clean(text);
  // Se corta primero: limpiar un texto de 50 MB para guardar 200 caracteres sería trabajo tirado.
  // Si el corte cae entre las dos mitades de una pareja, la mitad que queda se descarta.
  const splitsPair =
    max > 0 && isHighSurrogate(text.charCodeAt(max - 1)) && isLowSurrogate(text.charCodeAt(max));
  return clean(text.slice(0, splitsPair ? max - 1 : max));
}

function clean(text: string): string {
  return text.replaceAll("\u0000", "�").replace(LONE_SURROGATE, "�");
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

function columnOf(column: NonNullable<CatalogResource["columns"]>[number]): CatalogColumn {
  return {
    name: clip(column.name, CATALOG_NAME_MAX_LENGTH),
    // Un tipo fuera del contrato no debería llegar: el conector no pasaría la suite.
    type: isCommonType(column.type) ? column.type : "text",
    sourceType:
      column.sourceType === undefined || column.sourceType === ""
        ? null
        : clip(column.sourceType, CATALOG_NAME_MAX_LENGTH),
    nullable: column.nullable ?? null,
  };
}

function entryOf(resource: CatalogResource): CatalogResourceEntry | null {
  const path = resource.path
    .slice(0, CATALOG_MAX_PATH_DEPTH)
    .map((segment) => clip(segment, CATALOG_NAME_MAX_LENGTH));
  if (path.length === 0) return null;
  const columns = resource.columns ?? [];
  return {
    path,
    kind: resource.kind,
    description:
      resource.description === undefined || resource.description === ""
        ? null
        : clip(resource.description, CATALOG_DESCRIPTION_MAX_LENGTH),
    rowCount:
      resource.rowCount !== undefined && Number.isSafeInteger(resource.rowCount)
        ? Math.max(0, resource.rowCount)
        : null,
    columnCount: columns.length,
    columns: columns.slice(0, CATALOG_MAX_COLUMNS).map(columnOf),
  };
}

/** Del catálogo que entregó el conector al documento que se guarda. Es pura, y se prueba sola. */
export function snapshotFromCatalog(catalog: Catalog, maxResources: number): CatalogSnapshot {
  const cap = Math.min(maxResources, CATALOG_MAX_RESOURCES);
  const entries: CatalogResourceEntry[] = [];
  const seen = new Set<string>();
  let repeated = false;
  for (const resource of catalog.resources) {
    if (entries.length === cap) break;
    const entry = entryOf(resource);
    if (!entry) continue;
    // Dos recursos con la misma ruta (la fuente la repite, o dos nombres largos quedan iguales
    // al cortarlos) no se pueden distinguir al abrirlos: se guarda el primero y la foto se marca
    // como cortada, porque el otro no se puede explorar.
    const key = JSON.stringify(entry.path);
    if (seen.has(key)) {
      repeated = true;
      continue;
    }
    seen.add(key);
    entries.push(entry);
  }
  return {
    resources: entries,
    // Si el conector devolvió más de lo pedido, lo que sobró también cuenta como cortado.
    truncated: catalog.truncated || catalog.resources.length > cap || repeated,
  };
}

const noCatalog = () =>
  new AppError("validation_failed", "This connector cannot list its resources", {
    details: { reason: "no_catalog" },
  });

/** Que la conexión exista y que su conector sepa listar sus recursos, sin ir a la fuente. */
async function assertCanList(deps: Pick<CatalogDeps, "db" | "registry">, target: Target) {
  if (!isUuid(target.connectionId)) throw notFound();
  const [row] = await deps.db
    .select({ connectorId: connection.connectorId })
    .from(connection)
    .where(
      and(
        eq(connection.id, target.connectionId),
        eq(connection.workspaceId, target.workspaceId),
        isNull(connection.deletingAt),
      ),
    );
  if (!row) throw notFound();
  // Un conector que no está instalado lo rechaza la bóveda, con su motivo.
  const installed = deps.registry.get(row.connectorId);
  if (installed && !installed.manifest.capabilities.includes("catalog")) throw noCatalog();
}

/**
 * El plazo vencido se dice como del catálogo, no como de una consulta. Y si el conector dice qué hacer
 * (una cuenta que no se usa para consultar, por ejemplo), eso va en la respuesta: el catálogo solo lo
 * lee quien administra la conexión (ADR 0285).
 */
function catalogError(error: unknown): unknown {
  const help = toSourceErrorData(error)?.help;
  if (isAppError(error) && help !== undefined) {
    return new AppError("source_error", error.message, {
      details: { ...error.details, help },
      cause: error,
    });
  }
  if (isAppError(error) && error.code === "source_error" && error.details.limit === "time") {
    return new AppError(
      "source_error",
      "Reading the catalog did not finish within the time limit",
      {
        details: error.details,
      },
    );
  }
  return error;
}

/**
 * Lee el catálogo de la fuente y reemplaza la foto de la conexión. Es lo único que va a la
 * fuente. Falla con el error de la fuente (clase y mensaje en llano) si ella falla, y con
 * `no_catalog` si el conector no sabe listar sus recursos.
 */
export async function refreshCatalog(
  deps: CatalogDeps,
  actor: Actor,
  target: Target & { signal?: AbortSignal },
): Promise<CatalogSummary> {
  await assertManager(deps.db, actor, target.workspaceId, target.connectionId);
  const log = deps.logger.child({ connection: target.connectionId });
  const maxResources = Math.min(deps.maxResources ?? CATALOG_MAX_RESOURCES, CATALOG_MAX_RESOURCES);
  const started = performance.now();
  const timeoutMs = deps.timeoutMs ?? CATALOG_TIMEOUT_MS;
  // Un conector que no sabe listar sus recursos se rechaza sin abrir nada en la fuente.
  await assertCanList(deps, target);

  let read: { connectorId: string; catalog: Catalog };
  try {
    read = await withinTime(
      timeoutMs,
      target.signal,
      async (signal) => {
        const { connector, session } = await openConnectionSession(
          { ...deps, log },
          { workspaceId: target.workspaceId, connectionId: target.connectionId, signal },
        );
        // La sesión se cierra una vez: al terminar, o apenas vence el plazo o se cancela, aunque
        // el conector no conteste. Si no, una fuente que no responde deja la sesión abierta.
        let closing: Promise<void> | undefined;
        const close = () => {
          closing ??= closeWithin(session, CLOSE_GRACE_MS);
          return closing;
        };
        const onAbort = () => void close();
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          signal.throwIfAborted();
          if (!connector.manifest.capabilities.includes("catalog") || !session.introspect) {
            throw noCatalog();
          }
          const catalog = await session.introspect({ maxResources }, { signal });
          return { connectorId: connector.manifest.id, catalog };
        } finally {
          signal.removeEventListener("abort", onAbort);
          await close();
        }
      },
      () => {},
    );
  } catch (error) {
    throw catalogError(error);
  }

  const snapshot = snapshotFromCatalog(read.catalog, maxResources);
  const content = catalogSnapshotDocument.serialize(snapshot);
  const values = {
    workspaceId: target.workspaceId,
    connectionId: target.connectionId,
    content,
    resourceCount: snapshot.resources.length,
    truncated: snapshot.truncated,
    connectorId: read.connectorId,
    readAt: new Date(),
    readBy: actor.userId,
  };
  let saved: { readAt: Date } | undefined;
  try {
    // La foto y su fila de auditoría van juntas (ADR 0043). La fila dice cuántos recursos y nada
    // de su contenido: leer el catálogo no es un cambio de configuración, pero sí un acceso a la
    // fuente que la persona pidió.
    saved = await deps.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(catalogSnapshot)
        .values(values)
        .onConflictDoUpdate({
          target: catalogSnapshot.connectionId,
          set: {
            content: values.content,
            resourceCount: values.resourceCount,
            truncated: values.truncated,
            connectorId: values.connectorId,
            readAt: values.readAt,
            readBy: values.readBy,
          },
        })
        .returning({ readAt: catalogSnapshot.readAt });
      await recordAudit(tx, {
        workspaceId: target.workspaceId,
        actorId: actor.userId,
        action: "connection.catalog_refreshed",
        entityType: "connection",
        entityId: target.connectionId,
        after: { resources: values.resourceCount, truncated: values.truncated },
      });
      return row;
    });
  } catch (error) {
    // Borraron la conexión mientras se leía el catálogo.
    if (violatesConstraint(error, "catalog_snapshot_connection_fk")) throw notFound();
    throw error;
  }
  log.info("catalog.refreshed", {
    resources: snapshot.resources.length,
    truncated: snapshot.truncated,
    durationMs: Math.round(performance.now() - started),
  });
  return {
    connectionId: target.connectionId,
    connectorId: read.connectorId,
    readAt: saved?.readAt ?? values.readAt,
    resourceCount: values.resourceCount,
    truncated: values.truncated,
  };
}
