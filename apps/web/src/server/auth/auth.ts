/**
 * The authentication library, configured for Mixto Lab. It is the only file that builds it; the
 * rest of the app uses what `./index` exports.
 *
 * - Only email and password. Open registration is off: accounts are born by invitation or at
 *   first-time setup, with `createUserWithPassword`.
 * - The session lives in the database and is read on each request (without a copy in the cookie):
 *   deleting the row cuts access immediately.
 * - The library routes are not published. Signing in and out is done through server actions.
 * - The password is transformed and compared with `./password-hash` (ADR 0096), not with what the
 *   library brings: the cost and the format are Mixto Lab's.
 * - How the session is born, its maximum lifetime and the per-account cap are in
 *   `./session-lifecycle` (ADR 0112).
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
 * What authentication reads from the configuration. The maximum lifetime and the session cap, if
 * they do not come, take the factory value, the same one `loadConfig` sets.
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
  /** Clock of the attempt limit. Tests move it forward. */
  now?: () => Date;
  /** How the address of whoever asks is taken. Tests change it. */
  resolveAddress?: AddressResolver;
  /** The security log. By default, one of its own for this instance (ADR 0122). */
  securityLog?: SecurityLog;
}

/**
 * Where the address of whoever asks comes from. Without a configured header none is noted: anyone
 * could make it up.
 */
export function addressSettings(config: Pick<AppConfig, "CLIENT_IP_HEADER" | "TRUSTED_PROXIES">) {
  return config.CLIENT_IP_HEADER
    ? { ipAddressHeaders: [config.CLIENT_IP_HEADER], trustedProxies: config.TRUSTED_PROXIES }
    : { disableIpTracking: true };
}

/**
 * Runs the transformation or the comparison of a sign-in. With the password queue full
 * (`PasswordQueueFull`, ADR 0133) the sign-in answers 429 right away, without transforming anything:
 * with the email that does not exist (`hash`) and with the one that exists (`verify`) the same, so
 * that the full queue does not say which emails have an account. The attempt limit discounts it
 * (`./throttle`).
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
/** Name of the session cookie, without the prefix the browser demands when it goes over https. */
export const SESSION_COOKIE = `${COOKIE_PREFIX}.session_token=`;

/**
 * Full name of the session cookie. Over https it carries `__Host-`: the browser accepts it only
 * with `Secure`, on the root path and without a domain, so another subdomain cannot plant one (ADR
 * 0058).
 */
export function sessionCookieName(secure: boolean): string {
  return cookieName(`${COOKIE_PREFIX}.session_token`, secure);
}

/**
 * The cookies the library may write or delete. Today it only writes the session one, but on signing
 * out it also deletes the others: all carry the same prefix and `Secure` over https.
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
  // A single one for the attempt limit and for what the library writes: they share windows.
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
      // Also when the email does not exist: there the library transforms the password anyway, to
      // take the same time, and with this it pays today's cost.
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
      // With secure cookies, the library puts `__Secure-` before the name and does not let another
      // prefix be chosen. That is why it is turned off and the name (with `__Host-`) and `Secure`
      // are set here. The rest of the attributes stay as it sets them: `HttpOnly`, `SameSite=Lax`,
      // `Path=/` and without a domain, which is what `__Host-` demands (ADR 0058).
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
        // With a cap per message: the library writes a line for each failed attempt (ADR 0122).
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
      // It has to go at the end: it passes the library cookies to the app response.
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
