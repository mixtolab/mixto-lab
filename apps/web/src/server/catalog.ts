/**
 * A connection's catalog: reading it from the source through its connector, saving its snapshot and
 * serving it to explore and search it (F1 task 7).
 *
 * - `refreshCatalog` is the only thing that talks to the source: it opens a session with the vault
 *   (the connector goes wrapped, so nothing it says carries a secret), asks for the catalog with a
 *   cap of resources and a deadline, and replaces the connection's snapshot.
 * - `getCatalog` and `getCatalogResource` read only the snapshot. They never go to the source:
 *   exploring costs no query and does not depend on the source being available.
 *
 * The snapshot is the `catalog-snapshot` document (ADR 0005). To search fluently, the snapshot read
 * is kept already built in the process memory (`CatalogIndex`), one per connection and per read:
 * asking for another page or searching again does not read or validate the document again.
 *
 * Everything asks for `connection.manage`, like the rest of the connection routes, except
 * `getCatalogHints` (task 31): the names the dataset editor offers, for whoever edits queries.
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

/** How long reading the catalog may take, opening the session included. */
export const CATALOG_TIMEOUT_MS = 60_000;

export interface CatalogDeps {
  db: Database;
  box: SecretBox;
  registry: ConnectorRegistry;
  network: ConnectorNetwork;
  logger: Logger;
  /** Deadline of the read. Without it, `CATALOG_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Cap of resources asked from the source. Without it, `CATALOG_MAX_RESOURCES`. */
  maxResources?: number;
}

interface Target {
  workspaceId: string;
  connectionId: string;
}

/** What is known about the snapshot without opening it. */
export interface CatalogSummary {
  connectionId: string;
  connectorId: string;
  /** When it was read from the source. */
  readAt: Date;
  resourceCount: number;
  /** The source has more resources than those saved: what was left out cannot be explored. */
  truncated: boolean;
}

export type CatalogPage = CatalogSummary & CatalogSearchResult;

const notFound = () => new AppError("not_found", "Connection not found");

// ── Snapshot built in memory ─────────────────────────────────────────────────────────────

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
  // The one nobody has used for the longest goes out.
  for (const key of cache.keys()) {
    if (cache.size <= INDEX_CACHE_SIZE) break;
    cache.delete(key);
  }
}

/**
 * The summary columns of the snapshot, and its "version": `revision`, a random value the database
 * sets on the row on each write (ADR 0078). It is not the read time or the transaction number: both
 * can repeat, and with them an old index would be served.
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
  // First the connection, with or without a snapshot: one being removed (ADR 0056) no longer shows
  // the last snapshot taken of it.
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
  // Without a snapshot: it has not been read yet.
  if (!row) return null;
  return { ...row, connectionId: target.connectionId };
}

/**
 * The snapshot ready to search: from memory if it is the same read, and if not, from the database.
 */
