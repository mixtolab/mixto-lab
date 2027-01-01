/**
 * The keys with which an agent acts for a person in a workspace (F2b, task 2, ADR 0259): create,
 * list, revoke and, on each call, read who calls.
 *
 * - The key is shown a single time, on creating it. The database keeps its fingerprint and its last
 *   four characters: whoever reads the database cannot use it.
 * - `readAgentCaller` reads the key and the member together, on each call and without memory: what
 *   is revoked, what is expired and the removed permission cut the next one. Nothing it returns is
 *   kept.
 * - Permissions are not copied into the key: they are those the person has at that moment. The
 *   scope only trims.
 * - All times are set and compared by the database.
 * - Each change leaves its audit row in the same transaction, without the key or its fingerprint.
 */
import { createHash, randomBytes } from "node:crypto";
import { hasControlCharacters } from "@mixto/connectors";
import {
  type Actor,
  AGENT_KEY_PREFIX,
  AppError,
  actorFromMember,
  assertCan,
  can,
  isUuid,
} from "@mixto/core";
import {
  AGENT_GRANT_NAME_MAX_LENGTH,
  agentGrant,
  type Database,
  type DatabaseExecutor,
  findActor,
  member,
  recordAudit,
  user,
  workspace,
} from "@mixto/db";
import { TOOL_SCOPES, type ToolCaller, type ToolScope } from "@mixto/tools";
import { and, asc, count, desc, eq, isNull, sql } from "drizzle-orm";
import { identifiedRecently, type SessionRef } from "./account";

export const AGENT_KEY_DEFAULT_DAYS = 90;
export const AGENT_KEY_MAX_DAYS = 365;
/** Current keys of a person in a workspace. */
export const AGENT_KEY_MAX_ACTIVE = 20;

/** After the fixed start (`AGENT_KEY_PREFIX`), which lets a key lost in a file be recognized. */
const KEY_BYTES = 32;
const KEY_PATTERN = new RegExp(`^${AGENT_KEY_PREFIX}[A-Za-z0-9_-]{43}$`);
const ENDING_LENGTH = 4;
/** How often the last use is noted again: without this, each call would write a row. */
const LAST_USED_EVERY_SECONDS = 60;

const hashKey = (key: string): string => createHash("sha256").update(key, "utf8").digest("hex");

/** Current, said by the database with the time at which it looks at the row. */
const isLive = sql<boolean>`(${agentGrant.revokedAt} is null and ${agentGrant.expiresAt} > clock_timestamp())`;

export type AgentGrantStatus = "active" | "expired" | "revoked";

