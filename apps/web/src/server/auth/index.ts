/**
 * Autenticación para el resto de la app. Todo lo que no esté aquí es interno de esta carpeta.
 *
 * - `getSession()` y `requireSession()` dicen quién pide. Leen la base en cada petición.
 * - `getPresentedSession()` trae además el token de la cookie: solo para la cuenta (ADR 0117).
 * - `issueSessionCookie` pone la cookie de una sesión que cambió de token (el cambio de
 *   contraseña, ADR 0112).
 * - `createUserWithPassword`, `startSession` y `revokeUserSessions` son para quien crea o quita
 *   personas (puesta en marcha, invitaciones, miembros).
 * - Para entrar y salir desde una pantalla están las acciones de `./actions`.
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
  createUserWithPassword,
  type NewUser,
  type NewUserInput,
  type PasswordErrorKey,
  passwordErrorKey,
  revokeUserSessions,
} from "./users";

/**
 * La sesión de quien pide con el token que trajo su cookie, o nulo. Dentro de una misma petición la
 * base se consulta una sola vez, aunque se llame desde varios lugares. Es para la cuenta, que
 * comprueba que la sesión siga teniendo ese token (ADR 0117); el resto de la app usa `getSession`,
 * que no lo trae.
 */
export const getPresentedSession: () => Promise<PresentedSession | null> = cache(async () => {
  // Las cabeceras se piden primero: así el marco sabe que la página depende de la petición
  // antes de que haga falta la configuración, que al construir la app todavía no existe.
  const requestHeaders = new Headers(await headers());
  // La cookie sale de `cookies()` y no de la cabecera: si una acción de esta misma petición puso
  // una cookie de sesión nueva (el cambio de contraseña, ADR 0112), el marco la pone al día ahí
  // para lo que se dibuja después de la acción, pero no en la cabecera.
  const cookie = cookieHeader((await cookies()).getAll());
  if (cookie === "") requestHeaders.delete("cookie");
  else requestHeaders.set("cookie", cookie);
  return getAuthService().readSession(requestHeaders);
});

/** La sesión de quien pide, o nulo. Es la misma lectura de `getPresentedSession`, sin el token. */
export async function getSession(): Promise<CurrentSession | null> {
  return (await getPresentedSession())?.current ?? null;
}

/** La sesión de quien pide. Lanza `unauthenticated` si no hay. */
export async function requireSession(): Promise<CurrentSession> {
  const current = await getSession();
  if (!current) throw new AppError("unauthenticated", "Sign in required");
  return current;
}

/**
 * Abre la sesión de una persona recién creada y deja su cookie en la respuesta. Solo funciona
 * donde se pueden escribir cookies: una acción del servidor o una ruta.
 */
export async function startSession(userId: string): Promise<void> {
  const requestHeaders = await headers();
  await getAuthService().startSession(userId, requestHeaders);
}

/**
 * Deja en la respuesta la cookie de una sesión que ya existe, por su token: la del cambio de
 * contraseña, que estrena token (ADR 0112). Solo donde se pueden escribir cookies. Lanza si la
 * sesión ya no existe.
 */
export async function issueSessionCookie(token: string): Promise<void> {
  const requestHeaders = await headers();
  await getAuthService().issueSessionCookie(token, requestHeaders);
}
