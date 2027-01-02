/**
 * Result cache of the query engine (F1 task 10, ADR 0041), on the app side: what policy rules, the
 * key of each result, and how it is invalidated. Saving, compressing, sending the large to the file
 * store and the wait shared between instances belong to `@mixto/platform` (`createResultCache`);
 * here it is decided what is saved and under which key.
 *
 * The rules of the data access contract (ADR 0032) this key meets:
 * 1. The key carries the whole fingerprint of the query (`queryFingerprint`: values, context
 *    variables used and the access decision of whoever asks) plus the dataset and its version. It
 *    adds the connection (a dataset moves without changing version), the state of the connection,
 *    the limits whoever queries asked for and the invalidation generation. It removes nothing and
 *    does not build the access part on its own: it takes it from the fingerprint.
 * 2. What `executeQuery` returns with that same decision is saved, already filtered. Never raw rows
 *    to filter afterwards.
 * 3. The access decision is taken on each request, before looking here; and free SQL (a loose query
 *    or a draft) does not enter the cache: it runs as before, after `assertFullConnectionAccess`. A
 *    change of policy or values changes the key on the next request: there is no need to invalidate
 *    to be correct.
 */
import { createHash, randomUUID } from "node:crypto";
import { type ColumnInfo, isCommonType, type Row } from "@mixto/connectors";
import {
  AppError,
  type CachePolicy,
  cachePolicyFromColumns,
  installationCachePolicy,
  resolveCachePolicy,
} from "@mixto/core";
import { connection, type DatabaseExecutor, dataset, materialization, workspace } from "@mixto/db";
import {
  CACHE_OPERATION_MS,
  type Cache,
  createDeadlineCache,
  type JsonValue,
  type ResultCache,
} from "@mixto/platform";
import {
  cacheExpiresAt,
  type QueryLimits,
  type QueryResult,
  type QueryStats,
  type TruncatedBy,
} from "@mixto/query";
import { and, eq } from "drizzle-orm";

/**
 * The format of the key and of what is saved. Raising it leaves what came before unused.
 *
 * Version 2 (ADR 0066): the placeholder of a parameter goes with the name of its type in the
 * sources that declare it, so the same query with the same values may give another result than with
 * the previous engine (`{{a}} < {{b}}` compared 9 and 10 as texts). What was saved before is not
 * served.
 */
const KEY_VERSION = 2;

/** What the query engine needs to use the cache. Without this, there is no cache (as before). */
export interface QueryCacheDeps {
  results: ResultCache;
  /** The installation cache: from it come the invalidation generations. */
  cache: Cache;
  /** The default policy of the installation (`QUERY_CACHE_DEFAULT_SECONDS`). */
  installation: CachePolicy;
  /** The longest a saved result lives (`QUERY_CACHE_MAX_AGE_HOURS`). */
  maxAgeMs: number;
  /** The clock `results` was built with: from it comes the age of what is delivered. */
  now: () => Date;
}

export function installationPolicyOf(defaultSeconds: number): CachePolicy {
  return installationCachePolicy(defaultSeconds);
}

// ── What policy rules, and what of the connection enters the key ──────────────────────────────

export interface CacheContext {
  policy: CachePolicy;
  source: "dataset" | "connection" | "installation";
  /** The workspace time zone: "until a time of day" depends on it. */
  timezone: string;
  /** What state of the connection produced the result (see `connectionStamp`). */
  connectionStamp: string;
  /**
   * How long after expiring what was saved is delivered, in milliseconds ("serve and refresh", ADR
   * 0111). Zero: the expired is never delivered. Only with a policy that expires by time: a
   * `manual` one does not expire, and the life cap of the installation always rules.
   */
  staleMs: number;
  /** The version published today, or `null` if there is none: a waiting refresh is checked with it. */
  publishedVersionId: string | null;
}

