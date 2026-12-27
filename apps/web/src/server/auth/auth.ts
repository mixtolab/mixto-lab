/**
 * La librería de autenticación, configurada para Mixto Lab. Es el único archivo que la arma; el
 * resto de la app usa lo que exporta `./index`.
 *
 * - Solo correo y contraseña. El registro abierto está apagado: las cuentas nacen por
 *   invitación o en la puesta en marcha, con `createUserWithPassword`.
 * - La sesión vive en la base y se lee en cada petición (sin copia en la cookie): borrar la
 *   fila corta el acceso de inmediato.
 * - No se publican las rutas de la librería. Se entra y se sale por acciones del servidor.
 * - La contraseña se transforma y se compara con `./password-hash` (ADR 0096), no con lo que la
 *   librería trae: el costo y el formato son de Mixto Lab.
 * - Cómo nace la sesión, su vida máxima y el tope por cuenta están en `./session-lifecycle`
 *   (ADR 0112).
 */
import { type AppConfig, type Logger, uuidv7 } from "@mixto/core";
import { account, type Database, session, user, verification } from "@mixto/db";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { nextCookies } from "better-auth/next-js";
import { cookieName } from "../../lib/cookie-names";
import { hashPassword, PasswordQueueFull, verifyPassword } from "./password-hash";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  SESSION_EXPIRES_IN_SECONDS,
  SESSION_UPDATE_AGE_SECONDS,
} from "./policy";
import { createSecurityLog, type SecurityLog } from "./security-log";
import { type SessionLimitsConfig, sessionLifecycle, sessionLimitsFrom } from "./session-lifecycle";
import { sessionCookieEndpoint, startSessionEndpoint } from "./start-session";
import { type AddressResolver, PASSWORD_BUSY, signInThrottle } from "./throttle";

/**
 * Lo que la autenticación lee de la configuración. La vida máxima y el tope de sesiones, si no
 * vienen, toman el valor de fábrica, el mismo que pone `loadConfig`.
 */
export type AuthConfig = Pick<
  AppConfig,
  "APP_URL" | "AUTH_SECRET" | "CLIENT_IP_HEADER" | "TRUSTED_PROXIES"
> &
  SessionLimitsConfig;

export interface AuthDeps {
  db: Database;
  config: AuthConfig;
  logger: Logger;
  /** Reloj del límite de intentos. Las pruebas lo adelantan. */
  now?: () => Date;
  /** Cómo se saca la dirección de quien pide. Las pruebas lo cambian. */
  resolveAddress?: AddressResolver;
  /** El registro de seguridad. Por defecto, uno propio de esta instancia (ADR 0122). */
  securityLog?: SecurityLog;
}

/**
 * De dónde sale la dirección de quien pide. Sin cabecera configurada no se anota ninguna:
 * cualquiera podría inventarla.
 */
export function addressSettings(config: Pick<AppConfig, "CLIENT_IP_HEADER" | "TRUSTED_PROXIES">) {
  return config.CLIENT_IP_HEADER
    ? { ipAddressHeaders: [config.CLIENT_IP_HEADER], trustedProxies: config.TRUSTED_PROXIES }
    : { disableIpTracking: true };
}

/**
 * Corre la transformación o la comparación de una entrada. Con la fila de contraseñas llena
 * (`PasswordQueueFull`, ADR 0133) la entrada responde 429 en el acto, sin transformar nada: con el
 * correo que no existe (`hash`) y con el que existe (`verify`) igual, para que la fila llena no diga
 * qué correos tienen cuenta. El límite de intentos lo descuenta (`./throttle`).
 */
async function entryTurn<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PasswordQueueFull) {
      throw new APIError("TOO_MANY_REQUESTS", {
        code: PASSWORD_BUSY,
        message: "Too many sign-ins at once, try again in a few seconds",
      });
    }
    throw error;
  }
}

export const COOKIE_PREFIX = "mixto";
/** Nombre de la cookie de sesión, sin el prefijo que el navegador exige cuando va por https. */
export const SESSION_COOKIE = `${COOKIE_PREFIX}.session_token=`;

/**
 * Nombre completo de la cookie de sesión. Por https lleva `__Host-`: el navegador la acepta solo
 * con `Secure`, en la ruta raíz y sin dominio, así que otro subdominio no puede plantar una
 * (ADR 0058).
 */
export function sessionCookieName(secure: boolean): string {
  return cookieName(`${COOKIE_PREFIX}.session_token`, secure);
}

/**
 * Las cookies que la librería puede escribir o borrar. Hoy solo escribe la de sesión, pero al
 * salir borra también las demás: todas llevan el mismo prefijo y `Secure` por https.
 */
const LIBRARY_COOKIES = ["session_token", "session_data", "dont_remember", "account_data"];

function libraryCookieNames(secure: boolean): Record<string, { name: string }> {
  return Object.fromEntries(
    LIBRARY_COOKIES.map((cookie) => [
      cookie,
      { name: cookieName(`${COOKIE_PREFIX}.${cookie}`, secure) },
    ]),
  );
}

const LIBRARY_LEVELS = ["debug", "info", "warn", "error"] as const;

export function createAuth({ db, config, logger, now, resolveAddress, securityLog }: AuthDeps) {
  const addressHeader = config.CLIENT_IP_HEADER;
  const secure = /^https:/i.test(config.APP_URL);
  // Uno solo para el límite de intentos y para lo que escribe la librería: comparten ventanas.
  const security = securityLog ?? createSecurityLog({ logger, ...(now ? { now } : {}) });
  return betterAuth({
    baseURL: config.APP_URL,
    secret: config.AUTH_SECRET,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user, session, account, verification },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      // También cuando el correo no existe: ahí la librería transforma la contraseña igual, para
      // tardar lo mismo, y con esto paga el costo de hoy.
      password: {
        hash: (password) => entryTurn(() => hashPassword(password)),
        verify: ({ hash, password }) => entryTurn(() => verifyPassword(hash, password)),
      },
    },
    session: {
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      cookieCache: { enabled: false },
    },
    user: {
      additionalFields: { locale: { type: "string", required: false, input: false } },
    },
    advanced: {
      cookiePrefix: COOKIE_PREFIX,
      // Con cookies seguras, la librería antepone `__Secure-` al nombre y no deja elegir otro
      // prefijo. Por eso se le apaga y el nombre (con `__Host-`) y `Secure` se ponen aquí. El
      // resto de los atributos queda como lo pone ella: `HttpOnly`, `SameSite=Lax`, `Path=/` y
      // sin dominio, que es lo que `__Host-` exige (ADR 0058).
      useSecureCookies: false,
      defaultCookieAttributes: { secure },
      cookies: libraryCookieNames(secure),
      database: { generateId: () => uuidv7() },
      ipAddress: addressSettings(config),
    },
    telemetry: { enabled: false },
    logger: {
      log(level, message, ...details) {
        const known = LIBRARY_LEVELS.find((l) => l === level) ?? "info";
        // Con tope por mensaje: la librería escribe una línea por cada intento fallido (ADR 0122).
        security.library(known, message, details);
      },
    },
    plugins: [
      signInThrottle({
        db,
        securityLog: security,
        trackAddress: addressHeader !== undefined,
        ...(now ? { now } : {}),
        ...(resolveAddress ? { resolveAddress } : {}),
      }),
      startSessionEndpoint(),
      sessionCookieEndpoint(),
      sessionLifecycle({ db, logger, limits: sessionLimitsFrom(config) }),
      // Tiene que ir al final: pasa las cookies de la librería a la respuesta de la app.
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
