/**
 * Miembros de un espacio: listar, cambiar el rol, quitar y cerrar sus sesiones. Cada cambio pasa por
 * `decideMemberChange` (tarea 7) dentro de una transacción que bloquea las filas de miembros del
 * espacio, para que dos cambios a la vez no dejen el espacio sin propietario. La base lo vuelve
 * a comprobar (migración 0004). Con el candado puesto se vuelve a leer a quien pide.
 *
 * Cada cambio deja su fila de auditoría (tarea 10) en la misma transacción, y devuelve cómo estaba
 * y cómo quedó.
 */
import {
  type Actor,
  AppError,
  assertAllowed,
  assertCan,
  type Decision,
  decide,
  decideMemberChange,
  isUuid,
  type MemberRef,
  OWNER_ROLE,
} from "@mixto/core";
import {
  type Database,
  type DatabaseExecutor,
  findActor,
  member,
  recordAudit,
  user,
} from "@mixto/db";
import { and, asc, count, eq, sql } from "drizzle-orm";
import { closeSessions } from "./auth/users";

export interface MemberRow {
  userId: string;
  name: string;
  email: string;
  role: string;
  joinedAt: Date;
}

export interface MemberChangeResult {
  before: { userId: string; role: string };
  after: { userId: string; role: string } | null;
}

export async function listMembers(db: DatabaseExecutor, workspaceId: string): Promise<MemberRow[]> {
  return db
    .select({
      userId: member.userId,
      name: user.name,
      email: user.email,
      role: member.role,
      joinedAt: member.createdAt,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.workspaceId, workspaceId))
    .orderBy(asc(user.name), asc(user.email));
}

/**
 * Bloquea los miembros del espacio hasta el fin de la transacción y devuelve el objetivo, cuántos
 * propietarios hay y el actor leído de nuevo con el candado puesto. Se decide con ese actor y no
 * con el que traía la petición: si a quien pide le bajaron el rol o lo quitaron un instante
 * antes, este cambio ya no pasa.
 */
async function lockMembers(
  tx: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  userId: string,
) {
  await tx.execute(
    sql`select 1 from ${member} where ${member.workspaceId} = ${workspaceId} for update`,
  );
  const current = await findActor(tx, { userId: actor.userId, workspaceId: actor.workspaceId });
  // Primero el permiso: quien no puede administrar miembros no se entera de quién lo es.
  assertCan(current, "member.manage", { type: "workspace", workspaceId });
  // Un identificador mal formado no es de nadie: se responde igual que con uno que no existe.
  if (!isUuid(userId)) throw new AppError("not_found", "Member not found");
  const [target] = await tx
    .select({
      userId: member.userId,
      workspaceId: member.workspaceId,
      role: member.role,
      email: user.email,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, userId)));
  if (!target) throw new AppError("not_found", "Member not found");
  const [owners] = await tx
    .select({ n: count() })
    .from(member)
    .where(and(eq(member.workspaceId, workspaceId), eq(member.role, OWNER_ROLE)));
  return { current, target, ownerCount: owners?.n ?? 0 };
}

export async function setMemberRole(
  db: Database,
  actor: Actor,
  input: { workspaceId: string; userId: string; role: string },
): Promise<MemberChangeResult> {
  return db.transaction(async (tx) => {
    const { current, target, ownerCount } = await lockMembers(
      tx,
      actor,
      input.workspaceId,
      input.userId,
    );
    assertAllowed(
      decideMemberChange(current, input.workspaceId, {
        kind: "setRole",
        target,
        role: input.role,
        ownerCount,
      }),
      "member.setRole",
    );
    if (target.role !== input.role) {
      await tx
        .update(member)
        .set({ role: input.role })
        .where(and(eq(member.workspaceId, input.workspaceId), eq(member.userId, input.userId)));
      await recordAudit(tx, {
        workspaceId: input.workspaceId,
        actorId: actor.userId,
        action: "member.role_changed",
        entityType: "member",
        entityId: target.userId,
        // El correo dice a quién se le cambió, sin tener que cruzar el identificador.
        before: { email: target.email, role: target.role },
        after: { email: target.email, role: input.role },
      });
    }
    return {
      before: { userId: target.userId, role: target.role },
      after: { userId: target.userId, role: input.role },
    };
  });
}