/**
 * A fingerprint of what identifies which source a connection talks to and with which credential:
 * the connector, the version of its saved data, the data that are not secrets (server, database,
 * user) and the secrets as they are sealed in the database. Changing where a connection points or
 * its credential changes the key: nobody receives what another source or another account answered
 * (in a warehouse or an API, the credential decides what is seen). It does not include the name or
 * the date of the last test, which do not change what is read.
 *
 * The secrets are not opened: the fingerprint of their sealed text enters, which the vault gives
 * (`sealedSecretsStamp` in `connection-vault.ts`, the only module that touches that table) and
 * which changes each time it is written (the sealing carries a random number). That is why writing
 * the same password again, or rotating the master key, also changes the key: what was saved is
 * calculated again once, which is the safe side (task 10 review).
 */
export function connectionStamp(row: {
  connectorId: string;
  settingsVersion: number;
  config: unknown;
  /** The fingerprint of the sealed secrets of the connection; `null` if it has none. */
  secrets: string | null;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([row.connectorId, row.settingsVersion, stable(row.config), row.secrets]),
      "utf8",
    )
    .digest("hex");
}

/** The JSON with the keys of each object in order, so that the same data always give the same. */
export function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, stable(inner)]),
    );
  }
  return value;
}

/**
 * The policy that rules a dataset and what enters its key from the connection. `secretsStamp` gives
 * the fingerprint of the connection secrets (the vault, which is what can read them); it is asked
 * for only if the policy saves something.
 */
export async function cacheContextOf(
  db: DatabaseExecutor,
  installation: CachePolicy,
  target: { workspaceId: string; datasetId: string },
  secretsStamp: () => Promise<string | null>,
): Promise<CacheContext | null> {
  const [row] = await db
    .select({
      datasetPolicy: dataset.cachePolicy,
      datasetSeconds: dataset.cacheSeconds,
      datasetDailyAt: dataset.cacheDailyAt,
      datasetStaleSeconds: dataset.cacheStaleSeconds,
      publishedVersionId: dataset.publishedVersionId,
      connectionPolicy: connection.cachePolicy,
      connectionSeconds: connection.cacheSeconds,
      connectionDailyAt: connection.cacheDailyAt,
      connectorId: connection.connectorId,
      settingsVersion: connection.settingsVersion,
      config: connection.config,
      timezone: workspace.timezone,
    })
    .from(dataset)
    .innerJoin(connection, eq(connection.id, dataset.connectionId))
    .innerJoin(workspace, eq(workspace.id, dataset.workspaceId))
    .where(and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId)));
  if (!row) return null;
  const { policy, source } = resolveCachePolicy({
    dataset: cachePolicyFromColumns({
      cachePolicy: row.datasetPolicy,
      cacheSeconds: row.datasetSeconds,
      cacheDailyAt: row.datasetDailyAt,
    }),
    connection: cachePolicyFromColumns({
      cachePolicy: row.connectionPolicy,
      cacheSeconds: row.connectionSeconds,
      cacheDailyAt: row.connectionDailyAt,
    }),
    installation,
  });
  const secrets = policy.kind === "none" ? null : await secretsStamp();
  return {
    policy,
    source,
    publishedVersionId: row.publishedVersionId,
    timezone: row.timezone,
    connectionStamp: connectionStamp({ ...row, secrets }),
    staleMs:
      (policy.kind === "duration" || policy.kind === "daily_at") && row.datasetStaleSeconds !== null
        ? row.datasetStaleSeconds * 1000
        : 0,
  };
}

/**
 * What a file connection has loaded in the materialization store (ADR 0033): a fingerprint of the
 * row of each of its tables (which it is, in what state its last load is and when it ended). A
 * query over the store sees only the tables of its connection (ADR 0064): reloading, adding or
 * removing one changes what the queries of that connection can deliver, so it changes the key of
 * those and of no other. It comes from the database and not from a notice: it does not depend on
 * anyone remembering to invalidate, or on the cache being up.
 *
 * The load changes the row on starting (`load_id`, new on each load) and on ending
 * (`refreshed_at`), and the store table changes between the two. **While some row of the connection
 * is in `loading` there is no fingerprint (`null`) and the cache is not used**: what is calculated
 * in between may be the old table or the new one, and if the load does not get marked ready (it
 * fails or dies between changing the table and noting it) the row does not change again on its own,
 * so a key built in that state would keep delivering the old table (integration review, ADR 0041).
 * The load of another connection does not touch it: this one does not read its tables.
 *
 * Removing a table deletes its row, so the fingerprint may go back to a value it already had. That
 * is why whoever calculates reads it again on finishing and only saves if it did not change (`keep`
 * in `query-run-cache.ts`): what saw something other than that of its fingerprint does not stay
 * under it.
 *
 * Before ADR 0064 the fingerprint gathered the rows of the whole workspace. There is no need to
 * change the key version: a key from then only matches one from now if all the rows of the
 * workspace belonged to this connection (or there were none), and in that case the query saw the
 * same tables it sees today.
 */
