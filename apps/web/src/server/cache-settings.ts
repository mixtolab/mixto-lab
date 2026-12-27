/**
 * Elegir la política de caché (tarea 10 de F1, ADR 0041): la de un dataset y la que traen por
 * defecto las conexiones. Leer cuál rige (la del dataset, si no la de su conexión, si no la de la
 * instalación) y cambiar la propia. Cada cambio queda en la auditoría como un cambio del dataset
 * o de la conexión, con su antes y su después.
 *
 * Cambiar la política no invalida nada: lo guardado se mide siempre con la política de hoy, así
 * que acortarla vence de inmediato lo que ya no valdría, y poner "sin caché" deja de servirlo.
 * Invalidar a mano (por dataset, por conexión o todo) es `invalidateQueryCache`; sus rutas y su
 * auditoría llegan con la tarea 19.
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

/** Lo más que se entrega lo vencido: siete días (lo mismo que dice la base). */
export const STALE_MAX_SECONDS = 604_800;

export interface CacheSettingsDeps {
  db: Database;
  /** La política por defecto de la instalación. */
  installation: CachePolicy;
  /**
   * Para decir si "servir lo vencido" vale con la fuente del dataset (ADR 0111): una fuente que
   * lanza trabajos y corre en serverless no guarda lo que refresca la cola, así que ahí la opción
   * no se enciende. Sin esto no se restringe: el motor lo vuelve a comprobar al servir.
   */
  staleRefresh?: { registry: ConnectorRegistry; asyncSourcesStore: boolean };
}

export interface CacheSettings {
  /** La propia: `null` si hereda. */
  own: CachePolicy | null;
  /** Lo que rige hoy, y de dónde sale. */
  effective: { policy: CachePolicy; source: CachePolicySource };
  /** Solo en un dataset: la política por defecto de su conexión, si tiene una. */
  connection?: CachePolicy | null;
  /** La de la instalación, para mostrar qué hereda quien no tiene propia. */
  installation: CachePolicy;
  /**
   * Solo en un dataset: el precalentado (ADR 0043). `blocked` son los parámetros obligatorios sin
   * valor por defecto de la versión publicada: mientras haya alguno no se precalienta (ADR 0116),
   * esté o no encendido, y `active` queda en falso.
   */
  prewarm?: { enabled: boolean; byUserId: string | null; active: boolean; blocked: string[] };
  /**
   * Solo en un dataset: "servir y refrescar" (ADR 0111). `seconds` es hasta cuándo después de
   * vencido se entrega lo guardado (`null`: nunca). `available` dice si la fuente del dataset lo
   * permite; `applies`, si la política que rige hoy vence por tiempo (con "manual" o "sin caché"
   * la opción no hace nada). `unconfirmedReads`: la conexión tiene umbral de aviso (ADR 0090), y
   * los refrescos corren sin pedir la confirmación; la pantalla lo avisa al encender la opción.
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

/** Si la fuente de este conector deja entregar lo vencido en esta instalación. */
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
 * Si el precalentado está encendido, si quien lo encendió todavía puede hacerlo correr y qué le
 * falta a la versión publicada para que corra (la regla del ADR 0116, la misma que usa la tarea).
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
 * Enciende o apaga el precalentado de un dataset (ADR 0043). Encendido, la cola recalcula la
 * versión publicada con los permisos de quien lo enciende; apagado, deja de hacerlo. Cada cambio
 * deja un `dataset.prewarm_changed` con su antes y su después. Pedirlo es `query.edit`.
 *
 * Encenderlo con un parámetro obligatorio sin valor por defecto en la versión publicada se rechaza
 * (`prewarm_needs_values`, con los nombres): la regla es del servidor y no depende de la pantalla
 * (ADR 0116). Apagarlo siempre se puede.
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
    // Encenderlo estando encendido por otra persona pasa a quien lo pide: corre con sus permisos.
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
 * Enciende o apaga "servir y refrescar" (ADR 0111): con un número de segundos, el dataset entrega lo
 * guardado ya vencido, marcado como tal, hasta ese tiempo después de su vencimiento, mientras la
 * cola lo recalcula. `null` lo apaga: lo vencido nunca se entrega. Pedirlo es `query.edit`. Va a
 * la auditoría como un cambio del dataset, con su antes y su después. Encenderlo con una fuente
 * que lanza trabajos y un proceso en serverless se rechaza: ahí el refresco no guardaría nada.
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

/** Cambia la política propia de un dataset. `null` la quita: vuelve a heredar. */
export async function setDatasetCachePolicy(
  deps: CacheSettingsDeps,
  actor: Actor,
  target: { workspaceId: string; datasetId: string },
  input: CachePolicy | null,
): Promise<CacheSettings> {
  // Lo que llega de afuera se revisa aquí, no solo en la base: el motivo dice el campo.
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

/** Cambia la política por defecto de una conexión. `null` la quita. */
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
