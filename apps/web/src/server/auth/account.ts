/**
 * The account of whoever has a session (ADR 0060): changing their name, changing their password by
 * typing the current one, seeing their open sessions and closing the others or a single one. The caller passes the
 * person and their session as read from the cookie (`getSession`), never what the form says.
 *
 * - Seeing and closing sessions asks that the asking session has identified itself again recently
 *   (SA-15, ADR 0117): it typed its password here (`reidentifyWithPassword`) or identified itself
 *   again at the provider (`markIdentified`, from `./oidc`). Signing in does not count. The database
 *   measures both ends with its own time (`session.identified_at`).
 * - Identifying again gives the session a new token, in the same statement as the mark: whoever had
 *   copied its cookie before neither sees nor closes anything.
 * - Seeing, closing and the mark itself check that the session still has the token the request
 *   brought (`SessionRef`), not only its number: a request that read its session with the earlier
 *   cookie and is still running when the owner identifies neither sees, nor closes, nor gets a new
 *   token again. Of two identifications at once from the same cookie, only one marks.
 * - Checking the current password from a session (to identify again or to change it) counts in a key
 *   of that session (`sessionProofKey`), not in that of the email or of the address: the failures
 *   anyone provokes on the sign-in screen do not close this way out for the owner. Ten failures
 *   between the two things block them in that session.
 * - Changing the password takes first the pending password link, then the account row and at the end
 *   closes the other sessions, in one transaction and in the same order as using a link (ADR 0020):
 *   a sign-in with the earlier password that runs at the same time is not left inside, and a link
 *   used at the same time waits its turn instead of deadlocking with the change.
 * - Changing the password gives a new token to the session that changes it, in the same transaction
 *   (ADR 0112, SA-12): whoever had copied that cookie is left out along with the other sessions.
 * - None of this returns the token of a session nor the stored password. Each session is named by
 *   its identifier, which is no use for signing in: the cookie carries the token, signed, and the
 *   session is looked up by the token. The token the request brought comes in only to compare it
 *   with the session's, as a value of a query. The new token (from the password change or from
 *   identifying again) leaves here only towards whoever sets the cookie (`issueSessionCookie`).
 *   Neither goes in a result nor in the log.
 */
import type { AuditAction, Logger } from "@mixto/core";
import {
  account,
  clearAttempts,
  countAttempt,
  type Database,
  type DatabaseExecutor,
  passwordReset,
  recordAudit,
  session,
  user,
} from "@mixto/db";
import { and, desc, eq, gt, inArray, isNull, not, sql } from "drizzle-orm";
import { hashPassword, type TurnOptions, verifyPassword } from "./password-hash";
import { membershipsOf } from "./password-reset";
import { PASSWORD_MAX_LENGTH, REAUTH_WINDOW_MS, SESSION_PROOF_THROTTLE } from "./policy";
import { plainIssuer, waysOf } from "./provider-kinds";
import {
  newSessionToken,
  type SessionLimits,
  sessionLimitsFrom,
  tooOld,
} from "./session-lifecycle";
import { sessionProofKey } from "./throttle";
import {
  assertNameAllowed,
  assertPasswordAllowed,
  CREDENTIAL_PROVIDER,
  closeSessions,
  lockSessionsOf,
  OIDC_PROVIDER_PREFIX,
} from "./users";

/**
 * Everything in this file is asked for by an open session, which already proved who it is: with the
 * password queue full it waits its turn instead of being rejected (ADR 0133). Whoever has no account
 * does not get here.
 */
const WAIT_TURN: TurnOptions = { whenFull: "wait" };

// ── Identifying again ─────────────────────────────────────────────────────────────

export interface AccountDeps {
  db: Database;
  logger: Logger;
  /** Clock of the attempt limit. Tests fix it. What is recent the database says. */
  now?: () => Date;
}

/**
 * The session of whoever asks, as the request brought it: the person, the session number and the
 * token of its cookie (`getPresentedSession`). The number says which it is; the token, that the
 * request read it with the cookie the session has today and not with one from before a new token.
 */
export interface SessionRef {
  userId: string;
  sessionId: string;
  /**
   * The token the cookie of this request brought. It is only compared; it is neither noted nor
   * returned.
   */
  sessionToken: string;
}

