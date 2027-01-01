/**
 * Recovering the password. There are two ways and both end in the same link, which serves a single
 * time and expires after 30 minutes:
 *
 * - With email configured, the person asks for the link on the sign-in screen and it reaches them
 *   by email. The answer is the same whether the account exists or not, and takes the same: looking
 *   up the account, creating the link and sending the email happens after answering.
 * - Without email, an administrator generates the link from Members and delivers it on their own.
 * - When nobody can generate it from the screen (the only owner without email, or whoever lost
 *   their mailbox), whoever operates the installation generates it with the console command.
 *
 * Only the hash of the token is stored in the database. Each person has at most one link: asking
 * for another replaces the previous one. On using it, it changes the password, the link is deleted
 * and all the person's sessions are closed, in a single transaction. Each step leaves its audit row
 * in the person's workspaces; the rows never carry the token or its hash.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  type Actor,
  AppError,
  type DenyReason,
  decide,
  decideMemberChange,
  type Logger,
  type MemberRef,
} from "@mixto/core";
import {
  account,
  clearAttempts,
  countAttempt,
  type Database,
  type DatabaseExecutor,
  findActorsOfUser,
  member,
  type PasswordResetOrigin,
  passwordReset,
  recordAudit,
  releaseAttempt,
  type ThrottleState,
  user,
  workspace,
} from "@mixto/db";
import { and, asc, eq, exists, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { oneAtATime } from "./one-at-a-time";
import { hashPassword } from "./password-hash";
import { RESET_PASSWORD_PATH } from "./paths";
import {
  normalizeEmail,
  PASSWORD_RESET_TTL_MS,
  RESET_REQUEST_ADDRESS_THROTTLE,
  RESET_REQUEST_EMAIL_THROTTLE,
} from "./policy";
import { plainIssuer } from "./provider-kinds";
import { emailKey } from "./throttle";
import {
  assertPasswordAllowed,
  CREDENTIAL_PROVIDER,
  closeSessions,
  OIDC_PROVIDER_PREFIX,
} from "./users";

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** 32 random bytes: nobody guesses a link by trying. */
function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** The full address of the link. It comes from the configuration, never from the request. */
export function resetLink(appUrl: string, token: string): string {
  return new URL(`${RESET_PASSWORD_PATH}/${token}`, appUrl).toString();
}

/** Keys of the request count. They go apart from those of sign-in: they do not mix. */
export function resetRequestEmailKey(email: string): string {
  return `pr:${emailKey(email)}`;
}

export function resetRequestAddressKey(address: string): string {
  return `pr:a:${address}`;
}

export interface Membership {
  userId: string;
  workspaceId: string;
  role: string;
  locale: string;
}

/**
 * The current workspaces of a person, from the oldest to the newest. What happens to their account
 * leaves its audit row in each one.
 */
export async function membershipsOf(db: DatabaseExecutor, userId: string): Promise<Membership[]> {
  return db
    .select({
      userId: member.userId,
      workspaceId: member.workspaceId,
      role: member.role,
      locale: workspace.locale,
    })
    .from(member)
    .innerJoin(workspace, eq(workspace.id, member.workspaceId))
    .where(and(eq(member.userId, userId), isNull(workspace.deletedAt)))
    .orderBy(asc(member.createdAt), asc(member.id));
}

/**
 * Leaves the new link of the person in place of the one they had. Returns the token, which is not
 * stored.
 */
async function replaceReset(
  tx: DatabaseExecutor,
  values: {
    userId: string;
    origin: PasswordResetOrigin;
    createdBy: string | null;
    workspaceId: string | null;
    expiresAt: Date;
  },
): Promise<string> {
  const token = newToken();
  const row = { ...values, tokenHash: hashToken(token) };
  await tx
    .insert(passwordReset)
    .values(row)
    .onConflictDoUpdate({
      target: passwordReset.userId,
      set: { ...row, createdAt: sql`now()` },
    });
  return token;
}

