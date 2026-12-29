/**
 * Authentication rules in a single place. The numbers are starting values (see ADR 0007); changing
 * them does not require touching anything else.
 */
import type { ThrottlePolicy } from "@mixto/db";

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

const MINUTE = 60_000;
const DAY = 24 * 60 * 60;

/** Ten failures in a row with the same email block the next attempt for a while. */
export const EMAIL_THROTTLE: ThrottlePolicy = {
  maxFailures: 10,
  windowMs: 15 * MINUTE,
  lockMs: 15 * MINUTE,
};

/**
 * A looser limit by origin address, for whoever tries many different emails. It only runs if the
 * installation says from which header the address comes (CLIENT_IP_HEADER).
 */
export const ADDRESS_THROTTLE: ThrottlePolicy = {
  maxFailures: 30,
  windowMs: 15 * MINUTE,
  lockMs: 15 * MINUTE,
};

/** A link to choose another password serves once and expires after 30 minutes. */
export const PASSWORD_RESET_TTL_MS = 30 * MINUTE;

/**
 * Recovery requests by email: three in a row for the same email hold back the next one for an hour.
 * Every request is counted, whether the account exists or not, so that the brake gives nothing away
 * and so that nobody uses recovery to fill another person's mailbox.
 */
export const RESET_REQUEST_EMAIL_THROTTLE: ThrottlePolicy = {
  maxFailures: 3,
  windowMs: 60 * MINUTE,
  lockMs: 60 * MINUTE,
};

/** Cap by origin address, for whoever asks for the recovery of many different emails. */
export const RESET_REQUEST_ADDRESS_THROTTLE: ThrottlePolicy = {
  maxFailures: 20,
  windowMs: 60 * MINUTE,
  lockMs: 60 * MINUTE,
};

/**
 * Proving who one is from an open session: typing the password to identify again or to change it
 * (ADR 0117). It counts in a key of that session, not in that of the email or of the address: the
 * failures anyone provokes on the sign-in screen do not close this way out for the owner. Ten
 * failures between the two things block both in that session for a while.
 */
export const SESSION_PROOF_THROTTLE: ThrottlePolicy = {
  maxFailures: 10,
  windowMs: 15 * MINUTE,
  lockMs: 15 * MINUTE,
};

/**
 * Windows of the request limit (ADR 0125). They are constants and only the caps are configured: the
 * cleanup of `auth_throttle` cuts at `LONGEST_THROTTLE_WINDOW_MS`, and a configurable window longer
 * than that cut would lose its count before closing.
 */
/** How many times one can return with the same flow cookie: the cookie lives ten minutes. */
export const OIDC_FLOW_WINDOW_MS = 10 * MINUTE;
/** Window of the provider returns that did not end in a sign-in, by address and in total. */
export const OIDC_CALLBACK_WINDOW_MS = 15 * MINUTE;
/**
 * Window of the starts of the sign-in with the provider that did not end in a sign-in, by address
 * (ADR 0133).
 */
export const OIDC_START_WINDOW_MS = 15 * MINUTE;
/** Window of all the connection tests, saved ones or drafts. */
export const CONNECTION_TEST_WINDOW_MS = 60 * MINUTE;
/**
 * The agents' door (ADR 0262): window and cap of the attempts with a key that does not hold, by
 * address. A key is not guessed (32 random bytes): the cap looks after the database and the log.
 */
export const AGENT_KEY_WINDOW_MS = 15 * MINUTE;
export const AGENT_KEY_MAX_FAILURES_PER_ADDRESS = 100;
/** Calls to a tool are counted per minute. */
export const AGENT_CALL_WINDOW_MS = MINUTE;
/** How many times a minute a key can name a tool that does not exist. */
export const AGENT_UNKNOWN_TOOL_PER_MINUTE = 10;

/**
 * Caps of the identity provider return (ADR 0125). It is counted just before the first call to the
 * provider (ADR 0133): what the library rejects before calling spends nothing.
 */
export interface OidcCallbackLimits {
  /** Times a same flow cookie serves, counting good and bad. */
  perFlow: number;
  /** Returns that did not end in a sign-in, by origin address (only with `CLIENT_IP_HEADER`). */
  perAddress: number;
  /** Returns that did not end in a sign-in, from everyone. Greater than `perAddress`. */
  global: number;
}

/**
 * The caps of the sign-in with the provider: those of the return and that of the start (ADR 0133).
 * The start has no cap for everyone: a single source would exhaust one like that and nobody could
 * start signing in.
 */
