/**
 * Invitations to a workspace. An administrator invites an email with a role; the person receives a
 * link that serves only once and expires after 7 days. Only the hash of the token is saved in the
 * database: whoever reads the database cannot use the links.
 *
 * An invitation holds as long as whoever made it can still invite with that role. If that person
 * was removed from the workspace or their role was lowered, their pending invitations stop serving:
 * that way removing someone does not leave them a saved link to get back in.
 *
 * Each change leaves its audit row (task 10) in the same transaction. The rows carry the email and
 * the role, never the token or its hash.
 */
import { createHash, randomBytes } from "node:crypto";
import { type Actor, AppError, assertAllowed, decideMemberChange, isUuid } from "@mixto/core";
import {
  type Database,
  type DatabaseExecutor,
  findActor,
  invitation,
  member,
  recordAudit,
  user,
  workspace,
} from "@mixto/db";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export interface PendingInvitation {
  id: string;
  email: string;
  role: string;
  expiresAt: Date;
  createdAt: Date;
}

/** Can whoever made the invitation still invite with that role in that workspace? */
async function inviterStillAllowed(
  db: DatabaseExecutor,
  inv: { workspaceId: string; role: string; invitedBy: string | null },
): Promise<boolean> {
  if (!inv.invitedBy) return false;
  const inviter = await findActor(db, { userId: inv.invitedBy, workspaceId: inv.workspaceId });
  return decideMemberChange(inviter, inv.workspaceId, { kind: "invite", role: inv.role }).allowed;
}

/**
 * Current invitations of a workspace: not accepted, not expired and made by someone who can still
 * invite with that role.
 */
export async function listPendingInvitations(
  db: DatabaseExecutor,
  workspaceId: string,
  now = new Date(),
): Promise<PendingInvitation[]> {
  const rows = await db
    .select({
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      expiresAt: invitation.expiresAt,
      createdAt: invitation.createdAt,
      invitedBy: invitation.invitedBy,
    })
    .from(invitation)
    .where(
      and(
        eq(invitation.workspaceId, workspaceId),
        isNull(invitation.acceptedAt),
        gt(invitation.expiresAt, now),
      ),
    )
    .orderBy(asc(invitation.createdAt));
  const pending: PendingInvitation[] = [];
  for (const { invitedBy, ...row } of rows) {
    if (await inviterStillAllowed(db, { workspaceId, role: row.role, invitedBy })) {
      pending.push(row);
    }
  }
  return pending;
}

export interface CreatedInvitation {
  /** The token goes only in the link; it is not saved or shown again. */
  token: string;
  invitation: PendingInvitation;
  /** Earlier invitations to the same email that this one replaces. */
  replaced: string[];
}

/**
 * Invites an email with a role. If the email is already a member, it is rejected. If it already had
 * a pending invitation, this one replaces it: the earlier link stops serving.
 */
export async function createInvitation(
  db: Database,
  actor: Actor,
  input: { workspaceId: string; email: string; role: string },
  now = new Date(),
): Promise<CreatedInvitation> {
  assertAllowed(
    decideMemberChange(actor, input.workspaceId, { kind: "invite", role: input.role }),
    "invitation.create",
  );
  return db.transaction(async (tx) => {
    const already = await tx
      .select({ id: member.id })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.workspaceId, input.workspaceId), eq(user.email, input.email)));
    if (already.length > 0) {
      throw new AppError("conflict", "Already a member", { details: { reason: "alreadyMember" } });
    }
    const replaced = await tx
      .delete(invitation)
      .where(
        and(
          eq(invitation.workspaceId, input.workspaceId),
          eq(invitation.email, input.email),
          isNull(invitation.acceptedAt),
        ),
      )
      .returning({ id: invitation.id });
    const token = newToken();
    const [row] = await tx
      .insert(invitation)
      .values({
        workspaceId: input.workspaceId,
        email: input.email,
        role: input.role,
        tokenHash: hashToken(token),
        expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
        invitedBy: actor.userId,
      })
      .returning({
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        expiresAt: invitation.expiresAt,
        createdAt: invitation.createdAt,
      });
    if (!row) throw new AppError("internal", "Invitation not created");
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actorId: actor.userId,
      action: "invitation.created",
      entityType: "invitation",
      entityId: row.id,
      before: null,
      after: {
        email: row.email,
        role: row.role,
        expiresAt: row.expiresAt,
        replacedInvitations: replaced.map((r) => r.id),
      },
    });
    return { token, invitation: row, replaced: replaced.map((r) => r.id) };
  });
}

/** Cancels a pending invitation. It asks for the same permission as inviting with that role. */
export async function revokeInvitation(
  db: Database,
  actor: Actor,
  input: { workspaceId: string; invitationId: string },
): Promise<{ before: PendingInvitation }> {
  // A badly formed identifier belongs to no invitation.
  if (!isUuid(input.invitationId)) throw new AppError("not_found", "Invitation not found");
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        expiresAt: invitation.expiresAt,
        createdAt: invitation.createdAt,
      })
      .from(invitation)
      .where(
        and(
          eq(invitation.id, input.invitationId),
          eq(invitation.workspaceId, input.workspaceId),
          isNull(invitation.acceptedAt),
        ),
      )
      .for("update");
    if (!row) throw new AppError("not_found", "Invitation not found");
    assertAllowed(
      decideMemberChange(actor, input.workspaceId, { kind: "invite", role: row.role }),
      "invitation.revoke",
    );
    await tx.delete(invitation).where(eq(invitation.id, row.id));
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actorId: actor.userId,
      action: "invitation.revoked",
      entityType: "invitation",
      entityId: row.id,
      before: { email: row.email, role: row.role, expiresAt: row.expiresAt },
      after: null,
    });
    return { before: row };
  });
}

