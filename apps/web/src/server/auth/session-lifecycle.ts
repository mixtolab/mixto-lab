/**
 * How a session is born, how long it lives and how many an account can have open (ADR 0112, another
 * change; SA-12 and SA-13 of the control list). It is a plugin of the library: `./auth` hooks it and
 * thus every way that opens or reads a session complies with it, without each screen having to
 * remember.
 *
 * - **It is born pending.** The library writes the new row outside any transaction of ours. That is
 *   why it is born with an already past expiry (`PENDING_EXPIRES_AT`): it opens nothing until
 *   `activateSession` makes it current. A sign-in cut between the two things leaves a row that opens
 *   nothing. The hourly cleanup does not delete it while it could serve: it leaves it as long as the
 *   longest maximum lifetime that can be configured (`RETENTION.pendingSessionsMs`).
 * - **The session the cookie brought stops holding** when the new one is born (SA-12), whether of the
 *   same account or another. It happens only when the library already checked who gets in: if the
 *   sign-in fails, the earlier session goes on.
 * - **The cap of sessions per account** is looked after by `activateSession`, with the account's turn
 *   (its person row, locked) and then all its sessions: sign-ins of the same account go in line, one
 *   at a time, and each sees what the previous one left. On going over, the one used longest ago is
 *   closed.
 * - **The maximum lifetime** is looked at on each read of the session: a session opened longer ago
 *   than that is deleted even if it was used yesterday. It is measured with the database's time at
 *   both ends: the database sets the opening time on making the session current and the database
 *   compares it with its own time. That way it does not depend on the clock of each app instance.
 *
 * None of this writes a token in the log.
 */
import {
  type AppConfig,
  type Logger,
  SESSION_MAX_AGE_HOURS_DEFAULT,
  SESSION_MAX_PER_ACCOUNT_DEFAULT,
  SESSION_PENDING_EXPIRES_AT_MS,
} from "@mixto/core";
import { type Database, type DatabaseExecutor, session, user } from "@mixto/db";
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { generateRandomString } from "better-auth/crypto";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { SESSION_EXPIRES_IN_SECONDS } from "./policy";
import { lockSessionsOf } from "./users";

const SIGN_OUT_ENDPOINT = "/sign-out";

/** The library route that reads the session. Every read of the app goes through it. */
export const GET_SESSION_ENDPOINT = "/get-session";

/** What a sign-in whose session was closed before becoming current answers. */
export const SESSION_CLOSED_MEANWHILE = "SESSION_CLOSED_MEANWHILE";

export interface SessionLimits {
  /** Seconds a session lives at most since it was opened, whether used or not. */
  maxAgeSeconds: number;
  /** Current sessions a same account can have open. */
  maxPerAccount: number;
}

/** What this module looks at in the configuration. What is missing takes the factory value. */
export type SessionLimitsConfig = Partial<
  Pick<AppConfig, "SESSION_MAX_AGE_HOURS" | "SESSION_MAX_PER_ACCOUNT">
>;

export function sessionLimitsFrom(config: SessionLimitsConfig): SessionLimits {
  return {
    maxAgeSeconds: (config.SESSION_MAX_AGE_HOURS ?? SESSION_MAX_AGE_HOURS_DEFAULT) * 60 * 60,
    maxPerAccount: config.SESSION_MAX_PER_ACCOUNT ?? SESSION_MAX_PER_ACCOUNT_DEFAULT,
  };
}

/**
 * A new session token, with the same shape and the same length as those the library sets on opening
 * a session. The password change uses it for the session that asks for it (`./account`).
 */
export const newSessionToken = (): string => generateRandomString(32, "a-z", "A-Z", "0-9");

/**
 * The expiry every session is born with. It already passed, so the library does not accept it until
 * `activateSession` sets the real one. No current session has it.
 */
export const PENDING_EXPIRES_AT = new Date(SESSION_PENDING_EXPIRES_AT_MS);

const isPending = (expiresAt: Date): boolean =>
  expiresAt.getTime() === PENDING_EXPIRES_AT.getTime();

/**
 * The session was opened the maximum lifetime ago or more, looked at with the database's time. The
 * opening time (`created_at`) is also set by the database, on making the session current
 * (`activateSession`): both ends come from the same clock, and a skewed clock on an app instance
 * neither lengthens nor shortens anyone's lifetime.
 */
export const tooOld = (limits: SessionLimits): SQL<boolean> =>
  sql<boolean>`${session.createdAt} <= now() - make_interval(secs => ${limits.maxAgeSeconds})`;

/**
 * The session no longer opens anything: expired (with the library's own rule, which accepts it
 * until its expiry time and looks at it with the app's time) or old (`tooOld`, which the database
 * says).
 */
