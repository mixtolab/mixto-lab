/**
 * Choosing the cache policy (F1 task 10, ADR 0041): that of a dataset and the one connections bring
 * by default. Reading which one rules (that of the dataset, if not that of its connection, if not
 * that of the installation) and changing one's own. Each change stays in the audit as a change of
 * the dataset or of the connection, with its before and after.
 *
 * Changing the policy invalidates nothing: what is saved is always measured with today's policy, so
 * shortening it expires at once what would no longer hold, and setting "no cache" stops serving it.
 * Invalidating by hand (by dataset, by connection or all) is `invalidateQueryCache`; its routes and
 * its audit arrive with task 19.
 */

import type { ConnectorRegistry } from "@mixto/connectors";
import {
  type Actor,
  AppError,
  assertCan,
  type CachePolicy,
  type CachePolicySource,
  cachePolicyFromColumns,
  cachePolicyToColumns,
  can,
  isUuid,
  parseCachePolicy,
  resolveCachePolicy,
} from "@mixto/core";
import {
  connection,
  type Database,
  type DatabaseExecutor,
  dataset,
  findActor,
  recordAudit,
} from "@mixto/db";
import { and, eq, isNull } from "drizzle-orm";
import { assertManager } from "./connections";
import { checkPrewarm } from "./prewarm-rule";

/** The longest the expired is delivered: seven days (the same as the database says). */
export const STALE_MAX_SECONDS = 604_800;

export interface CacheSettingsDeps {
  db: Database;
  /** The default policy of the installation. */
  installation: CachePolicy;
  /**
   * To say whether "serve the expired" holds with the dataset's source (ADR 0111): a source that
   * launches jobs and runs on serverless does not save what the queue refreshes, so there the
   * option is not turned on. Without this it is not restricted: the engine checks it again on
   * serving.
   */
  staleRefresh?: { registry: ConnectorRegistry; asyncSourcesStore: boolean };
}

export interface CacheSettings {
  /** Its own: `null` if it inherits. */
  own: CachePolicy | null;
  /** What rules today, and where it comes from. */
  effective: { policy: CachePolicy; source: CachePolicySource };
  /** Only in a dataset: the default policy of its connection, if it has one. */
  connection?: CachePolicy | null;
  /** That of the installation, to show what whoever has none of their own inherits. */
  installation: CachePolicy;
  /**
   * Only in a dataset: the prewarming (ADR 0043). `blocked` are the required parameters without a
   * default value of the published version: while there is any it is not prewarmed (ADR 0116),
   * whether turned on or not, and `active` stays false.
   */
  prewarm?: { enabled: boolean; byUserId: string | null; active: boolean; blocked: string[] };
  /**
   * Only in a dataset: "serve and refresh" (ADR 0111). `seconds` is until when after expiring what
   * is saved is delivered (`null`: never). `available` says whether the dataset's source allows it;
   * `applies`, whether the policy that rules today expires by time (with "manual" or "no cache" the
   * option does nothing). `unconfirmedReads`: the connection has a warning threshold (ADR 0090),
   * and refreshes run without asking for confirmation; the screen warns of it on turning on the
   * option.
   */
  stale?: {
    seconds: number | null;
    available: boolean;
    applies: boolean;
    unconfirmedReads: boolean;
  };
}

const policyOf = (row: {
  cachePolicy: string | null;
  cacheSeconds: number | null;
  cacheDailyAt: string | null;
}) => cachePolicyFromColumns(row);

async function assertEditor(db: DatabaseExecutor, actor: Actor, workspaceId: string, id: string) {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "query.edit", { type: "query", workspaceId, id });
}

async function datasetRow(db: DatabaseExecutor, workspaceId: string, datasetId: string) {
  if (!isUuid(datasetId)) throw new AppError("not_found", "Dataset not found");
  const [row] = await db
    .select({
      id: dataset.id,
      workspaceId: dataset.workspaceId,
      cachePolicy: dataset.cachePolicy,
      cacheSeconds: dataset.cacheSeconds,
      cacheDailyAt: dataset.cacheDailyAt,
      prewarmUserId: dataset.prewarmUserId,
      staleSeconds: dataset.cacheStaleSeconds,
      connectorId: connection.connectorId,
      confirmReadMb: connection.queryConfirmReadMb,
      connectionPolicy: connection.cachePolicy,
      connectionSeconds: connection.cacheSeconds,
      connectionDailyAt: connection.cacheDailyAt,
    })
    .from(dataset)
    .innerJoin(connection, eq(connection.id, dataset.connectionId))
    .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, workspaceId)));
  if (!row) throw new AppError("not_found", "Dataset not found");
  return row;
}

/** Whether this connector's source lets the expired be delivered in this installation. */
function staleAvailable(deps: Pick<CacheSettingsDeps, "staleRefresh">, connectorId: string) {
  const refresh = deps.staleRefresh;
  if (refresh === undefined) return true;
  const manifest = refresh.registry.get(connectorId)?.manifest;
  return !(manifest?.capabilities.includes("async_jobs") === true && !refresh.asyncSourcesStore);
}

