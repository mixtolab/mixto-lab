/**
 * Bridge between the database and the permissions contract of @mixto/core: it reads the facts (the
 * member row) and builds the actor that `can` is asked with.
 */
import { type Actor, actorFromMember, isUuid, OWNER_ROLE } from "@mixto/core";
import { and, asc, count, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { DatabaseExecutor } from "./client";
import { member, workspace } from "./schema";

/**
 * The actor of a person in a workspace, or `null` if they are not a member. A deleted workspace
 * gives no one access. It is read on every request: removing a member cuts their access on the next
 * one.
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
 * The actors of a person in all their current workspaces, from oldest to newest. It serves what
 * concerns the whole account and not a single workspace (restoring their access).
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

/** How many owners a workspace has. It is the fact that `decideMemberChange` asks for. */
export async function countOwners(db: DatabaseExecutor, workspaceId: string): Promise<number> {
  if (!isUuid(workspaceId)) return 0;
  const rows = await db
    .select({ owners: count() })
    .from(member)
    .where(and(eq(member.workspaceId, workspaceId), eq(member.role, OWNER_ROLE)));
  return rows[0]?.owners ?? 0;
}

/** How often the last entry of a member is written down, at most. */
export const MEMBER_SEEN_EVERY_MS = 60 * 60_000;

/**
 * Notes that a member is in the workspace (ADR 0401). To the hour: it says whether someone still
 * comes in, not what they do, and a row is not written for each screen they open.
 */
export async function noteMemberSeen(
  db: DatabaseExecutor,
  ref: { userId: string; workspaceId: string },
): Promise<void> {
  await db
    .update(member)
    // Coming in does not change the membership.
    .set({ lastSeenAt: sql`now()`, updatedAt: sql`${member.updatedAt}` })
    .where(
      and(
        eq(member.userId, ref.userId),
        eq(member.workspaceId, ref.workspaceId),
        or(
          isNull(member.lastSeenAt),
          lt(member.lastSeenAt, sql`now() - ${MEMBER_SEEN_EVERY_MS} * interval '1 millisecond'`),
        ),
      ),
    );
}