/**
 * Quita a una persona del espacio. Sus sesiones abiertas se cierran con `revokeSessions`, que
 * corre dentro de la misma transacción: si algo falla, no queda ni quitada ni desconectada a
 * medias.
 */
export async function removeMember(
  db: Database,
  actor: Actor,
  input: { workspaceId: string; userId: string },
  revokeSessions: (tx: DatabaseExecutor, userId: string) => Promise<unknown>,
): Promise<MemberChangeResult> {
  return db.transaction(async (tx) => {
    const { current, target, ownerCount } = await lockMembers(
      tx,
      actor,
      input.workspaceId,
      input.userId,
    );
    assertAllowed(
      decideMemberChange(current, input.workspaceId, { kind: "remove", target, ownerCount }),
      "member.remove",
    );
    await tx
      .delete(member)
      .where(and(eq(member.workspaceId, input.workspaceId), eq(member.userId, input.userId)));
    await revokeSessions(tx, input.userId);
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actorId: actor.userId,
      action: "member.removed",
      entityType: "member",
      entityId: target.userId,
      before: { email: target.email, role: target.role },
      after: null,
    });
    return { before: { userId: target.userId, role: target.role }, after: null };
  });
}

/**
 * ¿Puede este actor cerrar las sesiones de este miembro sin quitarlo del espacio? Puede quien
 * podría quitarlo (ADR 0060): quitar a alguien ya le cierra todas sus sesiones, así que esto no le
 * da a nadie un poder que no tuviera. Rige la misma regla del contrato de permisos (ADR 0006):
 * hace falta administrar miembros, y nadie actúa sobre quien tiene más permisos que él.
 *
 * Sobre sí mismo no: las propias se cierran desde la cuenta, que deja viva la sesión de quien
 * pide. Por eso el caso del último propietario no llega a esta decisión: el único que podría
 * actuar sobre él es él mismo.
 *
 * La pantalla y la acción preguntan aquí, y solo aquí.
 */
export function decideCloseMemberSessions(
  actor: Actor | null | undefined,
  workspaceId: string,
  target: MemberRef,
  ownerCount: number,
): Decision {
  const base = decide(actor, "member.manage", { type: "workspace", workspaceId });
  if (!base.allowed) return base;
  if (target.userId === actor?.userId) return { allowed: false, reason: "self_target" };
  return decideMemberChange(actor, workspaceId, { kind: "remove", target, ownerCount });
}

export interface ClosedMemberSessions {
  userId: string;
  email: string;
  sessionsClosed: number;
}

/**
 * Cierra todas las sesiones de un miembro y lo deja en el espacio. Corre con los miembros del
 * espacio tomados con candado y el actor leído de nuevo, igual que cambiar un rol o quitar. Deja
 * su fila de auditoría en el espacio desde el que se pidió, con quién lo hizo y a quién.
 *
 * Las sesiones son de la cuenta, no del espacio: la persona queda fuera de todos sus espacios
 * hasta que vuelva a entrar, igual que cuando se la quita de uno.
 */
export async function closeMemberSessions(
  db: Database,
  actor: Actor,
  input: { workspaceId: string; userId: string; address?: string | null },
): Promise<ClosedMemberSessions> {
  return db.transaction(async (tx) => {
    const { current, target, ownerCount } = await lockMembers(
      tx,
      actor,
      input.workspaceId,
      input.userId,
    );
    assertAllowed(
      decideCloseMemberSessions(current, input.workspaceId, target, ownerCount),
      "member.closeSessions",
    );
    const closed = await closeSessions(tx, target.userId);
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actorId: actor.userId,
      action: "member.sessions_closed",
      entityType: "member",
      entityId: target.userId,
      // Sigue siendo miembro, con el mismo rol: antes y después lo dicen.
      before: { email: target.email, role: target.role },
      after: { email: target.email, role: target.role, sessionsClosed: closed },
      ip: input.address ?? null,
    });
    return { userId: target.userId, email: target.email, sessionsClosed: closed };
  });
}
