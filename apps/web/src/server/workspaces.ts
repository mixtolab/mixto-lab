/** Consultas de espacios de trabajo que usa el armazón. */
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

/** Espacio vigente con ese slug, o nada si no existe o está borrado. */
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

/** Espacios vigentes de los que la persona es miembro, por nombre. */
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

/** Rol de la persona en el espacio, o nada si no es miembro. */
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
 * Cambia los ajustes de un espacio. Pide `workspace.configure` sobre ese espacio. Devuelve
 * cómo estaba y cómo quedó, y deja su fila de auditoría (tarea 10) en la misma transacción. Si
 * nada cambió, no deja fila.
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
      // Solo los campos que cambiaron: así se lee de un vistazo qué se tocó.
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