// ── Way with email ──────────────────────────────────────────────────────────────────

export interface ResetMail {
  to: string;
  name: string;
  /** Language of the account or, if they did not choose, that of their first workspace. */
  locale: string | null;
  link: string;
  expiresAt: Date;
}

export interface ResetRequestDeps {
  db: Database;
  logger: Logger;
  /** Public address of the app, from the configuration. */
  appUrl: string;
  /** Sends the email with the link. Null: the installation has no email. */
  sendResetMail: ((mail: ResetMail) => Promise<void>) | null;
  now?: () => Date;
}

export type ResetRequestResult =
  /** The installation does not send email: this way does not exist. */
  | { status: "unavailable" }
  | { status: "blocked"; retryAfterSeconds: number }
  /**
   * Request received. `deliver` does the rest (look up the account, create the link, send the
   * email) and never throws. The caller runs it after answering, so that the response takes the
   * same whether the account exists or not.
   */
  | { status: "accepted"; deliver: () => Promise<void> };

const retryAfter = (state: ThrottleState & { blocked: true }, now: Date): number =>
  Math.max(1, Math.ceil((state.until.getTime() - now.getTime()) / 1000));

/**
 * Receives a recovery request. It counts the request against the cap of the email and that of the
 * origin address before looking at whether the account exists: the cap applies the same to an email
 * without an account, so it gives nothing away either.
 */
export async function requestPasswordReset(
  deps: ResetRequestDeps,
  input: { email: string; address: string | null },
): Promise<ResetRequestResult> {
  const { db, logger, sendResetMail } = deps;
  if (!sendResetMail) return { status: "unavailable" };
  const now = deps.now?.() ?? new Date();
  const email = normalizeEmail(input.email);

  if (input.address) {
    const key = resetRequestAddressKey(input.address);
    const state = await countAttempt(db, key, RESET_REQUEST_ADDRESS_THROTTLE, now);
    if (state.blocked) {
      logger.warn("auth.password_reset.blocked", { by: "address", until: state.until });
      return { status: "blocked", retryAfterSeconds: retryAfter(state, now) };
    }
  }
  const state = await countAttempt(
    db,
    resetRequestEmailKey(email),
    RESET_REQUEST_EMAIL_THROTTLE,
    now,
  );
  if (state.blocked) {
    // The address is not charged with a request that did not get to be made.
    if (input.address) {
      await releaseAttempt(
        db,
        resetRequestAddressKey(input.address),
        RESET_REQUEST_ADDRESS_THROTTLE,
      );
    }
    logger.warn("auth.password_reset.blocked", { by: "email", until: state.until });
    return { status: "blocked", retryAfterSeconds: retryAfter(state, now) };
  }

  const deliver = async () => {
    try {
      await deliverResetMail({ ...deps, sendResetMail }, { email, address: input.address, now });
    } catch (error) {
      // The email did not go out or the database failed. Whoever operates knows; whoever asked is
      // not told, because it would only happen to an email with an account.
      logger.error("auth.password_reset.delivery_failed", { error });
    }
  };
  return { status: "accepted", deliver };
}