export async function storeStamp(
  db: DatabaseExecutor,
  target: { workspaceId: string; connectionId: string },
): Promise<string | null> {
  const rows = await db
    .select({
      id: materialization.id,
      connectionId: materialization.connectionId,
      tableName: materialization.tableName,
      status: materialization.status,
      loadId: materialization.loadId,
      refreshedAt: materialization.refreshedAt,
      rowCount: materialization.rowCount,
      sourceFingerprint: materialization.sourceFingerprint,
    })
    .from(materialization)
    .where(
      and(
        eq(materialization.workspaceId, target.workspaceId),
        eq(materialization.connectionId, target.connectionId),
      ),
    )
    .orderBy(materialization.id);
  if (rows.some((row) => row.status === "loading")) return null;
  return createHash("sha256")
    .update(
      JSON.stringify(
        rows.map((row) => [
          row.id,
          row.connectionId,
          row.tableName,
          row.status,
          row.loadId,
          row.refreshedAt?.toISOString() ?? null,
          row.rowCount,
          row.sourceFingerprint,
        ]),
      ),
      "utf8",
    )
    .digest("hex");
}

// ── Invalidation ───────────────────────────────────────────────────────────────────────────────

/** How far it is invalidated: the whole workspace, a connection or a dataset. */
export type InvalidationScope =
  | { kind: "all" }
  | { kind: "connection"; connectionId: string }
  | { kind: "dataset"; datasetId: string };

/**
 * The cache cannot delete by prefix, so invalidating is changing the "generation" of a scope: a
 * random value that goes inside the key of each result. What was saved with the earlier generation
 * is left without a key that finds it and goes away on its own, by its expiry. A query that had
 * already started when it was invalidated saves its result with the old generation: nobody sees it.
 *
 * **A missing generation never has the value it had before.** It may be missing because it
 * was never created, because it expired or because the cache evicted it (Redis short of memory; ADR
 * 0097). If missing were a fixed value (before, "0"), the result saved with that value before
 * invalidating would have a key again and the invalidated would be delivered. That is why on
 * reading it, if it is missing, a new random one is created (`readEpochs`).
 */
export function epochName(workspaceId: string, scope: InvalidationScope): string {
  switch (scope.kind) {
    case "all":
      return `qepoch/${workspaceId}/all`;
    case "connection":
      return `qepoch/${workspaceId}/c/${scope.connectionId}`;
    case "dataset":
      return `qepoch/${workspaceId}/d/${scope.datasetId}`;
  }
}

/**
 * How long a generation created on reading lives: more than a result can live (the largest
 * `QUERY_CACHE_MAX_AGE_HOURS` the configuration accepts, 8760 hours, plus one of margin). Nothing
 * depends on this: if it expired before, the next read creates another and what was saved with the
 * earlier one is calculated again, which is the same as an invalidation.
 */
const NEW_EPOCH_TTL_MS = (8760 + 1) * 3_600_000;

/**
 * How many times it is tried to agree on a generation with the other instances before giving up.
 */
const EPOCH_ATTEMPTS = 3;

export interface Epochs {
  all: string;
  connection: string;
  dataset: string;
}

/**
 * Reads the generation of a scope. If it is missing it creates it, with a random value and
 * `setIfAbsent`: if two instances do it at once, only one wins and both use the same. It serves the
 * same with any cache (memory, Postgres, Redis), without code of its own for any.
 */