export async function getDatasetCacheSettings(
  deps: Pick<CacheSettingsDeps, "db" | "installation" | "staleRefresh">,
  actor: Actor,
  target: { workspaceId: string; datasetId: string },
): Promise<CacheSettings> {
  await assertEditor(deps.db, actor, target.workspaceId, target.datasetId);
  const row = await datasetRow(deps.db, target.workspaceId, target.datasetId);
  const own = policyOf(row);
  const inherited = policyOf({
    cachePolicy: row.connectionPolicy,
    cacheSeconds: row.connectionSeconds,
    cacheDailyAt: row.connectionDailyAt,
  });
  const effective = resolveCachePolicy({
    dataset: own,
    connection: inherited,
    installation: deps.installation,
  });
  return {
    own,
    connection: inherited,
    installation: deps.installation,
    effective,
    prewarm: await prewarmOf(deps.db, target.workspaceId, row.id, row.prewarmUserId),
    stale: {
      seconds: row.staleSeconds,
      available: staleAvailable(deps, row.connectorId),
      applies: effective.policy.kind === "duration" || effective.policy.kind === "daily_at",
      unconfirmedReads: row.confirmReadMb !== null,
    },
  };
}

/**
 * Whether prewarming is turned on, whether whoever turned it on can still make it run and what the
 * published version lacks for it to run (the rule of ADR 0116, the same one the task uses).
 */
async function prewarmOf(
  db: DatabaseExecutor,
  workspaceId: string,
  datasetId: string,
  byUserId: string | null,
): Promise<NonNullable<CacheSettings["prewarm"]>> {
  const { missing } = await checkPrewarm(db, { workspaceId, datasetId });
  if (byUserId === null) return { enabled: false, byUserId: null, active: false, blocked: missing };
  const who = await findActor(db, { userId: byUserId, workspaceId });
  return {
    enabled: true,
    byUserId,
    active:
      who !== null &&
      can(who, "query.edit", { type: "query", workspaceId }) &&
      missing.length === 0,
    blocked: missing,
  };
}

/**
 * Turns a dataset's prewarming on or off (ADR 0043). On, the queue recalculates the published
 * version with the permissions of whoever turns it on; off, it stops doing so. Each change leaves a
 * `dataset.prewarm_changed` with its before and after. Asking for it is `query.edit`.
 *
 * Turning it on with a required parameter without a default value in the published version is
 * rejected (`prewarm_needs_values`, with the names): the rule is the server's and does not depend
 * on the screen (ADR 0116). Turning it off can always be done.
 */
export async function setDatasetPrewarm(
  deps: CacheSettingsDeps,
  actor: Actor,
  target: { workspaceId: string; datasetId: string },
  enabled: boolean,
): Promise<CacheSettings> {
  await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actor, target.workspaceId, target.datasetId);
    if (!isUuid(target.datasetId)) throw new AppError("not_found", "Dataset not found");
    const [row] = await tx
      .select()
      .from(dataset)
      .where(and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId)))
      .for("update");
    if (!row) throw new AppError("not_found", "Dataset not found");
    const wasEnabled = row.prewarmUserId !== null;
    // Turning it on while it is turned on by another person passes to whoever asks: it runs with
    // their permissions.
    const sameUser = row.prewarmUserId === actor.userId;
    if (enabled === wasEnabled && (!enabled || sameUser)) return;
    if (enabled) {
      const { missing } = await checkPrewarm(tx, target);
      if (missing.length > 0) {
        throw new AppError(
          "validation_failed",
          "This dataset cannot be prewarmed: a required parameter has no default value",
          { details: { reason: "prewarm_needs_values", parameters: missing } },
        );
      }
    }
    await tx
      .update(dataset)
      .set({ prewarmUserId: enabled ? actor.userId : null, prewarmNextAt: null })
      .where(eq(dataset.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "dataset.prewarm_changed",
      entityType: "dataset",
      entityId: row.id,
      before: { prewarm: wasEnabled, byUserId: row.prewarmUserId },
      after: { prewarm: enabled, byUserId: enabled ? actor.userId : null },
    });
  });
  return getDatasetCacheSettings(deps, actor, target);
}

/**
 * Turns "serve and refresh" on or off (ADR 0111): with a number of seconds, the dataset delivers
 * what is saved already expired, marked as such, until that time after its expiry, while the queue
 * recalculates it. `null` turns it off: the expired is never delivered. Asking for it is
 * `query.edit`. It goes to the audit as a change of the dataset, with its before and after. Turning
 * it on with a source that launches jobs and a process on serverless is rejected: there the refresh
 * would save nothing.
 */