async function deliverResetMail(
  deps: ResetRequestDeps & { sendResetMail: (mail: ResetMail) => Promise<void> },
  input: { email: string; address: string | null; now: Date },
): Promise<void> {
  const { db, logger } = deps;
  const expiresAt = new Date(input.now.getTime() + PASSWORD_RESET_TTL_MS);
  const created = await db.transaction(async (tx) => {
    const [found] = await tx
      .select({ id: user.id, email: user.email, name: user.name, locale: user.locale })
      .from(user)
      .where(eq(user.email, input.email));
    if (!found) return null;
    const memberships = await membershipsOf(tx, found.id);
    const token = await replaceReset(tx, {
      userId: found.id,
      origin: "email",
      createdBy: null,
      workspaceId: null,
      expiresAt,
    });
    // It is not known who asked for it: the row goes without an author. It says whose account it
    // is.
    for (const m of memberships) {
      await recordAudit(tx, {
        workspaceId: m.workspaceId,
        actorId: null,
        action: "password_reset.requested",
        entityType: "user",
        entityId: found.id,
        before: null,
        after: { email: found.email, origin: "email", expiresAt },
        ip: input.address,
      });
    }
    return { found, token, locale: found.locale ?? memberships[0]?.locale ?? null };
  });
  if (!created) {
    logger.debug("auth.password_reset.no_account");
    return;
  }
  await deps.sendResetMail({
    to: created.found.email,
    name: created.found.name,
    locale: created.locale,
    link: resetLink(deps.appUrl, created.token),
    expiresAt,
  });
  logger.info("auth.password_reset.mail_sent", { userId: created.found.id });
}

// ── Way without email: an administrator generates it ──────────────────────────────────────

/**
 * Reason of its own for this way: the person is also in a workspace the actor does not administer.
 */
export const OTHER_WORKSPACE_REASON = "member_of_other_workspace";
/**
 * The installation has email: the person asks for their link on their own and this way stays
 * closed.
 */
export const MAIL_CONFIGURED_REASON = "mail_configured";
/**
 * The person can sign in with the identity provider, without the password. They do not need the
 * link and, above all, they would not notice that someone else changed their password: they would
 * keep signing in as always while another person keeps a password of their account.
 */
export const PROVIDER_SIGN_IN_REASON = "signs_in_with_provider";

/** What the installation has configured and changes the rules of an administrator's link. */
export interface ResetSetup {
  /** The installation offers signing in with an identity provider. */
  providerConfigured: boolean;
  /**
   * The issuers of the ones it offers today. An identity of another one lets nobody in, so whoever
   * only has that one does need the link. Without saying them, any identity counts.
   */
  issuers?: readonly string[];
}

/** Without saying anything the strictest is assumed: that there is a provider. */
const STRICT_SETUP: ResetSetup = { providerConfigured: true };

type ResetAccessDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: DenyReason | typeof OTHER_WORKSPACE_REASON | typeof PROVIDER_SIGN_IN_REASON;
    };

/**
 * Can this person restore this other one's access? They have to be able to in the workspace they
 * ask from and, besides, in all the other workspaces of the other person. There is a single account
 * for the whole installation: whoever chooses its password enters all their workspaces. Without
 * this rule, administering one workspace would serve to get into another.
 *
 * It receives the facts already read: the actors of whoever asks and those of the other person, one
 * per workspace. Returns null if the other person is not a member of the workspace it is asked
 * from.
 */
function decideResetAccess(
  workspaceId: string,
  actorActors: readonly Actor[],
  targetActors: readonly MemberRef[],
): ResetAccessDecision | null {
  const actorIn = (id: string) => actorActors.find((a) => a.workspaceId === id);
  // The permission first: whoever does not administer members receives "no permission", not a hint
  // of who is a member.
  const base = decide(actorIn(workspaceId), "member.manage", { type: "workspace", workspaceId });
  if (!base.allowed) return base;
  const here = targetActors.find((t) => t.workspaceId === workspaceId);
  if (!here) return null;
  const first = decideMemberChange(actorIn(workspaceId), workspaceId, {
    kind: "resetAccess",
    target: here,
  });
  if (!first.allowed) return first;
  for (const target of targetActors) {
    if (target.workspaceId === workspaceId) continue;
    const decision = decideMemberChange(actorIn(target.workspaceId), target.workspaceId, {
      kind: "resetAccess",
      target,
    });
    if (!decision.allowed) return { allowed: false, reason: OTHER_WORKSPACE_REASON };
  }
  return { allowed: true };
}

/**
 * Of these people, which can sign in with the identity provider without knowing their password:
 * those that already have a linked identity and those that have a checked email (the provider links
 * those without asking for the password, ADR 0015). Without a configured provider, none.
 */