async function readEpoch(cache: Cache, name: string): Promise<string> {
  for (let attempt = 0; attempt < EPOCH_ATTEMPTS; attempt += 1) {
    const found = await cache.get(name);
    if (typeof found === "string") return found;
    if (found !== undefined) break;
    const created = randomUUID();
    if (await cache.setIfAbsent(name, created, { ttlMs: NEW_EPOCH_TTL_MS })) return created;
    // Another instance created it in between: theirs is read.
  }
  // Without a firm generation the key cannot be built: the caller goes on without cache.
  throw new AppError("internal", "The cache generation could not be read", {
    details: { reason: "cache_epoch_unreadable" },
  });
}

/**
 * The generations are read straight from the cache, before reaching `serve`: with a deadline per
 * operation (ADR 0083, "Changes from the review"). If the cache does not respond, it fails when the
 * deadline expires, and the caller goes on without cache, the same as with any other failure. A
 * missing one is created on reading it (see `epochName`).
 */
export async function readEpochs(
  cache: Cache,
  /** `connectionId`: `null` in a dataset that is made from others, which is of no connection. */
  target: { workspaceId: string; connectionId: string | null; datasetId: string },
  operationMs: number = CACHE_OPERATION_MS,
): Promise<Epochs> {
  const timed = createDeadlineCache(cache, operationMs);
  const { connectionId } = target;
  const [all, conn, ds] = await Promise.all([
    readEpoch(timed, epochName(target.workspaceId, { kind: "all" })),
    connectionId === null
      ? ""
      : readEpoch(timed, epochName(target.workspaceId, { kind: "connection", connectionId })),
    readEpoch(
      timed,
      epochName(target.workspaceId, { kind: "dataset", datasetId: target.datasetId }),
    ),
  ]);
  return { all, connection: conn, dataset: ds };
}

/**
 * Invalidates what was saved of a scope: from here on no request finds it. The caller decides
 * whether the person can do it and notes it in the audit (task 19).
 */
export async function invalidateQueryCache(
  deps: Pick<QueryCacheDeps, "cache" | "maxAgeMs">,
  workspaceId: string,
  scope: InvalidationScope,
  operationMs: number = CACHE_OPERATION_MS,
): Promise<void> {
  // The generation lives what the oldest thing it could have saved lives, plus a margin. If it goes
  // missing before (evicted) or after (expired), the next read creates another: nothing is revived.
  // With a deadline: if the cache does not respond, invalidating fails instead of staying waiting.
  // If the write arrives later anyway, what was saved is left invalidated then: it never revives
  // anything.
  await createDeadlineCache(deps.cache, operationMs).set(
    epochName(workspaceId, scope),
    randomUUID(),
    { ttlMs: deps.maxAgeMs + 3_600_000 },
  );
}

// ── The key ───────────────────────────────────────────────────────────────────────────────────

/** What is kept: the rows of a dataset, or what a statement of a model worked out of several. */
export type CachedReading =
  /** `version`: the number of the published version that runs. */
  | { readonly kind: "dataset"; readonly id: string; readonly version: number }
  /**
   * The datasets whose published text is already inside the statement: another version is another
   * statement, and so another fingerprint.
   */
  | { readonly kind: "model"; readonly ids: readonly string[] };

export interface CacheKeyParts {
  workspaceId: string;
  connectionId: string;
  connectionStamp: string;
  of: CachedReading;
  /**
   * The fingerprint of the query (`queryFingerprint`): values, context used and access decision. It
   * enters whole.
   */
  fingerprint: string;
  /** The limits it runs with: a result cut to fewer rows does not serve whoever asks for more. */
  limits: QueryLimits;
  /** One for each dataset it reads, in the order of `of`. */
  epochs: readonly Epochs[];
  /**
   * Only if the connection runs over the materialization store (files): what is loaded in the
   * workspace (`storeStamp`). `null` in the rest.
   */
  store: string | null;
}

/**
 * SHA-256 of everything that makes a result different. Two requests share if, and only if, it is equal.
 */