export interface InvitationView {
  id: string;
  email: string;
  role: string;
  workspaceId: string;
  workspaceSlug: string;
  workspaceName: string;
  /** Who invited, as the others see them. */
  inviterName: string;
  /** An account with that email already exists: to accept, they have to sign in with it. */
  hasAccount: boolean;
}

/**
 * Looks for a current invitation by its token. Used, expired, nonexistent or made by someone who
 * can no longer invite with that role: nothing.
 */
export async function findInvitationByToken(
  db: DatabaseExecutor,
  token: string,
  now = new Date(),
): Promise<InvitationView | null> {
  if (!token || token.length > 200) return null;
  const inviter = alias(user, "inviter");
  const rows = await db
    .select({
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      workspaceId: workspace.id,
      workspaceSlug: workspace.slug,
      workspaceName: workspace.name,
      invitedBy: invitation.invitedBy,
      inviterName: inviter.name,
      userId: user.id,
    })
    .from(invitation)
    .innerJoin(workspace, eq(workspace.id, invitation.workspaceId))
    .innerJoin(inviter, eq(inviter.id, invitation.invitedBy))
    .leftJoin(user, eq(user.email, invitation.email))
    .where(
      and(
        eq(invitation.tokenHash, hashToken(token)),
        isNull(invitation.acceptedAt),
        gt(invitation.expiresAt, now),
        isNull(workspace.deletedAt),
      ),
    );
  const row = rows[0];
  if (!row || !(await inviterStillAllowed(db, row))) return null;
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    workspaceId: row.workspaceId,
    workspaceSlug: row.workspaceSlug,
    workspaceName: row.workspaceName,
    inviterName: row.inviterName,
    hasAccount: row.userId !== null,
  };
}

export interface AcceptResult {
  userId: string;
  workspaceSlug: string;
  member: { userId: string; role: string };
}

/**
 * Accepts an invitation inside a transaction that locks its row, so a link does not serve twice
 * even if used from two tabs at once. Right there it is checked again that whoever invited can
 * still do it.
 *
 * - Without an account with that email: `newAccount` creates the account (with its password).
 * - With an account: only that same person can accept it, already signed in (`signedInUserId`).
 */
export async function acceptInvitation(
  db: Database,
  input: {
    token: string;
    signedInUserId: string | null;
    newAccount: ((tx: DatabaseExecutor, email: string) => Promise<{ id: string }>) | null;
  },
  now = new Date(),
): Promise<AcceptResult> {
  return db.transaction(async (tx) => {
    const [inv] = await tx
      .select({
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        workspaceId: invitation.workspaceId,
        invitedBy: invitation.invitedBy,
      })
      .from(invitation)
      .innerJoin(workspace, eq(workspace.id, invitation.workspaceId))
      .where(
        and(
          eq(invitation.tokenHash, hashToken(input.token)),
          isNull(invitation.acceptedAt),
          gt(invitation.expiresAt, now),
          isNull(workspace.deletedAt),
        ),
      )
      .for("update", { of: invitation });
    if (!inv || !(await inviterStillAllowed(tx, inv))) {
      throw new AppError("not_found", "Invitation not valid");
    }

    const [existing] = await tx.select({ id: user.id }).from(user).where(eq(user.email, inv.email));
    let userId: string;
    if (existing) {
      if (input.signedInUserId !== existing.id) {
        throw new AppError("forbidden", "Sign in as the invited person", {
          details: { reason: "signInRequired" },
        });
      }
      userId = existing.id;
    } else {
      if (!input.newAccount) {
        throw new AppError("validation_failed", "Account details required");
      }
      userId = (await input.newAccount(tx, inv.email)).id;
    }

    const joined = await tx
      .insert(member)
      .values({ workspaceId: inv.workspaceId, userId, role: inv.role })
      .onConflictDoNothing()
      .returning({ userId: member.userId });
    await tx.update(invitation).set({ acceptedAt: sql`now()` }).where(eq(invitation.id, inv.id));
    // Whoever accepts is the author: the new account already exists inside this transaction.
    await recordAudit(tx, {
      workspaceId: inv.workspaceId,
      actorId: userId,
      action: "invitation.accepted",
      entityType: "invitation",
      entityId: inv.id,
      before: null,
      // If they were already a member, the role does not change: the row says so to avoid lying
      // about the role.
      after: { email: inv.email, role: inv.role, userId, alreadyMember: joined.length === 0 },
    });
    const [ws] = await tx
      .select({ slug: workspace.slug })
      .from(workspace)
      .where(eq(workspace.id, inv.workspaceId));
    return { userId, workspaceSlug: ws?.slug ?? "", member: { userId, role: inv.role } };
  });
}