async function usersWithProviderSignIn(
  db: DatabaseExecutor,
  userIds: readonly string[],
  setup: ResetSetup,
): Promise<Set<string>> {
  if (!setup.providerConfigured || userIds.length === 0) return new Set();
  const serving = setup.issuers?.flatMap((issuer) => [
    `${OIDC_PROVIDER_PREFIX}${plainIssuer(issuer)}`,
    `${OIDC_PROVIDER_PREFIX}${plainIssuer(issuer)}/`,
  ]);
  const rows = await db
    .select({ id: user.id })
    .from(user)
    .where(
      and(
        inArray(user.id, [...userIds]),
        or(
          eq(user.emailVerified, true),
          exists(
            db
              .select({ id: account.id })
              .from(account)
              .where(
                and(
                  eq(account.userId, user.id),
                  serving
                    ? inArray(account.providerId, serving)
                    : ne(account.providerId, CREDENTIAL_PROVIDER),
                ),
              ),
          ),
        ),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** Reads the facts and decides. Null: the other person is not a member of that workspace. */
async function readResetAccess(
  db: DatabaseExecutor,
  input: { actorUserId: string; workspaceId: string; targetUserId: string },
  setup: ResetSetup,
): Promise<ResetAccessDecision | null> {
  const actorActors = await findActorsOfUser(db, input.actorUserId);
  const targetActors = await findActorsOfUser(db, input.targetUserId);
  const decision = decideResetAccess(input.workspaceId, actorActors, targetActors);
  if (!decision?.allowed) return decision;
  const withProvider = await usersWithProviderSignIn(db, [input.targetUserId], setup);
  if (withProvider.has(input.targetUserId)) {
    return { allowed: false, reason: PROVIDER_SIGN_IN_REASON };
  }
  return decision;
}

/**
 * Of these people of a workspace, for which this actor can generate a link. It is so that the
 * screen shows the button only where it serves; the action decides again on the server.
 */
export async function listResettableMembers(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  userIds: readonly string[],
  setup: ResetSetup,
): Promise<Set<string>> {
  const allowed = new Set<string>();
  if (userIds.length === 0) return allowed;
  const actorActors = await findActorsOfUser(db, actor.userId);
  const withProvider = await usersWithProviderSignIn(db, userIds, setup);
  const rows = await db
    .select({ userId: member.userId, workspaceId: member.workspaceId, role: member.role })
    .from(member)
    .innerJoin(workspace, eq(workspace.id, member.workspaceId))
    .where(and(inArray(member.userId, [...userIds]), isNull(workspace.deletedAt)));
  for (const userId of userIds) {
    if (withProvider.has(userId)) continue;
    const targetActors = rows.filter((row) => row.userId === userId);
    if (decideResetAccess(workspaceId, actorActors, targetActors)?.allowed) allowed.add(userId);
  }
  return allowed;
}

export interface CreatedResetLink {
  /** The token goes only in the link; it is not saved or shown again. */
  token: string;
  email: string;
  name: string;
  expiresAt: Date;
}

export interface OperatorResetLink extends CreatedResetLink {
  userId: string;
  /** In how many workspaces the audit row was left. */
  workspaces: number;
  /**
   * The person has a linked provider identity: they sign in without a password and would not notice
   * that someone set one on them. The command generates the link all the same, and warns whoever
   * operates.
   */
  signsInWithProvider: boolean;
}

/**
 * An administrator generates a member's link. It only exists in an installation without email. It
 * replaces that person's previous link, if they had one.
 */
export async function createResetLinkAsAdmin(
  db: Database,
  actor: Actor,
  input: { workspaceId: string; userId: string; address?: string | null },
  options: ResetSetup & { mailConfigured: boolean; now?: Date },
): Promise<CreatedResetLink> {
  const now = options.now ?? new Date();
  const forbidden = (reason: string) =>
    new AppError("forbidden", `Not allowed: passwordReset.create (${reason})`, {
      details: { action: "passwordReset.create", reason },
    });
  const notFound = () => new AppError("not_found", "Member not found");
  return db.transaction(async (tx) => {
    // It is decided with what the database says now, not with the actor the request brought. The
    // other person's identifier is checked after the permission: whoever does not administer
    // members is answered the same, whether it exists or not.
    const decision = await readResetAccess(
      tx,
      { actorUserId: actor.userId, workspaceId: input.workspaceId, targetUserId: input.userId },
      options,
    );
    if (decision && !decision.allowed) throw forbidden(decision.reason);
    if (options.mailConfigured) throw forbidden(MAIL_CONFIGURED_REASON);
    if (!decision) throw notFound();
    const [target] = await tx
      .select({ id: user.id, email: user.email, name: user.name })
      .from(user)
      .where(eq(user.id, input.userId));
    if (!target) throw notFound();

    const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);
    const token = await replaceReset(tx, {
      userId: target.id,
      origin: "admin",
      createdBy: actor.userId,
      workspaceId: input.workspaceId,
      expiresAt,
    });
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actorId: actor.userId,
      action: "password_reset.link_created",
      entityType: "user",
      entityId: target.id,
      before: null,
      after: { email: target.email, origin: "admin", expiresAt },
      ip: input.address ?? null,
    });
    return { token, email: target.email, name: target.name, expiresAt };
  });
}

