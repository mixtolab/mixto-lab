/**
 * What the server knows on building a query: who asks and in which workspace, and how the
 * connection being read is today. The query engine and the saved copies use it.
 */
import { type Actor, AppError } from "@mixto/core";
import { connection, type DatabaseExecutor, group, groupMember, user, workspace } from "@mixto/db";
import type { QueryContext } from "@mixto/query";
import { and, asc, eq } from "drizzle-orm";
import { sealedSecretsStamp } from "./connection-vault";
import { connectionStamp } from "./query-cache";

/** What the server knows of whoever asks: the request does not send it. */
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

/** Today's state of a connection, for the fingerprint. `null` if it is no longer there. */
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