export interface OidcLimits extends OidcCallbackLimits {
  /**
   * Starts that did not end in a sign-in, by origin address. Without a known address it does not
   * run; with `CLIENT_IP_HEADER` and a request that does not bring it, all of those share a key.
   */
  startPerAddress: number;
}

/**
 * Caps of the connection tests, per window (ADR 0125). Each shared one is greater than what a
 * single person can spend of it: nobody leaves another without their way out.
 */
export interface ConnectionTestLimits {
  /** Every test of a person, of saved connections and of drafts, in all their workspaces. */
  perPerson: number;
  /** Tests of a person against a same saved connection. */
  perPersonAndConnection: number;
  /** Everyone's tests against a same saved connection. Greater than `perPersonAndConnection`. */
  perConnection: number;
  /** A person's drafts, in all their workspaces. */
  draftPerPerson: number;
  /** Drafts of a whole workspace. Greater than `draftPerPerson`. */
  draftPerWorkspace: number;
}

/**
 * The longest window of all the counts of `auth_throttle`. The cleanup of old rows deletes nothing
 * newer than this, so as not to shorten any rule's count.
 */
export const LONGEST_THROTTLE_WINDOW_MS = Math.max(
  EMAIL_THROTTLE.windowMs,
  ADDRESS_THROTTLE.windowMs,
  SESSION_PROOF_THROTTLE.windowMs,
  RESET_REQUEST_EMAIL_THROTTLE.windowMs,
  RESET_REQUEST_ADDRESS_THROTTLE.windowMs,
  OIDC_FLOW_WINDOW_MS,
  OIDC_CALLBACK_WINDOW_MS,
  OIDC_START_WINDOW_MS,
  CONNECTION_TEST_WINDOW_MS,
  AGENT_KEY_WINDOW_MS,
  AGENT_CALL_WINDOW_MS,
);

/** The session lasts seven days without use; with use it renews itself, at most once a day. */
export const SESSION_EXPIRES_IN_SECONDS = 7 * DAY;
export const SESSION_UPDATE_AGE_SECONDS = DAY;

/**
 * Seeing and closing one's own sessions asks that the asking session has identified itself again at
 * most this long ago (SA-15, ADR 0117): with the password on the account or with a new
 * identification at the provider. Signing in does not count. The database measures both ends with
 * its time.
 */
export const REAUTH_WINDOW_MS = 10 * MINUTE;

/** The email is compared and stored without surrounding spaces and in lowercase. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** How long each window of the security log limit lasts (`./security-log`, ADR 0122). */
export const SECURITY_LOG_WINDOW_MS = MINUTE;

/**
 * How many different subjects the limit remembers at once. Past this, the new ones share a single
 * common bucket: memory does not grow with whoever probes.
 */
export const SECURITY_LOG_MAX_SUBJECTS = 10_000;

/** How many lines with detail an event leaves per window, by subject and in total. */
export interface SecurityLogLimit {
  readonly perSubject: number;
  readonly global: number;
}

/**
 * The caps of each event of the security log, per process and per window. Each event has its own: a
 * spray of one does not spend the quota of the others. What goes past the cap is not written one by
 * one: it is counted and comes out in the summary line of the window.
 */
export const SECURITY_LOG_LIMITS = {
  "auth.signed_in": { perSubject: 10, global: 1000 },
  "auth.signed_out": { perSubject: 10, global: 1000 },
  "auth.sign_in_failed": { perSubject: 10, global: 200 },
  "auth.sign_in_blocked": { perSubject: 1, global: 100 },
  // The two that follow came out one per sign-in attempt, without a cap. The notice of an
  // unresolved address shares a single quota; the library has one per message.
  "auth.address_unresolved": { perSubject: 10, global: 10 },
  "auth.library": { perSubject: 10, global: 100 },
  "authz.denied": { perSubject: 10, global: 200 },
  // A write sent from another site. The sender picks the `Origin` header, so there is a single
  // budget: changing it does not open new ones.
  "request.cross_site_rejected": { perSubject: 20, global: 20 },
  // An agent key that does not hold (ADR 0262). It never carries the key.
  "auth.agent_key_rejected": { perSubject: 10, global: 200 },
  // The request limit. The keys of a person, an address or a flow go in one event and the shared
  // ones (the global OIDC one, that of a connection, that of a workspace) in another: a spray of
  // personal keys does not cover the line that says the shared one ran out.
  "request.rate_limited": { perSubject: 1, global: 100 },
  "request.rate_limited_shared": { perSubject: 1, global: 100 },
} as const satisfies Record<string, SecurityLogLimit>;