// ── Way of whoever operates the installation: the console command ────────────────────────

/**
 * Whoever operates the installation generates a person's link by their email. It is the way out
 * when nobody can generate it from the screen: the only owner of an installation without email,
 * whoever is in workspaces without an administrator in common, or whoever lost their mailbox in an
 * installation with email. It serves with or without email configured.
 *
 * Whoever operates already has the database and the keys: this way gives them nothing they did not
 * have. That is why it does not go through the administrators' rules. It replaces the person's
 * previous link and leaves an audit row without an author in each of their workspaces. Returns null
 * if there is no account with that email.
 *
 * The expiry is counted with the database's clock, not with that of the machine where the command
 * runs: that machine can be any one (on serverless, the operator's) and a skewed clock would leave
 * a link that lives too long or is born expired. `now` is only for tests.
 */
export async function createResetLinkAsOperator(
  db: Database,
  input: { email: string },
  now?: Date,
): Promise<OperatorResetLink | null> {
  const email = normalizeEmail(input.email);
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: user.id, email: user.email, name: user.name })
      .from(user)
      .where(eq(user.email, email));
    if (!target) return null;
    const memberships = await membershipsOf(tx, target.id);
    const identities = await tx
      .select({ id: account.id })
      .from(account)
      .where(and(eq(account.userId, target.id), ne(account.providerId, CREDENTIAL_PROVIDER)))
      .limit(1);
    const start = now ?? (await databaseNow(tx));
    const expiresAt = new Date(start.getTime() + PASSWORD_RESET_TTL_MS);
    const token = await replaceReset(tx, {
      userId: target.id,
      origin: "operator",
      createdBy: null,
      workspaceId: null,
      expiresAt,
    });
    for (const m of memberships) {
      await recordAudit(tx, {
        workspaceId: m.workspaceId,
        actorId: null,
        action: "password_reset.operator_link_created",
        entityType: "user",
        entityId: target.id,
        before: null,
        after: { email: target.email, origin: "operator", expiresAt },
        ip: null,
      });
    }
    return {
      token,
      userId: target.id,
      email: target.email,
      name: target.name,
      expiresAt,
      workspaces: memberships.length,
      signsInWithProvider: identities.length > 0,
    };
  });
}

/** The database's time: the same for everyone who generates a link, wherever they run. */
async function databaseNow(db: DatabaseExecutor): Promise<Date> {
  // In milliseconds: a number is read the same with any date format of the connection.
  const result = await db.execute<{ ms: unknown }>(
    sql`select (extract(epoch from now()) * 1000)::float8 as ms`,
  );
  const ms = Number(result.rows[0]?.ms);
  if (!Number.isFinite(ms)) throw new Error("The database did not return its time");
  return new Date(Math.floor(ms));
}

