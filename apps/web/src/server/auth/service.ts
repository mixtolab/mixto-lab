/**
 * Signing in, signing out and reading the session, without depending on the web framework: each
 * function receives the request headers and returns those of the response (the cookies). `./index`
 * connects them with the app.
 *
 * On signing in with a password stored in a format or with a cost that are no longer today's, it is
 * transformed again with today's, without the person doing anything (ADR 0096). Whoever does not
 * get in keeps theirs and gets in all the same.
 */
import { createLogger, type Logger } from "@mixto/core";
import { account, type Database, type DatabaseExecutor, session, user } from "@mixto/db";
import { isAPIError } from "better-auth/api";
import { and, eq } from "drizzle-orm";
import type { Auth } from "./auth";
import { hashPassword, needsRehash, verifyPassword } from "./password-hash";
import { normalizeEmail, PASSWORD_MAX_LENGTH } from "./policy";
import {
  type AddressOf,
  createSecurityLog,
  requestInfoFrom,
  type SecurityLog,
} from "./security-log";
import { SESSION_CLOSED_MEANWHILE } from "./session-lifecycle";
import { PASSWORD_BUSY, TOO_MANY_ATTEMPTS } from "./throttle";
import { CREDENTIAL_PROVIDER } from "./users";

export interface CurrentSession {
  user: {
    id: string;
    email: string;
    name: string;
    locale: string | null;
    image: string | null;
  };
  session: { id: string; expiresAt: Date };
}

/**
 * The session of a request together with the token its cookie brought. The token does not go inside
 * `CurrentSession`, which runs through the whole app and may end up on a screen: only whoever has
 * to check that the session still has that same token receives it (`./account`, ADR 0117).
 */
export interface PresentedSession {
  current: CurrentSession;
  /** The token of the cookie of this request. It is neither noted nor returned to anyone. */
  token: string;
}

export type SignInResult =
  | { ok: true; userId: string }
  | { ok: false; reason: "invalid_credentials" }
  | { ok: false; reason: "too_many_attempts"; retryAfterSeconds: number }
  /**
   * The password queue of the process was full (ADR 0133): nothing was tried and it does not count
   * as an attempt. It can be tried again in a few seconds.
   */
  | { ok: false; reason: "rate_limited" };

/**
 * What whoever fails is told: the same whether the email does not exist or the password is not it.
 */
const INVALID: SignInResult = { ok: false, reason: "invalid_credentials" };

export interface WithHeaders<T> {
  result: T;
  /** Headers for the response. They bring the cookies to be set or removed. */
  responseHeaders: Headers;
}

const withHeaders = <T>(result: T, headers?: Headers | null): WithHeaders<T> => ({
  result,
  responseHeaders: headers ?? new Headers(),
});

/** The code a library error brings in its body, if it brings one. */
function errorCode(error: { body?: unknown }): unknown {
  const body = error.body as { code?: unknown } | undefined;
  return body?.code;
}

/**
 * The stored (transformed) password of the account with that email, or null if it has none. It
 * serves to know whether it changed between two moments. With `wait`, if another request is
 * changing it at this instant, it waits for it to finish and reads what it left.
 */
async function storedPassword(
  db: DatabaseExecutor,
  email: string,
  options: { wait?: boolean } = {},
): Promise<string | null> {
  const query = db
    .select({ password: account.password })
    .from(account)
    .innerJoin(user, eq(user.id, account.userId))
    .where(and(eq(user.email, email), eq(account.providerId, CREDENTIAL_PROVIDER)));
  const [row] = await (options.wait ? query.for("share", { of: account }) : query);
  return row?.password ?? null;
}

/**
 * Transforms again someone's password with today's cost. It writes only if what is stored is still
 * `verified`, what was just checked: if meanwhile it changed (a link, the account screen or another
 * sign-in that already redid it), it overwrites nothing. If it fails, the sign-in goes on: what is
 * stored gets in all the same and it is tried again next time.
 */
async function rehashPassword(
  db: DatabaseExecutor,
  logger: Logger,
  input: { userId: string; verified: string; password: string },
): Promise<void> {
  try {
    // After a good sign-in: with the queue full it waits its turn (ADR 0133).
    const upgraded = await hashPassword(input.password, { whenFull: "wait" });
    const changed = await db
      .update(account)
      .set({ password: upgraded })
      .where(
        and(
          eq(account.userId, input.userId),
          eq(account.providerId, CREDENTIAL_PROVIDER),
          eq(account.password, input.verified),
        ),
      )
      .returning({ id: account.id });
    if (changed.length > 0) logger.info("auth.password_rehashed", { userId: input.userId });
  } catch (error) {
    logger.warn("auth.password_rehash_failed", { userId: input.userId, error });
  }
}