/**
 * The mark is recent, said by the database with its time (SA-15, ADR 0117). The time of the mark is
 * also set by the database (`markIdentified`): both ends come from the same clock and the app's
 * does not decide. A session that never identified itself (null) is not.
 *
 * The time is that of the moment the database looks at the row (`clock_timestamp()`), not that of
 * the start of the transaction (`now()`): whoever closes waits first for the locks of the sessions,
 * and with the start time that wait would lengthen their deadline.
 */
const markIsRecent = sql<boolean>`coalesce(${session.identifiedAt} >= clock_timestamp() - make_interval(secs => ${REAUTH_WINDOW_MS / 1000}), false)`;

/** How the session a request brought stands against what asks for having identified itself. */
type Standing =
  /** It still has the token the request brought and identified itself again recently. */
  | "identified"
  /** It still has that token, but did not identify itself or the deadline already passed. */
  | "not_identified"
  /**
   * It no longer exists, is not that person's or no longer has that token: the cookie of the request
   * does not hold.
   */
  | "gone";

/**
 * Reads, in a single statement, whether the session is still the one the request brought and
 * whether its mark is recent. It is the only read of the mark: nobody looks at it by the session
 * number alone. Whoever also changes something calls it inside their transaction, with the row
 * already locked.
 */
export async function standingOf(db: DatabaseExecutor, who: SessionRef): Promise<Standing> {
  const [own] = await db
    .select({
      presented: sql<boolean>`${session.token} = ${who.sessionToken}`,
      identified: markIsRecent,
    })
    .from(session)
    .where(and(eq(session.id, who.sessionId), eq(session.userId, who.userId)));
  if (!own?.presented) return "gone";
  return own.identified ? "identified" : "not_identified";
}

/**
 * Did the session this request brought identify itself again recently (SA-15, ADR 0117)? It is the
 * test gate of everything delicate in the account. It asks for both things at once: that the mark
 * is recent, by the database's time, and that the session still has the token of the request's
 * cookie. Without the second, a request that read its session with the earlier cookie would pass as
 * soon as the owner identifies, because the mark and the new token are set together on the same
 * session number.
 */
export async function identifiedRecently(db: DatabaseExecutor, who: SessionRef): Promise<boolean> {
  return (await standingOf(db, who)) === "identified";
}

/**
 * Marks the session as identified now and gives it a new token, in a single statement. Both ways of
 * identifying again use it: the password (`reidentifyWithPassword`) and the provider (`./oidc`).
 * Returns the new token, which leaves here only towards whoever sets the cookie, or null if the
 * session no longer exists, is not that person's or no longer has the token the request brought.
 *
 * - It marks only if the session still has the request's token (`sessionToken`), in the same
 *   statement: of two identifications at once from the same cookie one wins, and the other does not
 *   get another new token nor leave the first with a cookie that no longer holds. It also does not
 *   mark a request that arrived with the cookie from before a new token.
 * - `ageSeconds` is how long before now the person proved who they are. With the password it is
 *   zero. With the provider it is what the token itself says (`iat − auth_time`): a duration
 *   measured with the provider's clock and subtracted from the database's time, without comparing
 *   two clocks.
 * - The opening time does not change: the maximum lifetime keeps counting from sign-in (ADR 0112).
 * - It touches a single row and waits for no other: it does not deadlock with whoever takes the
 *   person's sessions in order (ADR 0060) nor with an activation (ADR 0112).
 */
export async function markIdentified(
  db: DatabaseExecutor,
  input: SessionRef & { ageSeconds: number },
): Promise<string | null> {
  if (!Number.isFinite(input.ageSeconds) || input.ageSeconds < 0) {
    throw new Error("the identification age must be a non-negative number of seconds");
  }
  const token = newSessionToken();
  const marked = await db
    .update(session)
    .set({
      token,
      identifiedAt: sql`now() - make_interval(secs => ${input.ageSeconds})`,
    })
    .where(
      and(
        eq(session.id, input.sessionId),
        eq(session.userId, input.userId),
        eq(session.token, input.sessionToken),
      ),
    )
    .returning({ id: session.id });
  return marked.length > 0 ? token : null;
}

