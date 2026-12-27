/**
 * Primer arranque (tarea 6). Mientras la base no tenga usuarios, `/setup` crea a la persona
 * propietaria y su espacio de trabajo. Después responde 404: el registro queda cerrado y solo se
 * entra por invitación.
 */
import { AppError, OWNER_ROLE } from "@mixto/core";
import {
  type DatabaseExecutor,
  ensureDefaultTheme,
  firstOwnerTurn,
  member,
  recordAudit,
  user,
  workspace,
} from "@mixto/db";
import { sql } from "drizzle-orm";
import type { WorkspaceSettings } from "@/lib/workspace-settings";

export async function hasAnyUser(db: DatabaseExecutor): Promise<boolean> {
  const rows = await db.select({ id: user.id }).from(user).limit(1);
  return rows.length > 0;
}

export interface FirstOwnerInput {
  workspace: WorkspaceSettings;
  /** Crea la cuenta con su contraseña dentro de la transacción (tarea 5). */
  createOwner: (tx: DatabaseExecutor) => Promise<{ id: string }>;
}

export interface FirstOwnerResult {
  userId: string;
  workspaceId: string;
  workspaceSlug: string;
}

function setupClosed(): AppError {
  return new AppError("not_found", "Setup is closed", { details: { reason: "setupClosed" } });
}

/**
 * Crea propietario, espacio, membresía y tema por defecto en una sola transacción. Si ya hay un
 * usuario, lanza `not_found` (motivo `setupClosed`) sin tocar nada.
 *
 * El turno entre dos primeros arranques a la vez es un candado sobre una tabla sin datos que solo
 * la app puede nombrar (`mixto_turns.first_owner_turn`), tomado en la misma transacción que crea al
 * primero (ADR 0067). Con el arranque cerrado no se toma ningún candado: se mira antes, con una
 * lectura suelta.
 */
export async function createFirstOwner(
  db: DatabaseExecutor,
  input: FirstOwnerInput,
): Promise<FirstOwnerResult> {
  if (await hasAnyUser(db)) throw setupClosed();
  return db.transaction(async (tx) => {
    // Solo otro primer arranque toma esta tabla. Quien llega segundo espera aquí, y cuando el
    // primero confirma, su segunda lectura ve al usuario y responde "cerrado".
    await tx.execute(sql`lock table ${firstOwnerTurn} in exclusive mode`);
    if (await hasAnyUser(tx)) throw setupClosed();
    const owner = await input.createOwner(tx);
    const [ws] = await tx
      .insert(workspace)
      .values({
        slug: input.workspace.slug,
        name: input.workspace.name,
        timezone: input.workspace.timezone,
        locale: input.workspace.locale,
        formatLocale: input.workspace.formatLocale,
        currency: input.workspace.currency,
        weekStart: input.workspace.weekStart,
      })
      .returning({ id: workspace.id, slug: workspace.slug });
    if (!ws) throw new AppError("internal", "Workspace not created");
    await tx.insert(member).values({ workspaceId: ws.id, userId: owner.id, role: OWNER_ROLE });
    await ensureDefaultTheme(tx, ws.id);
    await recordAudit(tx, {
      workspaceId: ws.id,
      actorId: owner.id,
      action: "workspace.created",
      entityType: "workspace",
      entityId: ws.id,
      before: null,
      // Campo por campo: lo que llegue de más en el formulario no entra al registro.
      after: {
        name: input.workspace.name,
        slug: input.workspace.slug,
        timezone: input.workspace.timezone,
        locale: input.workspace.locale,
        formatLocale: input.workspace.formatLocale,
        currency: input.workspace.currency,
        weekStart: input.workspace.weekStart,
        ownerId: owner.id,
      },
    });
    return { userId: owner.id, workspaceId: ws.id, workspaceSlug: ws.slug };
  });
}