async function loadIndex(
  db: Database,
  target: Target,
  summary: CatalogSummary & { version: string },
): Promise<{ index: CatalogIndex; summary: CatalogSummary & { version: string } } | null> {
  const cached = indexCache().get(target.connectionId);
  if (cached && cached.version === summary.version) return { index: cached.index, summary };
  // Reading the content and its version go together: if someone refreshed between the two queries,
  // what is kept in memory is what was really read.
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
  // A document of an earlier version is converted in memory (ADR 0005).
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

// ── Reading the snapshot ───────────────────────────────────────────────────────────────────────

/**
 * A page of the saved catalog, with search. `null` if it has not yet been read from the source (it
 * is read with `refreshCatalog`): asking for the snapshot never calls the source.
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

/** A resource with all its columns. Throws `not_found` if the snapshot does not have it. */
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

// ── What there is to bring ─────────────────────────────────────────────────────────────

/** A table of the saved catalog, with its columns. */
interface CataloguedTable {
  readonly path: readonly string[];
  readonly rows: number | null;
  readonly columns: readonly Pick<CatalogColumn, "name" | "type">[];
}

/**
 * The tables of the saved catalog, for the list of what can be brought (ADR 0391). It does not look
 * at who asks: whoever calls it already knows they see the whole connection. `null` if the catalog
 * has not been read yet.
 */
export async function catalogTables(
  db: Database,
  target: Target,
  { q, limit }: { readonly q: string; readonly limit: number },
): Promise<{ total: number; tables: { path: string[]; rows: number | null }[] } | null> {
  const first = await loadSummary(db, target);
  const loaded = first === null ? null : await loadIndex(db, target, first);
  if (loaded === null) return null;
  const { total, resources } = searchCatalog(loaded.index, { q, limit });
  return { total, tables: resources.map(({ path, rowCount }) => ({ path, rows: rowCount })) };
}

/** One of them. The same as above: whoever calls it already looked at who asks. */
export async function catalogTable(
  db: Database,
  target: Target,
  path: readonly string[],
): Promise<CataloguedTable | null> {
  const first = await loadSummary(db, target);
  const loaded = first === null ? null : await loadIndex(db, target, first);
  const found = loaded === null ? null : findResource(loaded.index, path);
  return found === null ? null : { path: found.path, rows: found.rowCount, columns: found.columns };
}

// ── The editor names ─────────────────────────────────────────────────────────────

/** How many tables a name search for the editor returns, at most. */
export const CATALOG_HINT_TABLES_MAX = 40;
/** How many tables the editor asks for with their columns in a single call, at most. */
export const CATALOG_HINT_RESOURCES_MAX = 8;
/** How many columns of a table are offered, at most. */
export const CATALOG_HINT_COLUMNS_MAX = 1000;

export interface CatalogHints {
  readAt: Date;
  truncated: boolean;
  /** Tables whose name matches the search, by closeness. */
  tables: { path: string[]; kind: CatalogResourceEntry["kind"] }[];
  /** The columns of the tables asked for by their path, if the snapshot has them. */
  resources: { path: string[]; columns: { name: string; type: CatalogColumn["type"] }[] }[];
}

/**
 * The table and column names the dataset editor offers (task 31). It reads only the saved snapshot,
 * never the source. What it asks for is what writing a query with free SQL asks: being able to edit
 * queries **and seeing the whole connection** (`assertFullConnectionAccess`, the same bar as the
 * draft and publishing). A connection with a row rule or a protected column class gives no table or
 * column names to whoever does not see it whole: what they cannot query is not named to them. There
 * is no new permission. `null` if the catalog has not been read yet.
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
  // Access is looked at before saying whether there is a snapshot: without it nothing about the
  // connection is answered.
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

// ── Reading from the source ──────────────────────────────────────────────────────────────────

/** One half of a character that goes in two parts, without its pair. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * A text from the source, ready to be saved: without the null character or half pairs, which the
 * database does not accept in a JSON and would bring down the whole snapshot, and short to the cap.
 * The cut does not split a character that goes in two parts (an emoji, for example).
 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return clean(text);
  // It is cut first: cleaning a 50 MB text to save 200 characters would be wasted work. If the cut
  // falls between the two halves of a pair, the half that is left is discarded.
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
    // A type outside the contract should not arrive: the connector would not pass the suite.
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

/**
 * From the catalog the connector delivered to the document that is saved. It is pure, and tested on
 * its own.
 */
export function snapshotFromCatalog(catalog: Catalog, maxResources: number): CatalogSnapshot {
  const cap = Math.min(maxResources, CATALOG_MAX_RESOURCES);
  const entries: CatalogResourceEntry[] = [];
  const seen = new Set<string>();
  let repeated = false;
  for (const resource of catalog.resources) {
    if (entries.length === cap) break;
    const entry = entryOf(resource);
    if (!entry) continue;
    // Two resources with the same path (the source repeats it, or two long names end up the same on
    // cutting them) cannot be told apart on opening them: the first is saved and the snapshot is
    // marked as cut, because the other cannot be explored.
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
    // If the connector returned more than asked, what was left over also counts as cut.
    truncated: catalog.truncated || catalog.resources.length > cap || repeated,
  };
}

const noCatalog = () =>
  new AppError("validation_failed", "This connector cannot list its resources", {
    details: { reason: "no_catalog" },
  });

/**
 * That the connection exists and that its connector knows how to list its resources, without going
 * to the source.
 */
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
  // A connector that is not installed is rejected by the vault, with its reason.
  const installed = deps.registry.get(row.connectorId);
  if (installed && !installed.manifest.capabilities.includes("catalog")) throw noCatalog();
}

/**
 * The expired deadline is said as the catalog's, not as a query's. And if the connector says what to
 * do (an account that is not used to query, for example), that goes in the answer: the catalog is read
 * only by whoever administers the connection (ADR 0285).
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
 * Reads the catalog from the source and replaces the connection's snapshot. It is the only thing
 * that goes to the source. It fails with the source's error (class and plain message) if it fails,
 * and with `no_catalog` if the connector does not know how to list its resources.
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
  // A connector that does not know how to list its resources is rejected without opening anything
  // in the source.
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
        // The session is closed once: on finishing, or as soon as the deadline expires or it is
        // cancelled, even if the connector does not answer. If not, a source that does not respond
        // leaves the session open.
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
    // The snapshot and its audit row go together (ADR 0043). The row says how many resources and
    // nothing of their content: reading the catalog is not a configuration change, but it is an
    // access to the source that the person asked for.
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
    // The connection was deleted while the catalog was being read.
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
