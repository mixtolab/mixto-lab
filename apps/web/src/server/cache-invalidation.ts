/**
 * Invalidating the result cache by hand (F1 task 19, ADR 0043): of a dataset, of a connection or of
 * the whole workspace. The function that changes the generation is `invalidateQueryCache` (ADR
 * 0041); here is what it lacked: who can ask for it, that the target belongs to the workspace and
 * that it stays in the audit.
 *
 * Permissions, with those that already exist: a dataset asks for `query.edit`; a connection,
 * `connection.manage` (the same as for choosing its cache policy); the whole workspace,
 * `workspace.configure`.
 *
 * The audit row and the change of generation go together: if the cache fails, the transaction is
 * undone and no row is left saying what did not happen.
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

/** What is invalidated and what is answered: the scope and when it was done. */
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