// ── Using the link ─────────────────────────────────────────────────────────────────────

interface ResetRow {
  id: string;
  userId: string;
  origin: PasswordResetOrigin;
  createdBy: string | null;
  workspaceId: string | null;
  expiresAt: Date;
}

/**
 * Does the link still hold? One made by an administrator holds while that person can still restore
 * its owner's access: if they were removed or had their role lowered, or if the owner can already
 * sign in with the identity provider, the link that was made no longer serves. Those that arrived
 * by email or came from the command of whoever operates hold until they expire: there is nobody's
 * permission to check again.
 *
 * Each origin is named: a new one does not hold until someone decides its rule here.
 */
async function resetStillValid(
  db: DatabaseExecutor,
  row: ResetRow,
  now: Date,
  setup: ResetSetup,
): Promise<boolean> {
  if (row.expiresAt <= now) return false;
  switch (row.origin) {
    case "email":
    case "operator":
      return true;
    case "admin": {
      if (!row.createdBy || !row.workspaceId) return false;
      const decision = await readResetAccess(
        db,
        { actorUserId: row.createdBy, workspaceId: row.workspaceId, targetUserId: row.userId },
        setup,
      );
      // Null: the person is no longer a member of the workspace it was generated from.
      return decision?.allowed === true;
    }
    default:
      // A row left by a newer version, seen after going back to this one: it does not hold.
      row.origin satisfies never;
      return false;
  }
}

const resetColumns = {
  id: passwordReset.id,
  userId: passwordReset.userId,
  origin: passwordReset.origin,
  createdBy: passwordReset.createdBy,
  workspaceId: passwordReset.workspaceId,
  expiresAt: passwordReset.expiresAt,
};

/** A token that does not have the shape of those generated belongs to no link. */
function looksLikeToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{20,200}$/.test(token);
}

export interface PasswordResetView {
  /** Whose account it is, so that the person sees which password they are changing. */
  email: string;
}

/** The email and name of the account of a current link, or null. */
async function validResetOwner(
  db: DatabaseExecutor,
  token: string,
  now: Date,
  setup: ResetSetup,
): Promise<{ email: string; name: string } | null> {
  if (!looksLikeToken(token)) return null;
  const [row] = await db
    .select({ ...resetColumns, email: user.email, name: user.name })
    .from(passwordReset)
    .innerJoin(user, eq(user.id, passwordReset.userId))
    .where(eq(passwordReset.tokenHash, hashToken(token)));
  if (!row || !(await resetStillValid(db, row, now, setup))) return null;
  return { email: row.email, name: row.name };
}

/**
 * Looks up a current link by its token. Used, expired, replaced or nonexistent: nothing. `setup`
 * says whether the installation has an identity provider; without saying it, it is assumed it does.
 */
export async function findPasswordReset(
  db: DatabaseExecutor,
  token: string,
  now = new Date(),
  setup: ResetSetup = STRICT_SETUP,
): Promise<PasswordResetView | null> {
  const owner = await validResetOwner(db, token, now, setup);
  return owner ? { email: owner.email } : null;
}

export interface CompletedReset {
  userId: string;
  email: string;
  name: string;
  locale: string | null;
  origin: PasswordResetOrigin;
  sessionsClosed: number;
}

/**
 * Changes the password with a link. Everything happens in a transaction that locks the link row:
 * used from two tabs at once, it serves a single time. It changes the password, deletes the link,
 * closes all the person's sessions and forgets their failed sign-in attempts. A sign-in with the
 * earlier password running just at the same time is not left inside either.
 *
 * Throws `validation_failed` if the password does not comply (the link keeps serving) and
 * `not_found` if the link no longer holds. The length and the common list are looked at before the
 * link; that it is not built from the email or the account name, once the link has said whose it
 * is.
 */
