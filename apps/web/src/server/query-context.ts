/**
 * Lo que el servidor sabe al armar una consulta: quién pide y en qué espacio, y cómo está hoy la
 * conexión que se lee. Lo usan el motor de consultas y las copias guardadas.
 */
import { type Actor, AppError } from "@mixto/core";
import { connection, type DatabaseExecutor, group, groupMember, user, workspace } from "@mixto/db";
import type { QueryContext } from "@mixto/query";
import { and, asc, eq } from "drizzle-orm";
import { sealedSecretsStamp } from "./connection-vault";
import { connectionStamp } from "./query-cache";

/** Lo que el servidor sabe de quien pide: no lo manda la petición. */
export async function queryContextOf(
  deps: { db: DatabaseExecutor; now?: () => Date },
  actor: Actor,
  workspaceId: string,
): Promise<QueryContext> {
  const [person] = await deps.db
    .select({ email: user.email })
    .from(user)
    .where(eq(user.id, actor.userId));
  const [space] = await deps.db
    .select({ timezone: workspace.timezone, weekStart: workspace.weekStart })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (!person || !space) throw new AppError("not_found", "Workspace not found");
  const groups = await deps.db
    .select({ name: group.name })
    .from(groupMember)
    .innerJoin(group, eq(group.id, groupMember.groupId))
    .where(and(eq(groupMember.workspaceId, workspaceId), eq(groupMember.userId, actor.userId)))
    .orderBy(asc(group.name));
  return {
    user: { email: person.email, groups: groups.map((row) => row.name) },
    workspace: { timezone: space.timezone, weekStart: space.weekStart },
    now: deps.now?.() ?? new Date(),
  };
}

/** El estado de hoy de una conexión, para la huella. `null` si ya no está. */
export async function currentConnectionStamp(
  db: DatabaseExecutor,
  target: { workspaceId: string; connectionId: string },
): Promise<string | null> {
  const [row] = await db
    .select({
      connectorId: connection.connectorId,
      settingsVersion: connection.settingsVersion,
      config: connection.config,
    })
    .from(connection)
    .where(
      and(eq(connection.id, target.connectionId), eq(connection.workspaceId, target.workspaceId)),
    );
  if (!row) return null;
  return connectionStamp({ ...row, secrets: await sealedSecretsStamp(db, target) });
}
