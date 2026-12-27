/**
 * Lo que la portada del espacio necesita saber para marcar un paso como hecho.
 *
 * Cada dato es una sola consulta `exists`, sin traer filas. Se cuenta solo lo que la persona puede
 * ver: quien no tiene el permiso del paso recibe `null` (no se sabe), igual que las listas de
 * conexiones y de datasets le dan "sin permiso".
 */
import { type Actor, can } from "@mixto/core";
import { connection, type DatabaseExecutor, dataset, page } from "@mixto/db";
import { and, eq, isNull, sql } from "drizzle-orm";

export interface HomeProgress {
  /** El espacio tiene al menos una conexión, o `null` si la persona no puede verlas. */
  hasConnections: boolean | null;
  /** El espacio tiene al menos un dataset, o `null` si la persona no puede verlos. */
  hasDatasets: boolean | null;
  /** El espacio tiene al menos una página, o `null` si la persona no puede editar páginas. */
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
  // Una conexión que se está quitando (ADR 0056) ya no existe para nadie.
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
  /** Cuántas conexiones hay, o `null` si la persona no puede verlas. */
  connections: number | null;
  /** Cuántos datasets hay, o `null` si la persona no puede verlos. */
  datasets: number | null;
}

/** Las cifras de arriba de la portada, con las mismas reglas de permiso que los pasos. */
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