export type ReidentifyResult =
  | { ok: true }
  | { ok: false; reason: "wrong_password" }
  | { ok: false; reason: "too_many_attempts"; retryAfterSeconds: number }
  /** The account has no password here: it identifies itself with the provider. */
  | { ok: false; reason: "no_password" }
  | { ok: false; reason: "session_closed" };

/**
 * The session that identifies itself again (the one that gets marked and a new token) and what it
 * typed.
 */
export interface ReidentifyInput extends SessionRef {
  currentPassword: string;
}

export interface ReidentifyDeps extends AccountDeps {
  /**
   * Puts in the response the cookie of the session with its new token (`issueSessionCookie`). If it
   * fails, the session stays marked with a token nobody has: whoever asked signs in again. The
   * earlier token does not hold again in any case.
   */
  issueSessionCookie: (token: string) => Promise<void>;
}

/**
 * Identifies again with the password from the account: if typed correctly, the session is marked
 * (see and close sessions for the next few minutes) and gets a new token (SA-15, ADR 0117). The
 * attempt counts in the key of this session, with the same limit as the password change.
 */
export async function reidentifyWithPassword(
  deps: ReidentifyDeps,
  input: ReidentifyInput,
): Promise<ReidentifyResult> {
  const check = await checkCurrentPassword(deps, "reidentify", input);
  if (!check.ok) return check;
  const token = await markIdentified(deps.db, {
    userId: input.userId,
    sessionId: input.sessionId,
    sessionToken: input.sessionToken,
    ageSeconds: 0,
  });
  if (token === null) return SESSION_CLOSED;
  deps.logger.info("auth.reidentified", { userId: input.userId, by: "password" });
  await issueRotatedCookie(deps, input.userId, token);
  return { ok: true };
}

/** What an account signs in with. */
export interface SignInWays {
  /** Has a password in the installation. */
  password: boolean;
  /** The issuers of the identities it has linked, also of providers that are no longer set up. */
  issuers: readonly string[];
}

/**
 * What a person signs in with. It asks the providers nothing: the screen waits for nobody outside
 * to be drawn.
 */
export async function signInWaysOf(db: DatabaseExecutor, userId: string): Promise<SignInWays> {
  const rows = await db
    .select({ providerId: account.providerId, password: account.password })
    .from(account)
    .where(eq(account.userId, userId));
  return {
    password: rows.some(
      (row) =>
        row.providerId === CREDENTIAL_PROVIDER &&
        typeof row.password === "string" &&
        row.password !== "",
    ),
    issuers: rows.flatMap(({ providerId }) =>
      providerId.startsWith(OIDC_PROVIDER_PREFIX)
        ? [plainIssuer(providerId.slice(OIDC_PROVIDER_PREFIX.length))]
        : [],
    ),
  };
}

/** How a person can identify again from the account. */
export interface IdentificationOptions<P> {
  /** Has a password in the installation. */
  password: boolean;
  /**
   * The providers of the installation that serve this person. It only decides which buttons are
   * shown: who identifies themselves is checked on the way back.
   */
  providers: P[];
}

/**
 * Which ways the person has to identify again: their password, if they have one here, and each of
 * the providers the installation has (`providers`) that they have linked. Whoever has a password and
 * forgot it, but signs in with the provider, still has the second. One that cannot prove a new
 * identification (`./provider-kinds`) only serves whoever has no password (ADR 0383).
 */
export async function identificationOptions<P extends { issuer: string }>(
  db: DatabaseExecutor,
  userId: string,
  providers: readonly P[],
): Promise<IdentificationOptions<P>> {
  const { password, issuers } = await signInWaysOf(db, userId);
  return {
    password,
    providers: providers.filter(
      ({ issuer }) =>
        issuers.includes(plainIssuer(issuer)) &&
        (!password || waysOf(issuer).reauth === "auth_time"),
    ),
  };
}

// ── Seeing the sessions ───────────────────────────────────────────────────────────────────