export async function setDatasetStale(
  deps: CacheSettingsDeps,
  actor: Actor,
  target: { workspaceId: string; datasetId: string },
  seconds: number | null,
): Promise<CacheSettings> {
  if (
    seconds !== null &&
    (!Number.isInteger(seconds) || seconds < 1 || seconds > STALE_MAX_SECONDS)
  ) {
    throw new AppError("validation_failed", "The stale window must be from 1 second to 7 days", {
      details: { reason: "invalid_cache_policy", field: "seconds" },
    });
  }
  await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actor, target.workspaceId, target.datasetId);
    if (!isUuid(target.datasetId)) throw new AppError("not_found", "Dataset not found");
    const [row] = await tx
      .select({
        id: dataset.id,
        workspaceId: dataset.workspaceId,
        before: dataset.cacheStaleSeconds,
        connectorId: connection.connectorId,
      })
      .from(dataset)
      .innerJoin(connection, eq(connection.id, dataset.connectionId))
      .where(and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId)))
      .for("update", { of: dataset });
    if (!row) throw new AppError("not_found", "Dataset not found");
    if (seconds !== null && !staleAvailable(deps, row.connectorId)) {
      throw new AppError(
        "validation_failed",
        "This connection cannot serve expired results: its refreshes would not be stored",
        { details: { reason: "stale_not_available" } },
      );
    }
    if (row.before === seconds) return;
    await tx.update(dataset).set({ cacheStaleSeconds: seconds }).where(eq(dataset.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "dataset.updated",
      entityType: "dataset",
      entityId: row.id,
      before: { cacheStaleSeconds: row.before },
      after: { cacheStaleSeconds: seconds },
    });
  });
  return getDatasetCacheSettings(deps, actor, target);
}

/** Changes the own policy of a dataset. `null` removes it: it inherits again. */
export async function setDatasetCachePolicy(
  deps: CacheSettingsDeps,
  actor: Actor,
  target: { workspaceId: string; datasetId: string },
  input: CachePolicy | null,
): Promise<CacheSettings> {
  // What arrives from outside is checked here, not only in the database: the reason says the field.
  const policy = input === null ? null : parseCachePolicy(input);
  await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actor, target.workspaceId, target.datasetId);
    if (!isUuid(target.datasetId)) throw new AppError("not_found", "Dataset not found");
    const [row] = await tx
      .select()
      .from(dataset)
      .where(and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId)))
      .for("update");
    if (!row) throw new AppError("not_found", "Dataset not found");
    const before = policyOf(row);
    await tx.update(dataset).set(cachePolicyToColumns(policy)).where(eq(dataset.id, row.id));
    if (JSON.stringify(before) === JSON.stringify(policy)) return;
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "dataset.updated",
      entityType: "dataset",
      entityId: row.id,
      before: { cachePolicy: before },
      after: { cachePolicy: policy },
    });
  });
  return getDatasetCacheSettings(deps, actor, target);
}

export async function getConnectionCacheSettings(
  deps: Pick<CacheSettingsDeps, "db" | "installation">,
  actor: Actor,
  target: { workspaceId: string; connectionId: string },
): Promise<CacheSettings> {
  await assertManager(deps.db, actor, target.workspaceId, target.connectionId);
  if (!isUuid(target.connectionId)) throw new AppError("not_found", "Connection not found");
  const [row] = await deps.db
    .select()
    .from(connection)
    .where(
      and(
        eq(connection.id, target.connectionId),
        eq(connection.workspaceId, target.workspaceId),
        isNull(connection.deletingAt),
      ),
    );
  if (!row) throw new AppError("not_found", "Connection not found");
  const own = policyOf(row);
  return {
    own,
    installation: deps.installation,
    effective: resolveCachePolicy({
      dataset: null,
      connection: own,
      installation: deps.installation,
    }),
  };
}

/** Changes the default policy of a connection. `null` removes it. */
export async function setConnectionCachePolicy(
  deps: CacheSettingsDeps,
  actor: Actor,
  target: { workspaceId: string; connectionId: string },
  input: CachePolicy | null,
): Promise<CacheSettings> {
  const policy = input === null ? null : parseCachePolicy(input);
  await deps.db.transaction(async (tx) => {
    await assertManager(tx, actor, target.workspaceId, target.connectionId);
    if (!isUuid(target.connectionId)) throw new AppError("not_found", "Connection not found");
    const [row] = await tx
      .select()
      .from(connection)
      .where(
        and(
          eq(connection.id, target.connectionId),
          eq(connection.workspaceId, target.workspaceId),
          isNull(connection.deletingAt),
        ),
      )
      .for("update");
    if (!row) throw new AppError("not_found", "Connection not found");
    const before = policyOf(row);
    await tx.update(connection).set(cachePolicyToColumns(policy)).where(eq(connection.id, row.id));
    if (JSON.stringify(before) === JSON.stringify(policy)) return;
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "connection.updated",
      entityType: "connection",
      entityId: row.id,
      before: { cachePolicy: before },
      after: { cachePolicy: policy },
    });
  });
  return getConnectionCacheSettings(deps, actor, target);
}
