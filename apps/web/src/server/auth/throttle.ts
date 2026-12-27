/**
 * Límite de intentos de entrada. Va enganchado a la entrada con correo y contraseña de la
 * librería, no a la pantalla: cualquier camino que llegue a esa entrada pasa por aquí.
 *
 * Antes de comprobar la contraseña se cuenta el intento; si resultó bueno, la cuenta se borra.
 * Un correo que no existe se cuenta igual que uno que existe, para que el bloqueo no delate
 * qué correos tienen cuenta.
 *
 * La dirección de origen también se cuenta antes: así una ráfaga de intentos lanzados a la vez
 * desde la misma dirección no pasa del máximo. A la dirección solo se le cargan los intentos
 * que terminaron en "correo o contraseña incorrectos"; cualquier otro se descuenta al terminar.
 *
 * Un intento que la fila de contraseñas llena rechazó (`PASSWORD_BUSY`, ADR 0133) no probó ninguna
 * contraseña: se le descuenta también al correo, y queda anotado para quien opera.
 */
import { createHash } from "node:crypto";
import {
  clearAttempts,
  countAttempt,
  type Database,
  pruneThrottle,
  releaseAttempt,
  type ThrottleState,
} from "@mixto/db";
import type { BetterAuthOptions, BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getIP, isAPIError } from "better-auth/api";
import {
  ADDRESS_THROTTLE,
  EMAIL_THROTTLE,
  LONGEST_THROTTLE_WINDOW_MS,
  normalizeEmail,
} from "./policy";
import type { SecurityLog } from "./security-log";

export const SIGN_IN_ENDPOINT = "/sign-in/email";
export const TOO_MANY_ATTEMPTS = "TOO_MANY_ATTEMPTS";
/** La fila de contraseñas del proceso estaba llena: no se comparó nada (ADR 0133). */
export const PASSWORD_BUSY = "PASSWORD_BUSY";

/** Saca la dirección de quien pide, o nulo si la petición no trae una en la que confiar. */
export type AddressResolver = (
  source: Request | Headers,
  options: BetterAuthOptions,
) => string | null;

export interface SignInThrottleOptions {
  db: Database;
  /** Donde se anota lo que el límite rechaza o no puede contar (ADR 0122). */
  securityLog: SecurityLog;
  /** Si la instalación dijo de qué cabecera sale la dirección de quien pide. */
  trackAddress: boolean;
  now?: () => Date;
  /** Cómo se saca la dirección. Por defecto, la regla de la librería. Las pruebas la cambian. */
  resolveAddress?: AddressResolver;
}

/** Clave del correo: su huella, para no guardar correos de gente que quizá ni tiene cuenta. */
export function emailKey(email: string): string {
  return `e:${createHash("sha256").update(normalizeEmail(email)).digest("hex")}`;
}

export function addressKey(address: string): string {
  return `a:${address}`;
}

/**
 * Clave de las pruebas de quién se es hechas desde una sesión abierta (ADR 0117): el número de la
 * sesión, no su token. Estrenar token no la reinicia, y solo quien tiene esa sesión la puede gastar.
 */
export function sessionProofKey(sessionId: string): string {
  return `r:${sessionId}`;
}

function tooManyAttempts(until: Date, now: Date): APIError {
  const retryAfterSeconds = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
  return new APIError(
    "TOO_MANY_REQUESTS",
    { code: TOO_MANY_ATTEMPTS, message: "Too many failed sign-in attempts", retryAfterSeconds },
    { "retry-after": String(retryAfterSeconds) },
  );
}

export function signInThrottle(options: SignInThrottleOptions): BetterAuthPlugin {
  const { db, securityLog, trackAddress } = options;
  const now = options.now ?? (() => new Date());
  const resolveAddress = options.resolveAddress ?? getIP;

  const emailOf = (body: unknown): string | null => {
    const email = (body as { email?: unknown } | null | undefined)?.email;
    return typeof email === "string" && email.trim() !== "" ? email : null;
  };
  const addressOf = (
    source: Request | Headers | undefined,
    libraryOptions: BetterAuthOptions,
  ): string | null => (trackAddress && source ? resolveAddress(source, libraryOptions) : null);

  return {
    id: "mixto-sign-in-throttle",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === SIGN_IN_ENDPOINT,
          handler: createAuthMiddleware(async (ctx) => {
            const at = now();
            const requestId = ctx.headers?.get("x-request-id") ?? undefined;
            const reject = (state: ThrottleState, by: "email" | "address", subject: string) => {
              if (!state.blocked) return;
              // El sujeto solo reparte el cupo del registro; no se escribe (puede ser la huella
              // de un correo).
              securityLog.signInBlocked({ by, until: state.until, subject }, { requestId });
              throw tooManyAttempts(state.until, at);
            };
            const address = addressOf(ctx.request ?? ctx.headers, ctx.context.options);
            // La instalación pidió limitar por dirección y esta petición no trae ninguna en la
            // que confiar: el límite por dirección no corre. Se avisa para que no pase callado.
            if (trackAddress && !address) securityLog.addressUnresolved({ requestId });
            if (address) {
              reject(
                await countAttempt(db, addressKey(address), ADDRESS_THROTTLE, at),
                "address",
                address,
              );
            }
            const email = emailOf(ctx.body);
            if (!email) return;
            const state = await countAttempt(db, emailKey(email), EMAIL_THROTTLE, at);
            if (state.blocked && address) {
              // No se llegó a probar ninguna contraseña: a la dirección no se le carga.
              await releaseAttempt(db, addressKey(address), ADDRESS_THROTTLE);
            }
            reject(state, "email", emailKey(email));
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === SIGN_IN_ENDPOINT,
          handler: createAuthMiddleware(async (ctx) => {
            const at = now();
            const returned = ctx.context.returned;
            const failed = isAPIError(returned);
            if (!(failed && returned.statusCode === 401)) {
              const address = addressOf(ctx.request ?? ctx.headers, ctx.context.options);
              if (address) await releaseAttempt(db, addressKey(address), ADDRESS_THROTTLE);
            }
            if (
              failed &&
              (returned.body as { code?: unknown } | undefined)?.code === PASSWORD_BUSY
            ) {
              const requestId = ctx.headers?.get("x-request-id") ?? undefined;
              securityLog.signInBlocked({ by: "queue", subject: "all" }, { requestId });
              const email = emailOf(ctx.body);
              if (email) await releaseAttempt(db, emailKey(email), EMAIL_THROTTLE);
            }
            if (failed) return;
            const email = emailOf(ctx.body);
            if (email) await clearAttempts(db, emailKey(email));
            // De paso se borran las cuentas viejas, para que la tabla no crezca sin fin.
            await pruneThrottle(db, new Date(at.getTime() - LONGEST_THROTTLE_WINDOW_MS), at);
          }),
        },
      ],
    },
  };
}