export interface OwnSession {
  /** The row identifier. It serves to close it; it is no use for signing in. */
  id: string;
  startedAt: Date;
  /**
   * The last time the session was renewed. It is renewed on use, at most once a day
   * (`SESSION_UPDATE_AGE_SECONDS`): the last use falls between this time and a day later.
   */
  renewedAt: Date;
  expiresAt: Date;
  /** What the session kept on opening to recognize it. They may be missing. */
  ipAddress: string | null;
  userAgent: string | null;
  /** It is the session of this very request. */
  current: boolean;
}

export type ListOwnSessionsResult =
  | { ok: true; sessions: OwnSession[] }
  /** The asking session did not identify itself again recently: nothing is shown. */
  | { ok: false; reason: "identify_first" };

/**
 * The current sessions of a person: first that of this request, then from the most recently used to the
 * oldest. Only if the session the request brought identified itself again recently (SA-15, ADR 0117;
 * `identifiedRecently`): the list says from where and with which browser the account is open, and whoever
 * only has a copied cookie does not see that, not even with a request that was already running when the owner
 * identified. Expired ones are not shown: they no longer open anything. Nor those opened the maximum lifetime
 * ago or more (`limits`, ADR 0112), which the database says with its time.
 */
export async function listOwnSessions(
  db: DatabaseExecutor,
  input: SessionRef,
  now: Date = new Date(),
  limits: SessionLimits = sessionLimitsFrom({}),
): Promise<ListOwnSessionsResult> {
  if (!(await identifiedRecently(db, input))) return IDENTIFY_FIRST;
  const rows = await db
    .select({
      id: session.id,
      startedAt: session.createdAt,
      renewedAt: session.updatedAt,
      expiresAt: session.expiresAt,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
    })
    .from(session)
    .where(and(eq(session.userId, input.userId), gt(session.expiresAt, now), not(tooOld(limits))))
    .orderBy(desc(session.updatedAt), desc(session.id));
  const sessions = rows.map((row) => ({ ...row, current: row.id === input.sessionId }));
  return {
    ok: true,
    sessions: [...sessions.filter((s) => s.current), ...sessions.filter((s) => !s.current)],
  };
}

// ── Proving again who one is with the password ──────────────────────────────────────

/** What the current password is asked for. It goes in the name of what stays in the log. */
type PasswordUse = "password_change" | "reidentify";

type PasswordCheck =
  /** It was typed correctly. `stored` is the stored one it was compared with. */
  | { ok: true; stored: string }
  | { ok: false; reason: "wrong_password" }
  | { ok: false; reason: "too_many_attempts"; retryAfterSeconds: number }
  /** The account has no password: it only signs in with the identity provider. */
  | { ok: false; reason: "no_password" }
  | { ok: false; reason: "session_closed" };

const SESSION_CLOSED = { ok: false, reason: "session_closed" } as const;
const IDENTIFY_FIRST = { ok: false, reason: "identify_first" } as const;

const credentialOf = (userId: string) =>
  and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER));

/**
 * Says whether the person has a password in the installation, or only signs in with the provider.
 */
export async function hasLocalPassword(db: DatabaseExecutor, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ password: account.password })
    .from(account)
    .where(credentialOf(userId));
  return typeof row?.password === "string" && row.password !== "";
}

/** A password longer than the maximum cannot be anyone's; it counts as an attempt all the same. */
const typedPassword = (password: string): string => password.slice(0, PASSWORD_MAX_LENGTH + 1);

const retryAfterSeconds = (until: Date, at: Date): number =>
  Math.max(1, Math.ceil((until.getTime() - at.getTime()) / 1000));

/**
 * Checks the current password of whoever asks from an open session. Everything that asks for it
 * (identifying again and changing it) goes through here, so their failures add up in a single
 * counter.
 *
 * - The attempt counts in the session key (`sessionProofKey`), before checking: a burst of attempts
 *   at once does not pass the maximum. It counts neither in the email fingerprint nor in the
 *   address, so the failures anyone provokes on the sign-in screen do not block this, and what
 *   fails here does not block sign-in. Only whoever has this session can spend its counter.
 * - Getting it right clears the session counter.
 * - With the key on the session number, getting a new token does not reset it.
 *
 * It runs outside any transaction: inside, a failure that undid it would also undo the count of the
 * attempt.
 */