const ended = (row: { expiresAt: Date; tooOld: boolean }, now: Date) =>
  row.expiresAt.getTime() < now.getTime() || row.tooOld;

/**
 * Deletes the session of that token if it was opened the maximum lifetime ago or more, and says
 * whose it was. It runs before each read of the library: an old session reaches the read already
 * deleted, and the library answers that there is no session and removes the cookie.
 */
export async function closeIfTooOld(
  db: DatabaseExecutor,
  token: string,
  limits: SessionLimits,
): Promise<string | null> {
  const [closed] = await db
    .delete(session)
    .where(and(eq(session.token, token), tooOld(limits)))
    .returning({ userId: session.userId });
  return closed?.userId ?? null;
}

/** The token of the request's session cookie, if it brings one with a good signature. */
async function cookieToken(ctx: GenericEndpointContext): Promise<string | null> {
  const token = await ctx.getSignedCookie(
    ctx.context.authCookies.sessionToken.name,
    ctx.context.secret,
  );
  return typeof token === "string" && token !== "" ? token : null;
}

export type ActivateResult = { ok: true; closed: number } | { ok: false };

/** How the sessions of an account are locked. `lockSessionsOf`, except in tests. */
export type LockSessions = (tx: DatabaseExecutor, userId: string) => Promise<string[]>;

export interface ActivateOptions {
  /** The app's time, with which the library looks at the expiry: that of the machine. */
  clock?: () => Date;
  lock?: LockSessions;
}

/**
 * Makes current a session that was born pending and looks after the cap of its account, in one
 * transaction:
 *
 * 1. Takes the account's turn: its person row, locked (`for no key update`). Only activations take
 *    it this way, and it is the first thing they take: those of a same account go in line, one at a
 *    time. If the person no longer exists, it does nothing.
 * 2. Locks all the sessions of the account, in the order of their identifier (`lockSessionsOf`),
 *    the same as everyone who closes sessions (ADR 0060). If the new one is no longer there
 *    (something else closed it at that instant), it does nothing.
 * 3. Reads the account's sessions again, with what the database says of their age.
 * 4. Deletes those that no longer open anything (expired or older than the maximum lifetime). The
 *    pending ones of other sign-ins of the same account are not touched: they belong to those
 *    sign-ins.
 * 5. If with the new one the account would go past the cap, it closes the current ones used longest
 *    ago (the oldest renewal; with equal renewal, the oldest to be opened).
 * 6. Makes the new one current, with the expiry the library would have set. The opening time is set
 *    by the database in this step: the maximum lifetime counts from there.
 *
 * Why the cap is not passed, however many get in at once. A session only becomes current in step 6,
 * with its account's turn in hand. Whoever has the turn sees, in step 2, all the sessions that
 * already became current: activations that had the turn earlier and already finished left them.
 * Those born meanwhile are pending, open nothing and their activation waits for the turn. There is
 * nothing to retry.
 *
 * Why it deadlocks with nobody. The order is always the person and then their sessions. The others
 * that take sessions (closing one's own, changing the password, closing a member's, using a
 * password link) either do not touch the person row or touch it before the sessions
 * (`completePasswordReset`). Writing a new session or an audit row looks at the person row without
 * colliding with this lock.
 */
