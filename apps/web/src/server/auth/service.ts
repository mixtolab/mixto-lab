/**
 * Entrar, salir y leer la sesión, sin depender del marco web: cada función recibe las cabeceras
 * de la petición y devuelve las de la respuesta (las cookies). `./index` las conecta con la app.
 *
 * Al entrar con una contraseña guardada en un formato o con un costo que ya no son los de hoy, se
 * vuelve a transformar con el de hoy, sin que la persona haga nada (ADR 0096). Quien no entra
 * conserva la suya y entra igual.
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
 * La sesión de una petición junto con el token que trajo su cookie. El token no va dentro de
 * `CurrentSession`, que recorre toda la app y puede terminar en una pantalla: lo recibe solo quien
 * tiene que comprobar que la sesión sigue teniendo ese mismo token (`./account`, ADR 0117).
 */
export interface PresentedSession {
  current: CurrentSession;
  /** El token de la cookie de esta petición. No se anota ni se devuelve a nadie. */
  token: string;
}

export type SignInResult =
  | { ok: true; userId: string }
  | { ok: false; reason: "invalid_credentials" }
  | { ok: false; reason: "too_many_attempts"; retryAfterSeconds: number }
  /**
   * La fila de contraseñas del proceso estaba llena (ADR 0133): no se probó nada y no cuenta como
   * intento. Se puede volver a intentar en unos segundos.
   */
  | { ok: false; reason: "rate_limited" };

/** Lo que se le dice a quien falla: lo mismo si el correo no existe o la contraseña no es. */
const INVALID: SignInResult = { ok: false, reason: "invalid_credentials" };

export interface WithHeaders<T> {
  result: T;
  /** Cabeceras para la respuesta. Traen las cookies que hay que poner o quitar. */
  responseHeaders: Headers;
}

const withHeaders = <T>(result: T, headers?: Headers | null): WithHeaders<T> => ({
  result,
  responseHeaders: headers ?? new Headers(),
});

/** El código que trae un error de la librería en su cuerpo, si trae uno. */
function errorCode(error: { body?: unknown }): unknown {
  const body = error.body as { code?: unknown } | undefined;
  return body?.code;
}

/**
 * La contraseña guardada (transformada) de la cuenta con ese correo, o nulo si no tiene. Sirve
 * para saber si cambió entre dos momentos. Con `wait`, si otra petición la está cambiando en
 * este instante, espera a que termine y lee lo que dejó.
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
 * Vuelve a transformar la contraseña de alguien con el costo de hoy. Escribe solo si lo guardado
 * sigue siendo `verified`, lo que se acaba de comprobar: si entretanto cambió (un enlace, la
 * pantalla de cuenta u otra entrada que ya la rehízo), no pisa nada. Si falla, la entrada sigue:
 * lo guardado entra igual y se vuelve a intentar la próxima vez.
 */
