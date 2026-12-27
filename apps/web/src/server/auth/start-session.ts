/**
 * Dos rutas de la librería que solo usa el servidor. No tienen ruta pública: no se pueden llamar
 * desde fuera aunque algún día se publiquen las rutas de la librería.
 *
 * - `startSession` abre la sesión de una persona sin pedirle la contraseña. Lo usa el servidor justo
 *   después de crear la cuenta (al aceptar una invitación o en la puesta en marcha) y a la vuelta
 *   del proveedor de identidad. Nace como cualquier otra (`./session-lifecycle`): pendiente, cierra
 *   la sesión que traía la cookie y queda vigente con el tope de la cuenta cuidado.
 * - `sessionCookie` pone en la respuesta la cookie de una sesión que ya existe, por su token. Lo usa
 *   el cambio de contraseña, que le da a su sesión un token nuevo dentro de su transacción
 *   (ADR 0112): la cookie la sigue firmando la librería.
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
