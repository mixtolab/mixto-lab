/**
 * What the workspace home page needs to know to mark a step as done.
 *
 * Each piece of data is a single `exists` query, without bringing rows. Only what the person can
 * see is counted: whoever does not have the permission of the step receives `null` (it is not
 * known), just as the connection and dataset lists give them "no permission".
 */
import { type Actor, can } from "@mixto/core";
import { connection, type DatabaseExecutor, dataset, page } from "@mixto/db";
import { and, eq, isNull, sql } from "drizzle-orm";

export interface HomeProgress {
  /** The workspace has at least one connection, or `null` if the person cannot see them. */
  hasConnections: boolean | null;
  /** The workspace has at least one dataset, or `null` if the person cannot see them. */
  hasDatasets: boolean | null;
  /** The workspace has at least one page, or `null` if the person cannot edit pages. */
  hasPages: boolean | null;
}

export async function getHomeProgress(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<HomeProgress> {
  const canSeeConnections = can(actor, "connection.manage", {
    type: "connection",
    workspaceId,
  });
  const canSeeDatasets = can(actor, "query.edit", { type: "query", workspaceId });
  const canEditPages = can(actor, "page.edit", { type: "page", workspaceId });
  const [hasConnections, hasDatasets, hasPages] = await Promise.all([
    canSeeConnections ? anyConnection(db, workspaceId) : null,
    canSeeDatasets ? anyDataset(db, workspaceId) : null,
    canEditPages ? anyPage(db, workspaceId) : null,
  ]);
  return { hasConnections, hasDatasets, hasPages };
}

async function anyConnection(db: DatabaseExecutor, workspaceId: string): Promise<boolean> {
  // A connection being removed (ADR 0056) no longer exists for anyone.
  const [row] = await db
    .select({
      found: sql<boolean>`exists (select 1 from ${connection} where ${and(
        eq(connection.workspaceId, workspaceId),
        isNull(connection.deletingAt),
      )})`,
    })
    .from(sql`(select 1) as one`);
  return row?.found === true;
}

async function anyDataset(db: DatabaseExecutor, workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({
      found: sql<boolean>`exists (select 1 from ${dataset} where ${eq(dataset.workspaceId, workspaceId)})`,
    })
    .from(sql`(select 1) as one`);
  return row?.found === true;
}

async function anyPage(db: DatabaseExecutor, workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({
      found: sql<boolean>`exists (select 1 from ${page} where ${eq(page.workspaceId, workspaceId)} and ${isNull(page.deletedAt)})`,
    })
    .from(sql`(select 1) as one`);
  return row?.found === true;
}

export interface HomeCounts {
  /** How many connections there are, or `null` if the person cannot see them. */
  connections: number | null;
  /** How many datasets there are, or `null` if the person cannot see them. */
  datasets: number | null;
}

/** The figures at the top of the home page, with the same permission rules as the steps. */
export async function getHomeCounts(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<HomeCounts> {
  const canSeeConnections = can(actor, "connection.manage", { type: "connection", workspaceId });
  const canSeeDatasets = can(actor, "query.edit", { type: "query", workspaceId });
  const [connections, datasets] = await Promise.all([
    canSeeConnections
      ? db.$count(
          connection,
          and(eq(connection.workspaceId, workspaceId), isNull(connection.deletingAt)),
        )
      : null,
    canSeeDatasets ? db.$count(dataset, eq(dataset.workspaceId, workspaceId)) : null,
  ]);
  return { connections, datasets };
}