async function checkCurrentPassword(
  deps: AccountDeps,
  what: PasswordUse,
  input: { userId: string; sessionId: string; currentPassword: string },
): Promise<PasswordCheck> {
  const { db, logger } = deps;
  const [found] = await db
    .select({ id: user.id, password: account.password })
    .from(user)
    .leftJoin(
      account,
      and(eq(account.userId, user.id), eq(account.providerId, CREDENTIAL_PROVIDER)),
    )
    .where(eq(user.id, input.userId));
  if (!found) return SESSION_CLOSED;
  const stored = found.password;
  if (!stored) return { ok: false, reason: "no_password" };
  // An empty one cannot be anyone's password (it has a minimum length): no attempt is spent.
  if (input.currentPassword === "") return { ok: false, reason: "wrong_password" };

  const at = deps.now?.() ?? new Date();
  const key = sessionProofKey(input.sessionId);
  const state = await countAttempt(db, key, SESSION_PROOF_THROTTLE, at);
  if (state.blocked) {
    logger.warn(`auth.${what}_blocked`, { by: "session", until: state.until });
    return {
      ok: false,
      reason: "too_many_attempts",
      retryAfterSeconds: retryAfterSeconds(state.until, at),
    };
  }
  if (!(await verifyPassword(stored, typedPassword(input.currentPassword), WAIT_TURN))) {
    logger.info(`auth.${what}_rejected`, { userId: input.userId });
    return { ok: false, reason: "wrong_password" };
  }
  await clearAttempts(db, key);
  return { ok: true, stored };
}

// ── Closing one's own sessions ────────────────────────────────────────────────────────

export type CloseOwnSessionsResult =
  | { ok: true; closed: number }
  /**
   * The session that asked for the closing no longer exists, or no longer has the token the request
   * brought: with that cookie there is nothing left to do here.
   */
  | { ok: false; reason: "session_closed" }
  /** The asking session did not identify itself again recently: nothing is closed. */
  | { ok: false; reason: "identify_first" };

/** The session that asks for the closing (it is never closed this way) and what to close. */
export interface CloseOwnSessionsInput extends SessionRef {
  /** Closes only this one. Without it, all the others. */
  only?: string;
  address: string | null;
}

/**
 * Closes the other sessions of the person or, with `only`, a single one. The asking session is
 * never closed this way: signing out is for that. A session that does not exist or belongs to
 * another person is not closed and it is answered the same as if it were already closed, without
 * saying anything about it.
 *
 * First the asking session must have identified itself again recently (SA-15, ADR 0117), with the
 * password or with the provider. Having the session is not enough: whoever had stolen it would
 * close its owner's every time the owner signed in again. The database looks at it with its time,
 * inside the same transaction that closes and with the locks already taken: what was waited for
 * them counts.
 *
 * Everything happens with the person's sessions locked, and only if the asking session is still
 * open and with the token the request brought: if another session closed it an instant before, or
 * it got a new token while this request waited, it no longer closes anything.
 */
export async function closeOwnSessions(
  deps: AccountDeps,
  input: CloseOwnSessionsInput,
): Promise<CloseOwnSessionsResult> {
  return deps.db.transaction(async (tx): Promise<CloseOwnSessionsResult> => {
    const open = await lockSessionsOf(tx, input.userId);
    if (!open.includes(input.sessionId)) return SESSION_CLOSED;
    // With the row taken, nobody changes its token or mark until this finishes.
    const standing = await standingOf(tx, input);
    if (standing === "gone") return SESSION_CLOSED;
    if (standing !== "identified") {
      deps.logger.info("auth.sessions_close_rejected", { userId: input.userId });
      return IDENTIFY_FIRST;
    }
    let closed: number;
    if (input.only === undefined) {
      closed = await closeSessions(tx, input.userId, { keep: input.sessionId });
    } else {
      if (input.only === input.sessionId || !open.includes(input.only))
        return { ok: true, closed: 0 };
      const deleted = await tx
        .delete(session)
        .where(and(eq(session.id, input.only), eq(session.userId, input.userId)))
        .returning({ id: session.id });
      closed = deleted.length;
    }
    if (closed > 0) {
      await auditOwnAccount(tx, input.userId, "account.sessions_closed", {
        after: { sessionsClosed: closed },
        address: input.address,
      });
    }
    return { ok: true, closed };
  });
}

