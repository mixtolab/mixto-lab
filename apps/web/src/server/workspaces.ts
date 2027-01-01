/** Workspace queries the shell uses. */
import { type Actor, AppError, assertCan } from "@mixto/core";
import { type Database, member, recordAudit, workspace } from "@mixto/db";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { WorkspaceSettings } from "@/lib/workspace-settings";

export interface WorkspaceRow {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  locale: string;
  formatLocale: string | null;
  currency: string;
  weekStart: number;
}

const columns = {
  id: workspace.id,
  slug: workspace.slug,
  name: workspace.name,
  timezone: workspace.timezone,
  locale: workspace.locale,
  formatLocale: workspace.formatLocale,
  currency: workspace.currency,
  weekStart: workspace.weekStart,
};

/** Current workspace with that slug, or nothing if it does not exist or is deleted. */
export async function findWorkspaceBySlug(
  db: Database,
  slug: string,
): Promise<WorkspaceRow | null> {
  const rows = await db
    .select(columns)
    .from(workspace)
    .where(and(eq(workspace.slug, slug), isNull(workspace.deletedAt)))
    .limit(1);
  return rows[0] ?? null;
}

/** Since when the workspace notes how it is used (ADR 0401). */
export async function usageSinceOf(db: Database, workspaceId: string): Promise<Date> {
  const [row] = await db
    .select({ since: workspace.usageSince })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (!row) throw new AppError("not_found", "Workspace not found");
  return row.since;
}

/** Current workspaces the person is a member of, by name. */
export async function workspacesOfUser(
  db: Database,
  userId: string,
): Promise<{ slug: string; name: string }[]> {
  return db
    .select({ slug: workspace.slug, name: workspace.name })
    .from(member)
    .innerJoin(workspace, eq(workspace.id, member.workspaceId))
    .where(and(eq(member.userId, userId), isNull(workspace.deletedAt)))
    .orderBy(asc(workspace.name), asc(workspace.slug));
}

/** Role of the person in the workspace, or nothing if they are not a member. */
export async function roleIn(
  db: Database,
  workspaceId: string,
  userId: string,
): Promise<string | null> {
  const rows = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, userId)))
    .limit(1);
  return rows[0]?.role ?? null;
}

/**
 * Changes the settings of a workspace. It asks for `workspace.configure` over that workspace.
 * Returns how it was and how it ended up, and leaves its audit row (task 10) in the same
 * transaction. If nothing changed, it leaves no row.
 */
export async function updateWorkspaceSettings(
  db: Database,
  actor: Actor,
  workspaceId: string,
  settings: WorkspaceSettings,
): Promise<{ before: WorkspaceRow; after: WorkspaceRow }> {
  assertCan(actor, "workspace.configure", { type: "workspace", workspaceId });
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select(columns)
      .from(workspace)
      .where(and(eq(workspace.id, workspaceId), isNull(workspace.deletedAt)))
      .for("update");
    if (!before) throw new AppError("not_found", "Workspace not found");
    const [after] = await tx
      .update(workspace)
      .set({
        name: settings.name,
        slug: settings.slug,
        timezone: settings.timezone,
        locale: settings.locale,
        formatLocale: settings.formatLocale,
        currency: settings.currency,
        weekStart: settings.weekStart,
      })
      .where(eq(workspace.id, workspaceId))
      .returning(columns);
    if (!after) throw new AppError("not_found", "Workspace not found");
    const changed = (Object.keys(columns) as (keyof WorkspaceRow)[]).filter(
      (key) => key !== "id" && before[key] !== after[key],
    );
    if (changed.length > 0) {
      // Only the fields that changed: that way what was touched is read at a glance.
      const pick = (row: WorkspaceRow) => Object.fromEntries(changed.map((key) => [key, row[key]]));
      await recordAudit(tx, {
        workspaceId,
        actorId: actor.userId,
        action: "workspace.updated",
        entityType: "workspace",
        entityId: workspaceId,
        before: pick(before),
        after: pick(after),
      });
    }
    return { before, after };
  });
}
