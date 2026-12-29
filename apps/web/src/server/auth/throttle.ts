/**
 * Limit of sign-in attempts. It is hooked to the library's sign-in with email and password, not to
 * the screen: any way that reaches that sign-in goes through here.
 *
 * Before checking the password the attempt is counted; if it turned out good, the count is deleted.
 * An email that does not exist is counted the same as one that does, so that the block does not
 * give away which emails have an account.
 *
 * The origin address is also counted before: that way a burst of attempts launched at once from the
 * same address does not pass the maximum. The address is charged only with the attempts that ended
 * in "wrong email or password"; any other is discounted at the end.
 *
 * An attempt the full password queue rejected (`PASSWORD_BUSY`, ADR 0133) tried no password: it is
 * discounted from the email too, and stays noted for whoever operates.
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
/** The password queue of the process was full: nothing was compared (ADR 0133). */
export const PASSWORD_BUSY = "PASSWORD_BUSY";

/** Takes the address of whoever asks, or null if the request does not bring one to trust. */
export type AddressResolver = (
  source: Request | Headers,
  options: BetterAuthOptions,
) => string | null;

export interface SignInThrottleOptions {
  db: Database;
  /** Where what the limit rejects or cannot count is noted (ADR 0122). */
  securityLog: SecurityLog;
  /** Whether the installation said from which header the address of whoever asks comes. */
  trackAddress: boolean;
  now?: () => Date;
  /** How the address is taken. By default, the library's rule. Tests change it. */
  resolveAddress?: AddressResolver;
}

/**
 * Key of the email: its fingerprint, so as not to store emails of people who perhaps do not even
 * have an account.
 */
export function emailKey(email: string): string {
  return `e:${createHash("sha256").update(normalizeEmail(email)).digest("hex")}`;
}

export function addressKey(address: string): string {
  return `a:${address}`;
}

/**
 * Key of the proofs of who one is made from an open session (ADR 0117): the session number, not its
 * token. Getting a new token does not reset it, and only whoever has that session can spend it.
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
              // The subject only distributes the log quota; it is not written (it may be the
              // fingerprint of an email).
              securityLog.signInBlocked({ by, until: state.until, subject }, { requestId });
              throw tooManyAttempts(state.until, at);
            };
            const address = addressOf(ctx.request ?? ctx.headers, ctx.context.options);
            // The installation asked to limit by address and this request brings none to trust: the
            // per-address limit does not run. A warning is given so that it does not pass in
            // silence.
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
              // No password got to be tried: the address is not charged.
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
            // The old counts are deleted in passing, so that the table does not grow without end.
            await pruneThrottle(db, new Date(at.getTime() - LONGEST_THROTTLE_WINDOW_MS), at);
          }),
        },
      ],
    },
  };
}