export function queryCacheDigest(parts: CacheKeyParts): string {
  const { limits, of } = parts;
  return createHash("sha256")
    .update(
      JSON.stringify({
        v: KEY_VERSION,
        workspace: parts.workspaceId,
        connection: parts.connectionId,
        connectionStamp: parts.connectionStamp,
        ...(of.kind === "dataset"
          ? { dataset: of.id, version: of.version }
          : { datasets: [...of.ids] }),
        fingerprint: parts.fingerprint,
        limits: [limits.maxRows, limits.timeoutMs, limits.maxResultBytes, limits.maxBytesRead],
        epochs: parts.epochs.flatMap((one) => [one.all, one.connection, one.dataset]),
        store: parts.store,
      }),
      "utf8",
    )
    .digest("hex");
}

// ── What is saved ───────────────────────────────────────────────────────────────────────────

/** A `QueryResult` as it is saved: flat JSON. It carries its columns, with `masked` (ADR 0038). */
export type StoredQueryResult = {
  columns: { name: string; type: string; masked?: true }[];
  rows: JsonValue[][];
  truncated: boolean;
  truncatedBy: TruncatedBy | null;
  stats: {
    rows: number;
    resultBytes: number;
    bytesRead: number | null;
    estimatedBytesRead: number | null;
    durationMs: number;
  };
};

export function toStored(result: QueryResult): StoredQueryResult {
  return {
    columns: result.columns.map((column) => ({
      name: column.name,
      type: column.type,
      ...(column.masked === true ? { masked: true as const } : {}),
    })),
    rows: result.rows.map((row) => [...row]),
    truncated: result.truncated,
    truncatedBy: result.truncatedBy,
    stats: { ...result.stats },
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * What was saved back to a result, or `null` if it does not have the shape (it is calculated
 * again).
 */
export function fromStored(value: unknown): QueryResult | null {
  if (!isRecord(value) || !Array.isArray(value.columns) || !Array.isArray(value.rows)) return null;
  if (typeof value.truncated !== "boolean" || !isRecord(value.stats)) return null;
  const truncatedBy = value.truncatedBy;
  if (truncatedBy !== null && truncatedBy !== "rows" && truncatedBy !== "result_size") return null;
  const columns: (ColumnInfo & { masked?: true })[] = [];
  for (const column of value.columns) {
    if (!isRecord(column) || typeof column.name !== "string" || !isCommonType(column.type)) {
      return null;
    }
    columns.push({
      name: column.name,
      type: column.type,
      ...(column.masked === true ? { masked: true as const } : {}),
    });
  }
  const width = columns.length;
  const rows: Row[] = [];
  for (const row of value.rows) {
    if (!Array.isArray(row) || row.length !== width) return null;
    rows.push(row as Row);
  }
  const stats = value.stats;
  const count = (key: string): number | null => {
    const n = stats[key];
    return typeof n === "number" && Number.isFinite(n) ? n : null;
  };
  const optional = (key: string): number | null | undefined => {
    const n = stats[key];
    if (n === null) return null;
    return typeof n === "number" && Number.isFinite(n) ? n : undefined;
  };
  const [statRows, resultBytes, durationMs] = [
    count("rows"),
    count("resultBytes"),
    count("durationMs"),
  ];
  const [bytesRead, estimated] = [optional("bytesRead"), optional("estimatedBytesRead")];
  if (
    statRows === null ||
    resultBytes === null ||
    durationMs === null ||
    bytesRead === undefined ||
    estimated === undefined
  ) {
    return null;
  }
  const out: QueryStats = {
    rows: statRows,
    resultBytes,
    bytesRead,
    estimatedBytesRead: estimated,
    durationMs,
  };
  return { columns, rows, truncated: value.truncated, truncatedBy, stats: out };
}

/** When what was saved at `storedAt` expires with this policy and this zone. */
export function expiryOf(context: CacheContext): (storedAt: Date) => Date | null {
  return (storedAt) => cacheExpiresAt(context.policy, storedAt, context.timezone);
}