// ── Changing the password ──────────────────────────────────────────────────────────────

export interface ChangePasswordInput {
  userId: string;
  /** The session that asks for the change. It is the only one left open. */
  sessionId: string;
  currentPassword: string;
  newPassword: string;
  /**
   * The address of whoever asks, if the installation says where it comes from (`clientAddress`).
   */
  address: string | null;
}

export type ChangePasswordResult =
  | {
      ok: true;
      sessionsClosed: number;
      /** For the email notice: to whom, what they are called and in which language. */
      email: string;
      name: string;
      locale: string | null;
    }
  | { ok: false; reason: "wrong_password" }
  | { ok: false; reason: "too_many_attempts"; retryAfterSeconds: number }
  /** The account has no password: it only signs in with the identity provider. */
  | { ok: false; reason: "no_password" }
  /** The password changed between the check and the change (another change, or a link). */
  | { ok: false; reason: "changed_meanwhile" }
  | { ok: false; reason: "session_closed" };

/**
 * The same as identifying again: `issueSessionCookie` sets the cookie of the session that asked for
 * the change, with its new token, once the change is confirmed. If it fails, the session stays with
 * its new token and without a cookie to carry it: whoever changed the password signs in again, now
 * with the new one. The earlier token does not hold again in any case.
 */
export type ChangePasswordDeps = ReidentifyDeps;

/**
 * The change was made; `token` is the new one of the session that asked for it and does not leave
 * here.
 */
type Changed = { changed: Extract<ChangePasswordResult, { ok: true }>; token: string };

/**
 * How many times the change starts over because another sign-in redid the stored password with
 * today's cost (ADR 0096). That happens at most once per person and per cost change; the margin is
 * so as not to depend on that. Past the cap, it answers `changed_meanwhile`: it changes nothing.
 */
const REHASH_RETRIES = 3;

/** What is stored is no longer what was checked: the change looks again before going on. */
type Moved = { moved: true; stored: string | null };

/**
 * Changes the password of whoever asks, if they type the current one correctly. It leaves open the
 * session that asked for the change, with a new token whose cookie `deps.issueSessionCookie` sets,
 * and closes all the others. Throws `validation_failed` if the new one does not comply (the length,
 * that it is not common nor built from their email or name); that does not count as an attempt,
 * because the current one did not get to be tried.
 *
 * The attempt is counted and resolved outside the change transaction (`checkCurrentPassword`):
 * inside, a failure that undid the transaction would also undo its own count. It counts in the same
 * session counter as identifying again (ADR 0117).
 *
 * If between the check and the change what is stored is different, it may be that another sign-in
 * only redid it with today's cost: if the current one also gets in with what is there now, the
 * password did not change and the change goes on. If it does not get in, it really changed
 * (`changed_meanwhile`).
 */
export async function changeOwnPassword(
  deps: ChangePasswordDeps,
  input: ChangePasswordInput,
): Promise<ChangePasswordResult> {
  const { db } = deps;
  assertPasswordAllowed(input.newPassword);
  const [person] = await db
    .select({ email: user.email, name: user.name })
    .from(user)
    .where(eq(user.id, input.userId));
  if (!person) return SESSION_CLOSED;
  assertPasswordAllowed(input.newPassword, person);
  const check = await checkCurrentPassword(deps, "password_change", input);
  if (!check.ok) return check;

  // Transforming the password costs: it is done before opening the transaction, so as not to keep
  // the rows taken meanwhile.
  const passwordHash = await hashPassword(input.newPassword, WAIT_TURN);
  let stored = check.stored;
  for (let round = 0; ; round += 1) {
    const result = await replacePassword(deps, input, stored, passwordHash);
    if ("changed" in result) {
      await issueRotatedCookie(deps, input.userId, result.token);
      return result.changed;
    }
    if (!("moved" in result)) return result;
    const now = result.stored;
    if (
      round >= REHASH_RETRIES ||
      now === null ||
      !(await verifyPassword(now, typedPassword(input.currentPassword), WAIT_TURN))
    ) {
      return { ok: false, reason: "changed_meanwhile" };
    }
    stored = now;
  }
}

