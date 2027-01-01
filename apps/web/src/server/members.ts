/**
 * Members of a workspace: list, change the role, remove and close their sessions. Each change passes
 * through `decideMemberChange` (task 7) inside a transaction that locks the workspace member rows,
 * so that two changes at once do not leave the workspace without an owner. The database checks it
 * again (migration 0004). With the lock on, whoever asks is read again.
 *
 * Each change leaves its audit row (task 10) in the same transaction, and returns how it was and how
 * it was left.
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
  /** To the hour, and null if they have not come in since the workspace notes it (ADR 0401). */
  lastSeenAt: Date | null;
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
      lastSeenAt: member.lastSeenAt,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.workspaceId, workspaceId))
    .orderBy(asc(user.name), asc(user.email));
}

export async function countMembers(db: DatabaseExecutor, workspaceId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(member)
    .where(eq(member.workspaceId, workspaceId));
  return row?.total ?? 0;
}

/**
 * Locks the workspace members until the end of the transaction and returns the target, how many
 * owners there are and the actor read again with the lock on. It is decided with that actor and not
 * with the one the request brought: if whoever asks had their role lowered or was removed an
 * instant before, this change no longer passes.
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
  // First the permission: whoever cannot administer members does not find out who is one.
  assertCan(current, "member.manage", { type: "workspace", workspaceId });
  // A badly formed identifier is nobody's: it is answered the same as one that does not exist.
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
        // The email says who was changed, without having to cross the identifier.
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
 * Removes a person from the workspace. Their open sessions are closed with `revokeSessions`, which
 * runs inside the same transaction: if something fails, they are left neither removed nor
 * disconnected halfway.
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
 * Can this actor close this member's sessions without removing them from the workspace? Whoever
 * could remove them can (ADR 0060): removing someone already closes all their sessions, so this
 * gives nobody a power they did not have. The same rule of the permission contract applies (ADR
 * 0006): administering members is needed, and nobody acts on someone who has more permissions than
 * them.
 *
 * Not on oneself: one's own are closed from the account, which leaves alive the session of whoever
 * asks. That is why the case of the last owner does not reach this decision: the only one who could
 * act on them is themselves.
 *
 * The screen and the action ask here, and only here.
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
 * Closes all the sessions of a member and leaves them in the workspace. It runs with the workspace
 * members locked and the actor read again, the same as changing a role or removing. It leaves its
 * audit row in the workspace it was asked from, with who did it and to whom.
 *
 * Sessions belong to the account, not to the workspace: the person is left outside all their
 * workspaces until they sign in again, the same as when they are removed from one.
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
      // Still a member, with the same role: before and after say so.
      before: { email: target.email, role: target.role },
      after: { email: target.email, role: target.role, sessionsClosed: closed },
      ip: input.address ?? null,
    });
    return { userId: target.userId, email: target.email, sessionsClosed: closed };
  });
}