export async function completePasswordReset(
  db: Database,
  input: { token: string; password: string; address?: string | null },
  now = new Date(),
  setup: ResetSetup = STRICT_SETUP,
): Promise<CompletedReset> {
  assertPasswordAllowed(input.password);
  // The same link sent many times runs one at a time: those waiting find it used and hash nothing.
  return oneAtATime(hashToken(input.token), () => applyPasswordReset(db, input, now, setup));
}

async function applyPasswordReset(
  db: Database,
  input: { token: string; password: string; address?: string | null },
  now: Date,
  setup: ResetSetup,
): Promise<CompletedReset> {
  const invalid = () => new AppError("not_found", "Password reset link not valid");
  // Transforming the password costs: it is done only if the link exists, and before opening the
  // transaction so as not to keep the row taken meanwhile.
  const owner = await validResetOwner(db, input.token, now, setup);
  if (!owner) throw invalid();
  assertPasswordAllowed(input.password, owner);
  // Whoever gets here brings a valid link: with the queue full they wait their turn (ADR 0133).
  const passwordHash = await hashPassword(input.password, { whenFull: "wait" });

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select(resetColumns)
      .from(passwordReset)
      .where(eq(passwordReset.tokenHash, hashToken(input.token)))
      .for("update");
    if (!row || !(await resetStillValid(tx, row, now, setup))) throw invalid();
    const [owner] = await tx
      .select({ id: user.id, email: user.email, name: user.name, locale: user.locale })
      .from(user)
      .where(eq(user.id, row.userId));
    if (!owner) throw invalid();

    // The order matters: first the account row is touched and then the sessions are deleted. A
    // sign-in with the earlier password that is halfway through being checked waits on that row and
    // cancels itself on seeing the password changed (see `signIn` in `./service`).
    const changed = await tx
      .update(account)
      .set({ password: passwordHash })
      .where(and(eq(account.userId, owner.id), eq(account.providerId, CREDENTIAL_PROVIDER)))
      .returning({ id: account.id });
    if (changed.length === 0) {
      // The account had no password (it only signed in with the identity provider): now it has.
      await tx.insert(account).values({
        userId: owner.id,
        providerId: CREDENTIAL_PROVIDER,
        accountId: owner.id,
        password: passwordHash,
      });
    }
    await tx.delete(passwordReset).where(eq(passwordReset.id, row.id));
    // Whoever opened a link that arrived by email proved that mailbox is theirs. It goes before
    // taking the sessions: the person's row is the turn of their sign-ins (`activateSession`, ADR
    // 0112), which take it first and then the sessions. With the order reversed, this change and a
    // sign-in of the same person would wait for each other.
    if (row.origin === "email") {
      await tx
        .update(user)
        .set({ emailVerified: true })
        .where(and(eq(user.id, owner.id), eq(user.emailVerified, false)));
    }
    const closed = await closeSessions(tx, owner.id);
    // If the account was held back by failed attempts, the new password gets in immediately.
    await clearAttempts(tx, emailKey(owner.email));

    const memberships = await membershipsOf(tx, owner.id);
    for (const m of memberships) {
      await recordAudit(tx, {
        workspaceId: m.workspaceId,
        // Whoever has the link acts as the owner of the account. `origin` and `linkCreatedBy` say
        // which way it reached them.
        actorId: owner.id,
        action: "password_reset.completed",
        entityType: "user",
        entityId: owner.id,
        before: null,
        after: {
          email: owner.email,
          origin: row.origin,
          linkCreatedBy: row.createdBy,
          sessionsClosed: closed,
        },
        ip: input.address ?? null,
      });
    }
    return {
      userId: owner.id,
      email: owner.email,
      name: owner.name,
      locale: owner.locale ?? memberships[0]?.locale ?? null,
      origin: row.origin,
      sessionsClosed: closed,
    };
  });
}
