/**
 * Two routes of the library that only the server uses. They have no public route: they cannot be
 * called from outside even if the library routes are published some day.
 *
 * - `startSession` opens a person's session without asking for their password. The server uses it
 *   just after creating the account (on accepting an invitation or at first-time setup) and on
 *   returning from the identity provider. It is born like any other (`./session-lifecycle`):
 *   pending, it closes the session the cookie brought and becomes current with the account cap
 *   looked after.
 * - `sessionCookie` puts in the response the cookie of a session that already exists, by its token.
 *   The password change uses it, which gives its session a new token inside its transaction (ADR
 *   0112): the library keeps signing the cookie.
 */
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";

export const START_SESSION_PATH = "/mixto/start-session";
export const SESSION_COOKIE_PATH = "/mixto/session-cookie";

export function startSessionEndpoint() {
  return {
    id: "mixto-start-session",
    endpoints: {
      startSession: createAuthEndpoint(
        START_SESSION_PATH,
        {
          method: "POST",
          body: z.object({ userId: z.string() }),
          metadata: { SERVER_ONLY: true },
        },
        async (ctx) => {
          const user = await ctx.context.internalAdapter.findUserById(ctx.body.userId);
          if (!user) throw new APIError("NOT_FOUND", { message: "User not found" });
          const session = await ctx.context.internalAdapter.createSession(user.id);
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ userId: user.id });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}

export function sessionCookieEndpoint() {
  return {
    id: "mixto-session-cookie",
    endpoints: {
      sessionCookie: createAuthEndpoint(
        SESSION_COOKIE_PATH,
        {
          method: "POST",
          body: z.object({ token: z.string().min(1) }),
          metadata: { SERVER_ONLY: true },
        },
        async (ctx) => {
          const found = await ctx.context.internalAdapter.findSession(ctx.body.token);
          if (!found || found.session.expiresAt.getTime() <= Date.now()) {
            throw new APIError("NOT_FOUND", { message: "Session not found" });
          }
          await setSessionCookie(ctx, found);
          return ctx.json({ ok: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
