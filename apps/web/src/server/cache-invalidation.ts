/**
 * Invalidar la caché de resultados a mano (tarea 19 de F1, ADR 0043): de un dataset, de una
 * conexión o de todo el espacio. La función que cambia la generación es `invalidateQueryCache`
 * (ADR 0041); aquí está lo que le faltaba: quién puede pedirlo, que el objetivo sea del espacio y
 * que quede en la auditoría.
 *
 * Permisos, con los que ya existen: un dataset pide `query.edit`; una conexión, `connection.manage`
 * (los mismos que para elegir su política de caché); todo el espacio, `workspace.configure`.
 *
 * La fila de auditoría y el cambio de la generación van juntos: si la caché falla, la transacción
 * se deshace y no queda una fila que diga lo que no pasó.
 */
import {
  type Actor,
  AppError,
  assertCan,
  isUuid,
  type Resource,
  type WorkspaceResource,
} from "@mixto/core";
import { connection, type Database, dataset, findActor, recordAudit } from "@mixto/db";
import { and, eq, isNull } from "drizzle-orm";
import { type InvalidationScope, invalidateQueryCache, type QueryCacheDeps } from "./query-cache";

export interface CacheInvalidationDeps {
  db: Database;
  queryCache: Pick<QueryCacheDeps, "cache" | "maxAgeMs">;
}

/** Lo que se invalida y lo que se contesta: el alcance y cuándo se hizo. */
export interface CacheInvalidation {
  scope: InvalidationScope;
  invalidatedAt: Date;
}

const ENTITY = {
  all: "workspace",
  connection: "connection",
  dataset: "dataset",
} as const satisfies Record<InvalidationScope["kind"], string>;

function entityId(workspaceId: string, scope: InvalidationScope): string {
  switch (scope.kind) {
    case "all":
      return workspaceId;
    case "connection":
      return scope.connectionId;
    case "dataset":
      return scope.datasetId;
  }
}

export async function invalidateCache(
  deps: CacheInvalidationDeps,
  actor: Actor,
  target: { workspaceId: string; scope: InvalidationScope },
): Promise<CacheInvalidation> {
  const { workspaceId, scope } = target;
  await deps.db.transaction(async (tx) => {
    const current = await findActor(tx, { userId: actor.userId, workspaceId: actor.workspaceId });
    switch (scope.kind) {
      case "all": {
        const resource: WorkspaceResource = { type: "workspace", workspaceId };
        assertCan(current, "workspace.configure", resource);
        break;
      }
      case "connection": {
        const resource: Resource = { type: "connection", workspaceId, id: scope.connectionId };
        assertCan(current, "connection.manage", resource);
        if (!isUuid(scope.connectionId)) throw new AppError("not_found", "Connection not found");
        const [row] = await tx
          .select({ id: connection.id })
          .from(connection)
          .where(
            and(
              eq(connection.id, scope.connectionId),
              eq(connection.workspaceId, workspaceId),
              isNull(connection.deletingAt),
            ),
          );
        if (!row) throw new AppError("not_found", "Connection not found");
        break;
      }
      case "dataset": {
        const resource: Resource = { type: "query", workspaceId, id: scope.datasetId };
        assertCan(current, "query.edit", resource);
        if (!isUuid(scope.datasetId)) throw new AppError("not_found", "Dataset not found");
        const [row] = await tx
          .select({ id: dataset.id })
          .from(dataset)
          .where(and(eq(dataset.id, scope.datasetId), eq(dataset.workspaceId, workspaceId)));
        if (!row) throw new AppError("not_found", "Dataset not found");
        break;
      }
    }
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: "cache.invalidated",
      entityType: ENTITY[scope.kind],
      entityId: entityId(workspaceId, scope),
      after: { scope: scope.kind },
    });
    await invalidateQueryCache(deps.queryCache, workspaceId, scope);
  });
  return { scope, invalidatedAt: new Date() };
}