export interface AgentGrantRow {
  id: string;
  userId: string;
  name: string;
  scope: ToolScope;
  /** The last characters of the key. */
  ending: string;
  status: AgentGrantStatus;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

const rowColumns = {
  id: agentGrant.id,
  userId: agentGrant.userId,
  name: agentGrant.name,
  scope: agentGrant.scope,
  ending: agentGrant.secretEnding,
  status: sql<AgentGrantStatus>`case
    when ${agentGrant.revokedAt} is not null then 'revoked'
    when ${agentGrant.expiresAt} <= clock_timestamp() then 'expired'
    else 'active' end`,
  createdAt: agentGrant.createdAt,
  expiresAt: agentGrant.expiresAt,
  lastUsedAt: agentGrant.lastUsedAt,
  revokedAt: agentGrant.revokedAt,
};

const invalid = (field: string, message: string): AppError =>
  new AppError("validation_failed", message, { details: { field } });

function cleanName(name: string): string {
  const clean = name.trim();
  if (clean === "" || clean.length > AGENT_GRANT_NAME_MAX_LENGTH || hasControlCharacters(clean)) {
    throw invalid("name", `The name must have 1 to ${AGENT_GRANT_NAME_MAX_LENGTH} characters`);
  }
  return clean;
}

export interface CreateAgentKeyInput {
  workspaceId: string;
  /** The asking session, as the request brought it (`getPresentedSession`). */
  session: Omit<SessionRef, "userId">;
  name: string;
  scope: ToolScope;
  /** Days until it expires. By default, `AGENT_KEY_DEFAULT_DAYS`. */
  expiresInDays?: number;
}

export interface CreatedAgentKey {
  /** The whole key. It is not saved or shown again. */
  key: string;
  grant: AgentGrantRow;
}

/**
 * Creates a key of one's own. Nobody creates one for another person.
 *
 * It asks that the session has identified itself again recently (ADR 0117): the key lives longer than
 * the session, and without this a copied cookie would become an access of months.
 *
 * It runs with the member row locked: two creations at once do not go past the cap, and one running at
 * the same time as removing the person or revoking everything lands before or after, never in the
 * middle.
 */
export async function createAgentKey(
  db: Database,
  actor: Actor,
  input: CreateAgentKeyInput,
): Promise<CreatedAgentKey> {
  const { workspaceId } = input;
  const name = cleanName(input.name);
  if (!TOOL_SCOPES.includes(input.scope)) throw invalid("scope", "Unknown scope");
  const days = input.expiresInDays ?? AGENT_KEY_DEFAULT_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > AGENT_KEY_MAX_DAYS) {
    throw invalid("expiresInDays", `A key lasts from 1 to ${AGENT_KEY_MAX_DAYS} days`);
  }
  // A badly formed identifier belongs to no workspace: it is answered as with someone else's.
  if (!isUuid(workspaceId)) assertCan(null, "agent.use", { type: "workspace", workspaceId });
  return db.transaction(async (tx) => {
    const own = and(eq(member.workspaceId, workspaceId), eq(member.userId, actor.userId));
    await tx.select({ id: member.id }).from(member).where(own).for("update");
    const current = await findActor(tx, { userId: actor.userId, workspaceId });
    assertCan(current, "agent.use", { type: "workspace", workspaceId });
    if (!(await identifiedRecently(tx, { ...input.session, userId: actor.userId }))) {
      throw new AppError("forbidden", "Confirm who you are before creating a key", {
        details: { reason: "identifyFirst" },
      });
    }
    const [active] = await tx
      .select({ n: count() })
      .from(agentGrant)
      .where(
        and(eq(agentGrant.workspaceId, workspaceId), eq(agentGrant.userId, actor.userId), isLive),
      );
    if ((active?.n ?? 0) >= AGENT_KEY_MAX_ACTIVE) {
      throw new AppError("conflict", "Too many active keys. Revoke one first", {
        details: { reason: "tooManyKeys", max: AGENT_KEY_MAX_ACTIVE },
      });
    }
    const key = AGENT_KEY_PREFIX + randomBytes(KEY_BYTES).toString("base64url");
    const [grant] = await tx
      .insert(agentGrant)
      .values({
        workspaceId,
        userId: actor.userId,
        name,
        scope: input.scope,
        secretHash: hashKey(key),
        secretEnding: key.slice(-ENDING_LENGTH),
        expiresAt: sql`now() + make_interval(hours => ${days * 24})`,
      })
      .returning(rowColumns);
    if (!grant) throw new AppError("internal", "Key not created");
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: "agent_grant.created",
      entityType: "agent_grant",
      entityId: grant.id,
      before: null,
      after: { userId: grant.userId, name, scope: grant.scope, expiresAt: grant.expiresAt },
    });
    return { key, grant };
  });
}

/** The keys of whoever asks in that workspace, from the newest to the oldest. */
export async function listOwnAgentGrants(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<AgentGrantRow[]> {
  if (!isUuid(workspaceId)) return [];
  return db
    .select(rowColumns)
    .from(agentGrant)
    .where(and(eq(agentGrant.workspaceId, workspaceId), eq(agentGrant.userId, actor.userId)))
    .orderBy(desc(agentGrant.createdAt), desc(agentGrant.id));
}

export interface WorkspaceAgentGrantRow extends AgentGrantRow {
  userName: string;
  userEmail: string;
}

/** The keys of all the people in the workspace. Asks for `agent.configure`. */
export async function listWorkspaceAgentGrants(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<WorkspaceAgentGrantRow[]> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  return db
    .select({ ...rowColumns, userName: user.name, userEmail: user.email })
    .from(agentGrant)
    .innerJoin(user, eq(user.id, agentGrant.userId))
    .where(eq(agentGrant.workspaceId, workspaceId))
    .orderBy(desc(agentGrant.createdAt), desc(agentGrant.id));
}

/** How many keys let an agent come in today. Asks for `agent.configure`, as the list does. */
export async function countLiveAgentGrants(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<number> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  const [row] = await db
    .select({ total: count() })
    .from(agentGrant)
    .where(and(eq(agentGrant.workspaceId, workspaceId), isLive));
  return row?.total ?? 0;
}

/**
 * Revokes a key. Its owner can, even if they can no longer use the agent, and whoever configures
 * the workspace agent. The others are answered the same as if it did not exist. It does not ask to
 * identify again: cutting an access has to be quick, and what is cut can be created again.
 *
 * Repeating it changes nothing: the time and the author stay those of the first time.
 */
export async function revokeAgentGrant(
  db: Database,
  actor: Actor,
  input: { workspaceId: string; grantId: string },
): Promise<AgentGrantRow> {
  const { workspaceId, grantId } = input;
  const missing = () => new AppError("not_found", "Key not found");
  if (!isUuid(workspaceId) || !isUuid(grantId)) throw missing();
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select(rowColumns)
      .from(agentGrant)
      .where(and(eq(agentGrant.id, grantId), eq(agentGrant.workspaceId, workspaceId)))
      .for("update");
    const current = await findActor(tx, { userId: actor.userId, workspaceId });
    const allowed =
      current !== null &&
      (before?.userId === current.userId ||
        can(current, "agent.configure", { type: "workspace", workspaceId }));
    if (!before || !allowed) throw missing();
    if (before.revokedAt) return before;
    const [after] = await tx
      .update(agentGrant)
      .set({ revokedAt: sql`clock_timestamp()`, revokedBy: actor.userId })
      .where(eq(agentGrant.id, grantId))
      .returning(rowColumns);
    if (!after) throw missing();
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: "agent_grant.revoked",
      entityType: "agent_grant",
      entityId: grantId,
      before: { userId: before.userId, name: before.name, scope: before.scope },
      after: null,
    });
    return after;
  });
}