async function rehashPassword(
  db: DatabaseExecutor,
  logger: Logger,
  input: { userId: string; verified: string; password: string },
): Promise<void> {
  try {
    // Después de una entrada buena: con la fila llena espera su turno (ADR 0133).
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
 * Tras una entrada, la contraseña guardada no es la que había antes. Si la que se escribió entra
 * también con la de ahora y la sesión sigue viva, no cambió la contraseña: otra entrada la volvió
 * a transformar a la vez. Si no, la sesión no vale.
 */
async function stillValid(
  db: DatabaseExecutor,
  input: { stored: string | null; password: string; token: string },
): Promise<boolean> {
  // Después de una entrada buena: con la fila llena espera su turno (ADR 0133).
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
  /** Donde se anotan entradas, salidas y fallos (ADR 0122). Por defecto, uno propio. */
  securityLog?: SecurityLog;
  /** Cómo se saca la dirección de quien pide, para el registro. Sin esto no se anota ninguna. */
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
   * La cuenta de ese correo, solo para anotar un fallo. Se busca igual exista o no, y un error al
   * buscarla no cambia lo que se le responde a quien intenta.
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

  /** Anota un intento que no entró y devuelve lo que se le dice a quien lo hizo. */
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
   * La sesión de esta petición, leída de la base, con el token que trajo su cookie. Nulo si no hay
   * o ya no vale. Solo lee: no la renueva, porque desde una página no se puede reescribir la cookie.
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
      // Una contraseña más larga que el máximo no puede ser la de nadie; igual cuenta como
      // intento, para que no sirva de atajo.
      const password = input.password.slice(0, PASSWORD_MAX_LENGTH + 1);
      try {
        const before = await storedPassword(db, email);
        const { headers, response } = await auth.api.signInEmail({
          body: { email, password },
          headers: requestHeaders,
          returnHeaders: true,
        });
        // Comprobar una contraseña tarda. Si en ese rato la contraseña cambió (alguien usó un
        // enlace de recuperación), esta entrada se hizo con la de antes y su sesión nació
        // después de que el cambio cerrara todas las demás: no vale. Quien cambia la contraseña
        // toca primero la fila de la cuenta y después borra las sesiones, así que aquí o la
        // sesión ya fue borrada, o esta lectura espera al cambio y ve la contraseña nueva.
        // Lo guardado también cambia cuando otra entrada lo rehízo con el costo de hoy: ahí la
        // contraseña es la misma y la sesión vale (`stillValid`).
        // Para entonces la sesión ya quedó vigente (`./session-lifecycle`): la librería la activa
        // antes de responder. Si un cambio de contraseña la cerró antes, la librería responde 401
        // y aquí es una entrada que no vale.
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
     * Cierra la sesión de esta petición: borra su fila y quita la cookie. Si la fila no se pudo
     * borrar, lanza y no devuelve ninguna cookie vencida (ADR 0245).
     */
    async signOut(requestHeaders: Headers): Promise<WithHeaders<void>> {
      // Quién sale se lee antes de borrar la sesión. Si no se puede leer, igual se sale.
      const current = await readSession(requestHeaders).catch(() => null);
      const { headers } = await auth.api.signOut({ headers: requestHeaders, returnHeaders: true });
      // Sin sesión no hay nada que cerrar: no es una salida. Llegar aquí es que la fila se borró.
      if (current) {
        securityLog.signedOut({ userId: current.current.user.id }, requestInfo(requestHeaders));
      }
      return withHeaders(undefined, headers);
    },

    /** La sesión de esta petición (`readSession`), sin el token. Nulo si no hay o ya no vale. */
    async getSession(requestHeaders: Headers): Promise<CurrentSession | null> {
      return (await readSession(requestHeaders))?.current ?? null;
    },

    /**
     * La sesión de esta petición con el token de su cookie. Es para lo que pide haber vuelto a
     * identificarse (ADR 0117): ver y cerrar sesiones y la propia marca comprueban que la sesión
     * siga teniendo ese token, y no solo ese número.
     */
    readSession,

    /**
     * Renueva la sesión si ya pasó un día desde la última vez: corre su vencimiento en la base
     * y devuelve la cookie nueva. Si no toca renovar, o no hay sesión, no devuelve cookies.
     */
    async refreshSession(requestHeaders: Headers): Promise<WithHeaders<void>> {
      const { headers } = await auth.api.getSession({
        headers: requestHeaders,
        returnHeaders: true,
      });
      return withHeaders(undefined, headers);
    },

    /**
     * Abre la sesión de una persona sin pedirle la contraseña: recién creada, o de vuelta del
     * proveedor de identidad. Como toda entrada, la sesión que traía la cookie deja de valer.
     *
     * Si otra cosa cierra las sesiones de la persona justo mientras esta nace (un cambio de
     * contraseña, quien administra sus sesiones), la nueva no llega a quedar vigente: no devuelve
     * cookies, como si se hubiera abierto y cerrado en el acto. Quien llama sigue igual y la persona
     * llega a la pantalla de entrada.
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
     * Devuelve la cookie de una sesión que ya existe, por su token, firmada por la librería. La
     * usa el cambio de contraseña después de darle a su sesión un token nuevo (ADR 0112). Lanza si
     * la sesión ya no existe.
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