/**
 * Sets the cookie of the new token, the change or the mark already made. If it cannot, what was
 * done stays all the same: it is noted (without the token) and whoever asked for it signs in again.
 */
async function issueRotatedCookie(
  deps: Pick<ReidentifyDeps, "issueSessionCookie" | "logger">,
  userId: string,
  token: string,
): Promise<void> {
  try {
    await deps.issueSessionCookie(token);
  } catch (error) {
    deps.logger.error("auth.rotated_session_cookie_failed", { userId, error });
  }
}

/**
 * The change transaction: it writes `passwordHash` only if what is stored is still `stored`. If it
 * is another, it touches nothing and returns it (`Moved`).
 */
async function replacePassword(
  deps: AccountDeps,
  input: ChangePasswordInput,
  stored: string,
  passwordHash: string,
): Promise<Changed | ChangePasswordResult | Moved> {
  const { db, logger } = deps;
  return db.transaction(async (tx): Promise<Changed | ChangePasswordResult | Moved> => {
    // The order matters, and it is the same as that of whoever uses a password link (ADR 0020):
    // first the pending link, then the account row and at the end the sessions. With the link at
    // the end, a link used at the same time would have it taken while waiting for the account, this
    // change would have the account while waiting for the link, and the database would abort one of
    // the two.
    const pending = await tx
      .select({ id: passwordReset.id })
      .from(passwordReset)
      .where(eq(passwordReset.userId, input.userId))
      .for("update");
    const [locked] = await tx
      .select({ password: account.password })
      .from(account)
      .where(credentialOf(input.userId))
      .for("update");
    if (locked?.password !== stored) return { moved: true, stored: locked?.password ?? null };
    const open = await lockSessionsOf(tx, input.userId);
    if (!open.includes(input.sessionId)) return SESSION_CLOSED;

    await tx.update(account).set({ password: passwordHash }).where(credentialOf(input.userId));
    const closed = await closeSessions(tx, input.userId, { keep: input.sessionId });
    // The session that asks for the change goes on, with another token (SA-12): if someone had a
    // copy of its cookie, they are left out like the others. Its opening time does not change, so
    // the maximum lifetime keeps counting from sign-in (ADR 0112).
    const token = newSessionToken();
    await tx.update(session).set({ token }).where(eq(session.id, input.sessionId));
    // A link to choose a password that was left pending is no longer needed by anyone, and with it
    // someone could change it again after this change. The one taken at the start is deleted, by
    // its identifier: one born in the meantime is not taken, and deleting it here would be touching
    // a row out of order.
    if (pending.length > 0) {
      await tx.delete(passwordReset).where(
        inArray(
          passwordReset.id,
          pending.map((row) => row.id),
        ),
      );
    }
    const owner = await auditOwnAccount(tx, input.userId, "account.password_changed", {
      after: { sessionsClosed: closed },
      address: input.address,
    });
    logger.info("auth.password_changed", { userId: input.userId, sessionsClosed: closed });
    return {
      changed: {
        ok: true,
        sessionsClosed: closed,
        email: owner.email,
        name: owner.name,
        locale: owner.locale,
      },
      token,
    };
  });
}

export type CreatePasswordResult =
  | { ok: true; email: string; name: string; locale: string | null }
  /** It has one already: that is changed with the current one. */
  | { ok: false; reason: "has_password" }
  | { ok: false; reason: "identify_first" }
  | { ok: false; reason: "session_closed" };

/**
 * Gives a password to an account that signs in only with a provider (ADR 0383). There is no current
 * one to ask for, so what it asks is that this session identified itself again recently (ADR 0117).
 * Throws `validation_failed` if the password does not comply.
 */