/**
 * Revokes all the current keys of the workspace at once and says how many there were. Asks for
 * `agent.configure`. It takes the member rows first, the same as changing a role (`lockMembers`): a
 * key being created at the same time is written first, and then is also revoked, or waits until
 * this finishes.
 */
export async function revokeAllAgentGrants(
  db: Database,
  actor: Actor,
  workspaceId: string,
): Promise<number> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select 1 from ${member} where ${member.workspaceId} = ${workspaceId} for update`,
    );
    const current = await findActor(tx, { userId: actor.userId, workspaceId });
    assertCan(current, "agent.configure", { type: "workspace", workspaceId });
    // In the order of its identifier, so that two at once go in line and do not deadlock.
    const revoked = await tx
      .select({ id: agentGrant.id, userId: agentGrant.userId, name: agentGrant.name })
      .from(agentGrant)
      .where(and(eq(agentGrant.workspaceId, workspaceId), isLive))
      .orderBy(asc(agentGrant.id))
      .for("update");
    if (revoked.length > 0) {
      await tx
        .update(agentGrant)
        .set({ revokedAt: sql`clock_timestamp()`, revokedBy: actor.userId })
        .where(and(eq(agentGrant.workspaceId, workspaceId), isLive));
    }
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: "agent_grant.all_revoked",
      entityType: "workspace",
      entityId: workspaceId,
      // Which ones and whose: the cleanup deletes the rows after 30 days.
      before: { keys: revoked },
      after: { revoked: revoked.length },
    });
    return revoked.length;
  });
}

/**
 * Who calls with this key, read now. It is the `caller()` of `runTool` (ADR 0258): it goes on each
 * call, and its result is not kept for the next one.
 *
 * The key, the member and the workspace are read in a single statement. Everything that does not
 * hold (badly written, unknown, expired, revoked, person outside the workspace, deleted workspace)
 * throws the same error: whoever tries keys does not find out which one existed.
 *
 * It does not look at permissions: `runTool` does that, with the actor that comes out of here.
 */
export async function readAgentCaller(
  db: DatabaseExecutor,
  key: string | null | undefined,
): Promise<ToolCaller> {
  const rejected = () => new AppError("unauthenticated", "The key is not valid");
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) throw rejected();
  const [found] = await db
    .select({
      id: agentGrant.id,
      scope: agentGrant.scope,
      userId: member.userId,
      workspaceId: member.workspaceId,
      role: member.role,
      noteUse: sql<boolean>`coalesce(${agentGrant.lastUsedAt} < clock_timestamp() - make_interval(secs => ${LAST_USED_EVERY_SECONDS}), true)`,
    })
    .from(agentGrant)
    .innerJoin(
      member,
      and(eq(member.workspaceId, agentGrant.workspaceId), eq(member.userId, agentGrant.userId)),
    )
    .innerJoin(workspace, eq(workspace.id, agentGrant.workspaceId))
    .where(and(eq(agentGrant.secretHash, hashKey(key)), isLive, isNull(workspace.deletedAt)));
  if (!found) throw rejected();
  if (found.noteUse) {
    // If it is being revoked, it waits; on returning it is no longer current and is not noted: it
    // does not pass either.
    const noted = await db
      .update(agentGrant)
      .set({ lastUsedAt: sql`clock_timestamp()` })
      .where(and(eq(agentGrant.id, found.id), isLive))
      .returning({ id: agentGrant.id });
    if (noted.length === 0) throw rejected();
  }
  const { userId, workspaceId, role } = found;
  return {
    actor: actorFromMember({ userId, workspaceId, role }),
    scope: found.scope,
    grantId: found.id,
  };
}