export async function activateSession(
  db: Database,
  input: { userId: string; sessionId: string },
  limits: SessionLimits,
  options: ActivateOptions = {},
): Promise<ActivateResult> {
  const clock = options.clock ?? (() => new Date());
  const lock = options.lock ?? lockSessionsOf;
  return db.transaction(async (tx): Promise<ActivateResult> => {
    const turn = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, input.userId))
      .for("no key update");
    if (turn.length === 0) return { ok: false };
    const locked = new Set(await lock(tx, input.userId));
    if (!locked.has(input.sessionId)) return { ok: false };
    // The app's time is looked at with the locks already taken: the wait does not leave it behind.
    const now = clock();
    const rows = await tx
      .select({ id: session.id, expiresAt: session.expiresAt, tooOld: tooOld(limits) })
      .from(session)
      .where(eq(session.userId, input.userId))
      .orderBy(asc(session.updatedAt), asc(session.createdAt), asc(session.id));
    const open = (row: (typeof rows)[number]) =>
      row.id !== input.sessionId && !isPending(row.expiresAt) && !ended(row, now);
    // Unreachable with the turn: a session only becomes current with its account's turn taken. If
    // it happened (a row written by hand), it is not counted blindly: everything is undone and the
    // sign-in fails without closing anything.
    if (rows.some((row) => !locked.has(row.id) && open(row))) {
      throw new Error("a session became active outside the turn of its account");
    }

    const own = rows.find((row) => row.id === input.sessionId);
    // It is no longer pending: something else made it current or changed it. It is not touched.
    if (!own || !isPending(own.expiresAt)) return { ok: false };
    const mine = rows.filter((row) => locked.has(row.id) && row.id !== input.sessionId);
    const finished = mine
      .filter((row) => !isPending(row.expiresAt) && ended(row, now))
      .map((row) => row.id);
    const stillOpen = mine.filter(open);
    const over = Math.max(0, stillOpen.length - (limits.maxPerAccount - 1));
    const evicted = stillOpen.slice(0, over).map((row) => row.id);
    const gone = [...finished, ...evicted];
    if (gone.length > 0) await tx.delete(session).where(inArray(session.id, gone));

    const activated = await tx
      .update(session)
      .set({
        expiresAt: new Date(now.getTime() + SESSION_EXPIRES_IN_SECONDS * 1000),
        // The opening time is the database's: the maximum lifetime is measured against it
        // (`tooOld`).
        createdAt: sql`now()`,
      })
      .where(and(eq(session.id, input.sessionId), eq(session.expiresAt, PENDING_EXPIRES_AT)))
      .returning({ id: session.id });
    // Unreachable: the row is taken and was just seen pending. If it happened, everything is
    // undone, also the closings above, instead of closing sessions without opening the new one.
    if (activated.length === 0) throw new Error("the pending session changed while locked");
    return { ok: true, closed: evicted.length };
  });
}

export interface SessionLifecycleOptions {
  db: Database;
  limits: SessionLimits;
  logger: Logger;
}

/**
 * The plugin that hooks all this to the library:
 * - before writing a new session, it deletes that of the cookie and leaves the new one pending;
 * - after any route that delivered a pending session, it activates it;
 * - before each read of the session, it deletes that of the cookie if the maximum lifetime passed.
 */
export function sessionLifecycle({
  db,
  limits,
  logger,
}: SessionLifecycleOptions): BetterAuthPlugin {
  return {
    id: "mixto-session-lifecycle",
    init() {
      return {
        options: {
          databaseHooks: {
            session: {
              create: {
                async before(_data, ctx) {
                  // Without the request there is no cookie to close: the session is born all the
                  // same, pending.
                  const previous = ctx ? await cookieToken(ctx) : null;
                  if (previous !== null) {
                    const [closed] = await db
                      .delete(session)
                      .where(eq(session.token, previous))
                      .returning({ userId: session.userId });
                    if (closed) {
                      logger.info("auth.previous_session_closed", { userId: closed.userId });
                    }
                  }
                  return { data: { expiresAt: PENDING_EXPIRES_AT } };
                },
              },
            },
          },
        },
      };
    },
    hooks: {
      before: [
        {
          // Signing out deletes the session here, before the library: it catches the error of its
          // deletion, expires the cookie anyway and answers that it signed out, with the session
          // alive (ADR 0245). If this deletion fails, the error comes out whole and the cookie
          // stays as it was.
          matcher: (ctx) => ctx.path === SIGN_OUT_ENDPOINT,
          handler: createAuthMiddleware(async (ctx) => {
            const token = await cookieToken(ctx);
            if (token !== null) await db.delete(session).where(eq(session.token, token));
          }),
        },
        {
          matcher: (ctx) => ctx.path === GET_SESSION_ENDPOINT,
          handler: createAuthMiddleware(async (ctx) => {
            const token = await cookieToken(ctx);
            if (token === null) return;
            const userId = await closeIfTooOld(db, token, limits);
            if (userId !== null) logger.info("auth.session_max_age_reached", { userId });
          }),
        },
      ],
      after: [
        {
          // Every route that delivers a newly born session: the sign-in with password, the one that
          // does not ask for it (`./start-session`) and those the library adds. A renewal delivers
          // a current session and does nothing here.
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            const created = ctx.context.newSession?.session;
            if (!created || !isPending(new Date(created.expiresAt))) return;
            const result = await activateSession(
              db,
              { userId: created.userId, sessionId: created.id },
              limits,
            );
            if (!result.ok) {
              logger.warn("auth.session_closed_before_activation", { userId: created.userId });
              throw new APIError("UNAUTHORIZED", {
                code: SESSION_CLOSED_MEANWHILE,
                message: "The session was closed before it could start",
              });
            }
            if (result.closed > 0) {
              logger.info("auth.sessions_evicted", {
                userId: created.userId,
                closed: result.closed,
                maxPerAccount: limits.maxPerAccount,
              });
            }
          }),
        },
      ],
    },
  };
}