export async function createOwnPassword(
  deps: AccountDeps,
  input: SessionRef & { newPassword: string; address: string | null },
): Promise<CreatePasswordResult> {
  const { db } = deps;
  const [person] = await db
    .select({ email: user.email, name: user.name })
    .from(user)
    .where(eq(user.id, input.userId));
  if (!person) return SESSION_CLOSED;
  assertPasswordAllowed(input.newPassword, person);
  if (!(await identifiedRecently(db, input))) return IDENTIFY_FIRST;
  const passwordHash = await hashPassword(input.newPassword, WAIT_TURN);
  return db.transaction(async (tx): Promise<CreatePasswordResult> => {
    // Hashing takes a while: what was true before it is looked at again.
    const standing = await standingOf(tx, input);
    if (standing === "gone") return SESSION_CLOSED;
    if (standing === "not_identified") return IDENTIFY_FIRST;
    // The place of the password may be there and empty.
    const filled = await tx
      .update(account)
      .set({ password: passwordHash, updatedAt: new Date() })
      .where(
        and(
          eq(account.userId, input.userId),
          eq(account.providerId, CREDENTIAL_PROVIDER),
          isNull(account.password),
        ),
      )
      .returning({ id: account.id });
    if (filled.length === 0) {
      const added = await tx
        .insert(account)
        .values({
          userId: input.userId,
          providerId: CREDENTIAL_PROVIDER,
          accountId: input.userId,
          password: passwordHash,
        })
        .onConflictDoNothing({ target: [account.providerId, account.accountId] })
        .returning({ id: account.id });
      if (added.length === 0) return { ok: false, reason: "has_password" };
    }
    const owner = await auditOwnAccount(tx, input.userId, "account.password_created", {
      after: {},
      address: input.address,
    });
    return { ok: true, ...owner };
  });
}

// ── Changing the name ──────────────────────────────────────────────────────────────────

export type ChangeNameResult = { ok: true; name: string } | { ok: false; reason: "gone" };

/**
 * Changes the name the person is seen with (ADR 0382). It is one for all their workspaces, where the
 * others read it: each one keeps in its audit how it was and how it was left. It opens nothing and
 * closes nothing, so it does not ask to identify again. Throws `validation_failed` if it is empty or
 * too long. The same name again leaves no row.
 */
export async function changeOwnName(
  db: Database,
  input: { userId: string; name: string; address: string | null },
): Promise<ChangeNameResult> {
  const name = assertNameAllowed(input.name);
  return db.transaction(async (tx): Promise<ChangeNameResult> => {
    const [before] = await tx
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, input.userId))
      .for("update");
    if (!before) return { ok: false, reason: "gone" };
    if (before.name === name) return { ok: true, name };
    await tx.update(user).set({ name, updatedAt: sql`now()` }).where(eq(user.id, input.userId));
    await auditOwnAccount(tx, input.userId, "account.name_changed", {
      before: { name: before.name },
      after: { name },
      address: input.address,
    });
    return { ok: true, name };
  });
}

// ── Audit ──────────────────────────────────────────────────────────────────────────

/**
 * Leaves the row of a change to the account in each workspace of the person: there is a single
 * account for all. Who acts is the person themselves. The row carries their email and what changed
 * (how many sessions were closed, the name, or the issuer of a provider); never a token, a session
 * identifier, a password or who the person is at the provider.
 */
export async function auditOwnAccount(
  tx: DatabaseExecutor,
  userId: string,
  action: Extract<AuditAction, `account.${string}`>,
  detail: {
    before?: { name: string };
    after:
      | { name: string }
      | { sessionsClosed: number }
      | { provider: string; sessionsClosed?: number }
      | Record<string, never>;
    address: string | null;
  },
): Promise<{ email: string; name: string; locale: string | null }> {
  const [owner] = await tx
    .select({ email: user.email, name: user.name, locale: user.locale })
    .from(user)
    .where(eq(user.id, userId));
  if (!owner) throw new Error("account owner not found");
  const memberships = await membershipsOf(tx, userId);
  for (const m of memberships) {
    await recordAudit(tx, {
      workspaceId: m.workspaceId,
      actorId: userId,
      action,
      entityType: "user",
      entityId: userId,
      before: detail.before ? { email: owner.email, ...detail.before } : null,
      after: { email: owner.email, ...detail.after },
      ip: detail.address,
    });
  }
  return {
    email: owner.email,
    name: owner.name,
    locale: owner.locale ?? memberships[0]?.locale ?? null,
  };
}
