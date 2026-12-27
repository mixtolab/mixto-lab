/**
 * Puente entre la base y el contrato de permisos de @mixto/core: lee los hechos (la fila de
 * miembro) y arma el actor con el que se pregunta `can`.
 */
import { type Actor, actorFromMember, isUuid, OWNER_ROLE } from "@mixto/core";
import { and, asc, count, eq, isNull } from "drizzle-orm";
import type { DatabaseExecutor } from "./client";
import { member, workspace } from "./schema";

/**
 * El actor de una persona en un espacio, o `null` si no es miembro. Un espacio borrado no da
 * acceso a nadie. Se lee en cada petición: quitar a un miembro corta su acceso en la siguiente.
 */
export async function findActor(
  db: DatabaseExecutor,
  ref: { userId: string; workspaceId: string },
): Promise<Actor | null> {
  if (!isUuid(ref.userId) || !isUuid(ref.workspaceId)) return null;
  const rows = await db
    .select({ userId: member.userId, workspaceId: member.workspaceId, role: member.role })
    .from(member)
    .innerJoin(workspace, eq(workspace.id, member.workspaceId))
    .where(
      and(
        eq(member.userId, ref.userId),
        eq(member.workspaceId, ref.workspaceId),
        isNull(workspace.deletedAt),
      ),
    );
  const row = rows[0];
  return row ? actorFromMember(row) : null;
}

/**
 * Los actores de una persona en todos sus espacios vigentes, del más antiguo al más nuevo.
 * Sirve para lo que toca a la cuenta entera y no a un solo espacio (reponer su acceso).
 */
export async function findActorsOfUser(db: DatabaseExecutor, userId: string): Promise<Actor[]> {
  if (!isUuid(userId)) return [];
  const rows = await db
    .select({ userId: member.userId, workspaceId: member.workspaceId, role: member.role })
    .from(member)
    .innerJoin(workspace, eq(workspace.id, member.workspaceId))
    .where(and(eq(member.userId, userId), isNull(workspace.deletedAt)))
    .orderBy(asc(member.createdAt), asc(member.id));
  return rows.map((row) => actorFromMember(row));
}

/** Cuántos propietarios tiene un espacio. Es el dato que pide `decideMemberChange`. */
export async function countOwners(db: DatabaseExecutor, workspaceId: string): Promise<number> {
  if (!isUuid(workspaceId)) return 0;
  const rows = await db
    .select({ owners: count() })
    .from(member)
    .where(and(eq(member.workspaceId, workspaceId), eq(member.role, OWNER_ROLE)));
  return rows[0]?.owners ?? 0;
}