/**
 * After a sign-in, the stored password is not the one there was before. If the typed one also gets
 * in with the current one and the session is still alive, the password did not change: another
 * sign-in transformed it again at the same time. If not, the session does not hold.
 */
async function stillValid(
  db: DatabaseExecutor,
  input: { stored: string | null; password: string; token: string },
): Promise<boolean> {
  // After a good sign-in: with the queue full it waits its turn (ADR 0133).
  if (
    input.stored === null ||
    !(await verifyPassword(input.stored, input.password, { whenFull: "wait" }))
  ) {
    return false;
  }
  const [alive] = await db
    .select({ id: session.id })
    .from(session)
    .where(eq(session.token, input.token));
  return alive !== undefined;
}

export interface AuthServiceOptions {
  /** Where sign-ins, sign-outs and failures are noted (ADR 0122). By default, one of its own. */
  securityLog?: SecurityLog;
  /** How the address of whoever asks is taken, for the log. Without this none is noted. */
  addressOf?: AddressOf;
}

export function createAuthService(
  auth: Auth,
  db: Database,
  logger: Logger = createLogger(),
  options: AuthServiceOptions = {},
) {
  const securityLog = options.securityLog ?? createSecurityLog({ logger });
  const requestInfo = (headers: Headers) => requestInfoFrom(headers, options.addressOf);

  /**
   * The account of that email, only to note a failure. It is looked up the same whether it exists
   * or not, and an error on looking it up does not change what is answered to whoever tries.
   */
  async function accountOf(email: string): Promise<string | null> {
    if (email === "") return null;
    try {
      const [row] = await db
        .select({ id: user.id })
        .from(user)
        .where(eq(user.email, email))
        .limit(1);
      return row?.id ?? null;
    } catch {
      return null;
    }
  }

  /** Notes an attempt that did not get in and returns what whoever made it is told. */
  async function failed(
    reason: "invalid_credentials" | "session_superseded",
    email: string,
    headers: Headers,
    userId?: string,
  ): Promise<WithHeaders<SignInResult>> {
    securityLog.signInFailed(
      { reason, userId: userId ?? (await accountOf(email)) },
      requestInfo(headers),
    );
    return withHeaders(INVALID);
  }

  /**
   * The session of this request, read from the database, with the token its cookie brought. Null if
   * there is none or it no longer holds. It only reads: it does not renew it, because from a page
   * the cookie cannot be rewritten.
   */
  async function readSession(requestHeaders: Headers): Promise<PresentedSession | null> {
    const found = await auth.api.getSession({
      headers: requestHeaders,
      query: { disableRefresh: true },
    });
    if (!found) return null;
    const { user, session } = found;
    return {
      current: {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          locale: user.locale ?? null,
          image: user.image ?? null,
        },
        session: { id: session.id, expiresAt: session.expiresAt },
      },
      token: session.token,
    };
  }

  return {
    async signIn(
      input: { email: string; password: string },
      requestHeaders: Headers,
    ): Promise<WithHeaders<SignInResult>> {
      const email = normalizeEmail(input.email);
      if (email === "" || input.password === "") {
        return failed("invalid_credentials", email, requestHeaders);
      }
      // A password longer than the maximum cannot be anyone's; it counts as an attempt all the
      // same, so that it does not serve as a shortcut.
      const password = input.password.slice(0, PASSWORD_MAX_LENGTH + 1);
      try {
        const before = await storedPassword(db, email);
        const { headers, response } = await auth.api.signInEmail({
          body: { email, password },
          headers: requestHeaders,
          returnHeaders: true,
        });
        // Checking a password takes time. If in that while the password changed (someone used a
        // recovery link), this sign-in was made with the earlier one and its session was born after
        // the change closed all the others: it does not hold. Whoever changes the password touches
        // the account row first and then deletes the sessions, so here either the session was
        // already deleted, or this read waits for the change and sees the new password. What is
        // stored also changes when another sign-in redid it with today's cost: there the password
        // is the same and the session holds (`stillValid`). By then the session was already current
        // (`./session-lifecycle`): the library activates it before answering. If a password change
        // closed it earlier, the library answers 401 and here it is a sign-in that does not hold.
        const after = await storedPassword(db, email, { wait: true });
        if (
          after !== before &&
          !(await stillValid(db, { stored: after, password, token: response.token }))
        ) {
          await db.delete(session).where(eq(session.token, response.token));
          return failed("session_superseded", email, requestHeaders, response.user.id);
        }
        if (after !== null && needsRehash(after)) {
          await rehashPassword(db, logger, { userId: response.user.id, verified: after, password });
        }
        securityLog.signedIn(
          { userId: response.user.id, method: "password" },
          requestInfo(requestHeaders),
        );
        return withHeaders({ ok: true, userId: response.user.id }, headers);
      } catch (error) {
        if (!isAPIError(error)) throw error;
        if (error.statusCode === 429 && errorCode(error) === PASSWORD_BUSY) {
          return withHeaders({ ok: false, reason: "rate_limited" });
        }
        if (error.statusCode === 429) {
          const body = error.body as { code?: unknown; retryAfterSeconds?: unknown } | undefined;
          if (
            errorCode(error) === TOO_MANY_ATTEMPTS &&
            typeof body?.retryAfterSeconds === "number"
          ) {
            return withHeaders({
              ok: false,
              reason: "too_many_attempts",
              retryAfterSeconds: body.retryAfterSeconds,
            });
          }
        }
        if (error.statusCode >= 400 && error.statusCode < 500) {
          return failed("invalid_credentials", email, requestHeaders);
        }
        throw error;
      }
    },

    /**
     * Closes the session of this request: deletes its row and removes the cookie. If the row could
     * not be deleted, it throws and returns no expired cookie (ADR 0245).
     */
    async signOut(requestHeaders: Headers): Promise<WithHeaders<void>> {
      // Who is signing out is read before deleting the session. If it cannot be read, they sign out
      // anyway.
      const current = await readSession(requestHeaders).catch(() => null);
      const { headers } = await auth.api.signOut({ headers: requestHeaders, returnHeaders: true });
      // Without a session there is nothing to close: it is not a sign-out. Getting here means the
      // row was deleted.
      if (current) {
        securityLog.signedOut({ userId: current.current.user.id }, requestInfo(requestHeaders));
      }
      return withHeaders(undefined, headers);
    },

    /**
     * The session of this request (`readSession`), without the token. Null if there is none or it
     * no longer holds.
     */
    async getSession(requestHeaders: Headers): Promise<CurrentSession | null> {
      return (await readSession(requestHeaders))?.current ?? null;
    },

    /**
     * The session of this request with the token of its cookie. It is for what asks for having
     * identified again (ADR 0117): seeing and closing sessions and the mark itself check that the
     * session still has that token, and not only that number.
     */
    readSession,

    /**
     * Renews the session if a day has already passed since the last time: it moves its expiry in
     * the database and returns the new cookie. If it is not time to renew, or there is no session,
     * it returns no cookies.
     */
    async refreshSession(requestHeaders: Headers): Promise<WithHeaders<void>> {
      const { headers } = await auth.api.getSession({
        headers: requestHeaders,
        returnHeaders: true,
      });
      return withHeaders(undefined, headers);
    },

    /**
     * Opens a person's session without asking for their password: newly created, or back from the
     * identity provider. Like every sign-in, the session the cookie brought stops holding.
     *
     * If something else closes the person's sessions just while this one is born (a password change,
     * whoever administers their sessions), the new one does not get to be current: it returns no
     * cookies, as if it had been opened and closed right away. The caller goes on the same and the
     * person reaches the sign-in screen.
     */
    async startSession(userId: string, requestHeaders: Headers): Promise<WithHeaders<void>> {
      try {
        const { headers } = await auth.api.startSession({
          body: { userId },
          headers: requestHeaders,
          returnHeaders: true,
        });
        securityLog.signedIn({ userId, method: "session_start" }, requestInfo(requestHeaders));
        return withHeaders(undefined, headers);
      } catch (error) {
        if (isAPIError(error) && errorCode(error) === SESSION_CLOSED_MEANWHILE) {
          return withHeaders(undefined);
        }
        throw error;
      }
    },

    /**
     * Returns the cookie of a session that already exists, by its token, signed by the library. The
     * password change uses it after giving its session a new token (ADR 0112). Throws if the
     * session no longer exists.
     */
    async issueSessionCookie(token: string, requestHeaders: Headers): Promise<WithHeaders<void>> {
      const { headers } = await auth.api.sessionCookie({
        body: { token },
        headers: requestHeaders,
        returnHeaders: true,
      });
      return withHeaders(undefined, headers);
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
