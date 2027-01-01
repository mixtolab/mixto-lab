/**
 * Authentication for the rest of the app. Everything that is not here is internal to this folder.
 *
 * - `getSession()` and `requireSession()` say who asks. They read the database on each request.
 * - `getPresentedSession()` also brings the cookie token: only for the account (ADR 0117).
 * - `issueSessionCookie` sets the cookie of a session that changed token (the password change, ADR
 *   0112).
 * - `createUserWithPassword`, `startSession` and `revokeUserSessions` are for whoever creates or
 *   removes people (first-time setup, invitations, members).
 * - To sign in and out from a screen there are the actions of `./actions`.
 */
import { AppError } from "@mixto/core";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import { getAuthService } from "./instance";
import { cookieHeader } from "./request-cookies";
import type { CurrentSession, PresentedSession } from "./service";

export {
  normalizeEmail,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "./policy";
export type { CurrentSession, PresentedSession, SignInResult } from "./service";
export {
  assertPasswordAllowed,
  createUserWithIdentity,
  createUserWithPassword,
  type NewUser,
  type NewUserInput,
  type PasswordErrorKey,
  passwordErrorKey,
  revokeUserSessions,
} from "./users";

/**
 * The session of whoever asks with the token their cookie brought, or null. Within one request the
 * database is queried only once, even if called from several places. It is for the account, which
 * checks that the session still has that token (ADR 0117); the rest of the app uses `getSession`,
 * which does not bring it.
 */
export const getPresentedSession: () => Promise<PresentedSession | null> = cache(async () => {
  // The headers are asked for first: that way the framework knows the page depends on the request
  // before the configuration is needed, which while building the app does not exist yet.
  const requestHeaders = new Headers(await headers());
  // The cookie comes from `cookies()` and not from the header: if an action of this same request
  // set a new session cookie (the password change, ADR 0112), the framework brings it up to date
  // there for what is drawn after the action, but not in the header.
  const cookie = cookieHeader((await cookies()).getAll());
  if (cookie === "") requestHeaders.delete("cookie");
  else requestHeaders.set("cookie", cookie);
  return getAuthService().readSession(requestHeaders);
});

/**
 * The session of whoever asks, or null. It is the same read as `getPresentedSession`, without the
 * token.
 */
export async function getSession(): Promise<CurrentSession | null> {
  return (await getPresentedSession())?.current ?? null;
}

/** The session of whoever asks. Throws `unauthenticated` if there is none. */
export async function requireSession(): Promise<CurrentSession> {
  const current = await getSession();
  if (!current) throw new AppError("unauthenticated", "Sign in required");
  return current;
}

/**
 * Opens the session of a newly created person and leaves their cookie in the response. It only
 * works where cookies can be written: a server action or a route.
 */
export async function startSession(userId: string): Promise<void> {
  const requestHeaders = await headers();
  await getAuthService().startSession(userId, requestHeaders);
}

/**
 * Leaves in the response the cookie of a session that already exists, by its token: that of the
 * password change, which gets a new token (ADR 0112). Only where cookies can be written. Throws if
 * the session no longer exists.
 */
export async function issueSessionCookie(token: string): Promise<void> {
  const requestHeaders = await headers();
  await getAuthService().issueSessionCookie(token, requestHeaders);
}
