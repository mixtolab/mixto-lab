/**
 * Sign-in with an identity provider (OIDC). A certified library handles the protocol; here is what
 * is Mixto Lab's: what is asked of the provider, what is believed from it and which person of the
 * app whoever arrives corresponds to.
 *
 * - Code flow with PKCE, `state` and `nonce`. The flow data travels sealed in a ten-minute cookie,
 *   tied to the browser that started it.
 * - Everything from the provider is checked: signature, issuer, audience, expiry and `nonce`.
 * - Someone's identity is the pair of issuer and `sub`. The email only serves the first time, to
 *   find the account, and only if the provider declares it verified.
 * - No accounts are created: whoever has no account with that email does not get in.
 * - The provider tokens are not kept: they are not needed to sign in.
 * - Identifying again from the account (SA-15, ADR 0117) is a flow apart: it asks the provider for
 *   a new identification (`prompt=login`, `max_age=0`), demands that the token prove it
 *   (`auth_time`) and does not open another session: it marks the one that asked for it and gives
 *   it a new token.
 * - There can be several providers (ADR 0383), each with its own copy of this. A flow belongs to the
 *   one that started it and returns only to it. What Google and Apple do their own way is in
 *   `./provider-kinds`.
 *
 * This file does not depend on the web framework: it receives and returns texts. Cookies and
 * redirects are set by the route and the actions that use it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  type AppConfig,
  brandErrorClass,
  hasErrorBrand,
  type Logger,
  type SecretBox,
} from "@mixto/core";
import { account, type Database, user } from "@mixto/db";
import { and, eq } from "drizzle-orm";
import * as client from "openid-client";
import { hasLocalPassword, markIdentified } from "./account";
import { ACCOUNT_PATH, safeReturnPath } from "./paths";
import { normalizeEmail, type OidcLimits, REAUTH_WINDOW_MS } from "./policy";
import { OIDC_CALLBACK_PATH, waysOf } from "./provider-kinds";
import {
  type Admission,
  addressForLimit,
  admit,
  oidcCallbackRules,
  oidcStartRule,
  refundOidcStart,
} from "./rate-limit";
import type { RequestInfo, SecurityLog } from "./security-log";
import type { AuthService, SignInResult, WithHeaders } from "./service";
import { CREDENTIAL_PROVIDER, OIDC_PROVIDER_PREFIX } from "./users";

export { OIDC_CALLBACK_PATH } from "./provider-kinds";

/** The provider of the server's variables (`OIDC_*`). A flow that does not say whose it is, is its. */
export const SERVER_PROVIDER = "server";
/** How long a started flow lasts, and how long the password to link is waited for. */
export const OIDC_FLOW_TTL_MS = 10 * 60_000;
/** How often the provider description is read again. */
const DISCOVERY_TTL_MS = 60 * 60_000;

/**
 * The brand of an `OidcRateLimitedError`, the same in every copy of this module (see `AppError`).
 */
const RATE_LIMITED_BRAND = Symbol.for("mixto.auth.OidcRateLimitedError");

/**
 * The limit did not let the sign-in start (ADR 0133): this address has too many starts that did not
 * end in a sign-in. The provider was not talked to and no cookie was left.
 *
 * It is recognized by its brand and not by the identity of the class. There is one flow per process
 * and it is built by the copy of this module that first asks for it (almost always that of the
 * sign-in screen), but whoever catches the rejection is the start route, which brings its own copy.
 * Without the brand, the route would take it for "the provider does not respond": another notice
 * for the person and an error in the log.
 */
export class OidcRateLimitedError extends Error {
  /**
   * `instanceof OidcRateLimitedError` looks at the brand, so it holds between copies of the module. The
   * class has no children: a child would inherit this same question and would have to declare its own
   * brand.
   */
  static override [Symbol.hasInstance](value: unknown): boolean {
    return hasErrorBrand(value, RATE_LIMITED_BRAND);
  }

  constructor(readonly retryAfterSeconds: number) {
    super("too many unfinished sign-in starts from this address");
    this.name = "OidcRateLimitedError";
  }
}

brandErrorClass(OidcRateLimitedError.prototype, RATE_LIMITED_BRAND);

/**
 * The limit did not let the provider be reached. The call that was about to go out throws it, from
 * inside.
 */
class ProviderCallRefused extends Error {
  constructor() {
    super("the rate limit refused the call to the provider");
    this.name = "ProviderCallRefused";
  }
}

/**
 * What a return has to pass before its first call to the provider (ADR 0133). It counts the return a
 * single time, even if the library makes several calls (exchange, keys, person data).
 */
interface ProviderGate {
  pass(): Promise<void>;
}

/**
 * The return in course, for the call that goes out from inside the library. Each return runs inside
 * its own (`run`), so two returns at once are never confused.
 */
const providerCalls = new AsyncLocalStorage<ProviderGate>();

/** How the provider is reached. One whose address was written in the app goes through the guarded network. */
export type ProviderFetch = (url: string, init?: RequestInit) => Promise<Response>;

const plainFetch: ProviderFetch = (url, init) => fetch(url, init);

/** What the library asks for, in the shape `fetch` takes. */
export function libraryFetch(reach: ProviderFetch): client.CustomFetch {
  return (url, { body, ...rest }) => {
    if (body === undefined) return reach(url, rest);
    // The bytes are copied to a `Uint8Array` of their own: it is the type `fetch` declares it
    // accepts.
    return reach(url, { ...rest, body: body instanceof Uint8Array ? new Uint8Array(body) : body });
  };
}

/**
 * Every call to the provider the library makes with the description already read (code exchange,
 * keys, person data) goes through here: inside a return, it is counted first. What the library
 * rejects before (a `state` or an `iss` that do not match, an error the return brings) never gets
 * here and spends nothing. Reading the description does not go through here: it has its own cache.
 */
function gatedFetch(reach: ProviderFetch): client.CustomFetch {
  const ask = libraryFetch(reach);
  return async (url, options) => {
    await providerCalls.getStore()?.pass();
    return ask(url, options);
  };
}
export const PROVIDER_TIMEOUT_SECONDS = 10;
const SUB_MAX_LENGTH = 255;

const FLOW_CONTEXT = "oidc-flow";
const LINK_CONTEXT = "oidc-link";

export interface OidcSettings {
  issuer: string;
  clientId: string;
  /** A function when it is made each time (Apple: `./apple-secret`). */
  clientSecret: string | (() => string);
  /** Name for the sign-in button, if the installation set one. */
  name: string | null;
  scopes: string;
}

export type OidcConfig = Pick<
  AppConfig,
  "OIDC_ISSUER" | "OIDC_CLIENT_ID" | "OIDC_CLIENT_SECRET" | "OIDC_NAME" | "OIDC_SCOPES"
>;

/** The provider data, or null if the installation did not configure one. */
export function oidcSettingsFrom(config: OidcConfig): OidcSettings | null {
  const {
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: clientId,
    OIDC_CLIENT_SECRET: clientSecret,
  } = config;
  if (!issuer || !clientId || !clientSecret) return null;
  return {
    issuer,
    clientId,
    clientSecret,
    name: config.OIDC_NAME ?? null,
    scopes: config.OIDC_SCOPES,
  };
}

/**
 * Name the linked account is saved with. It carries the issuer: if the installation changes
 * provider, a `sub` of the new one is not confused with the same `sub` of the earlier one.
 */
export function oidcProviderId(issuer: string): string {
  return `${OIDC_PROVIDER_PREFIX}${issuer}`;
}

/** Why they were not let in. It comes out in the log; the person is told less. */
export type OidcRejection =
  /** There is no started flow in this browser, it expired or it does not match the response. */
  | "flow_invalid"
  /** The provider returned an error, for example because the person cancelled. */
  | "provider_denied"
  /** The provider could not be talked to or its response did not pass the checks. */
  | "provider_error"
  /** The provider did not deliver an email. */
  | "no_email"
  /**
   * The email carries a letter which, in lowercase, is confused with another: it is no use for
   * linking.
   */
  | "email_ambiguous"
  /** The provider does not declare the email verified. */
  | "email_unverified"
  /** There is no account with that email. */
  | "no_account"
  /**
   * The account already has another identity of this same provider linked and has no password with
   * which to confirm it is the same person.
   */
  | "identity_conflict"
  /**
   * On identifying again: the provider answered for an identity that is not the one linked to
   * whoever asked (another person, or an unlinked identity).
   */
  | "reauth_other_person"
  /**
   * On identifying again: the token does not prove a new identification (without `auth_time`, or
   * with an `auth_time` later than its own issuance).
   */
  | "reauth_unproven"
  /** On identifying again: the provider says the person identified themselves too long ago. */
  | "reauth_stale"
  /**
   * On identifying again: the session that asked for it is no longer that of this browser, or no
   * longer exists.
   */
  | "reauth_session_changed"
  /**
   * The limit of returns (ADR 0125) did not let the provider be reached: this flow cookie, this
   * address or all the returns together passed their cap. The return made no call.
   */
  | "rate_limited";

/** What a flow is for when it is not to sign in nor to identify again (ADR 0383). */
export type FlowPurpose =
  /** To add to the account of this session another way of signing in. */
  | { kind: "connect"; userId: string; sessionId: string }
  /** To accept an invitation without creating a password. */
  | { kind: "invite"; token: string }
  /** To create the first account of the installation. */
  | { kind: "setup" };

/** Whoever the provider says it is, for what is done with them outside here. */
export interface ProviderIdentity {
  /** Under what name it is linked: it carries the issuer. */
  providerId: string;
  sub: string;
  /** Null also when it is no use for comparing. */
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

export type OidcOutcome =
  /** Gets in. `linked` says whether the account was linked in this step. */
  | { kind: "signed_in"; userId: string; next: string; linked: boolean }
  /**
   * There is an account with that email, but it still has to be checked that whoever arrives is its
   * owner: the app never checked that email, or the account already has another identity of this
   * provider. Before linking the password is asked for, a single time.
   */
  | { kind: "confirm_password"; linkCookie: string; next: string }
  /**
   * Identified again: the provider proved a new identification of the same person, `ageSeconds` ago
   * by its own clock. The session still has to be marked (`reidentify`).
   */
  | { kind: "reidentified"; userId: string; sessionId: string; ageSeconds: number; next: string }
  /** The flow had another purpose: whoever asked for it does it with this identity. */
  | { kind: "identified"; purpose: FlowPurpose; identity: ProviderIdentity; next: string }
  /**
   * `reauth` says the flow was to identify again: `next` is the screen that asked for it. The same
   * with `purpose`. `email` is that of whoever has no account, to be able to say with which one
   * they arrived; it is not for the log.
   */
  | {
      kind: "rejected";
      reason: OidcRejection;
      next: string;
      reauth?: true;
      purpose?: FlowPurpose["kind"];
      email?: string;
    };

export interface PendingLink {
  email: string;
  next: string;
}

export type ConfirmLinkResult =
  | { ok: true; userId: string; next: string }
  | { ok: false; reason: "expired" }
  | Exclude<SignInResult, { ok: true }>;

/** Who started a flow to identify again: the person and the session that will be marked. */
export interface ReauthRequest {
  userId: string;
  sessionId: string;
  /**
   * The screen that asked for it, to go back to it (ADR 0317). Without it, the account. It only
   * counts on starting: it goes sealed as the `next` of the flow.
   */
  returnTo?: string;
}

/** Where the start of a flow was counted, to discount it if it ends in a sign-in (ADR 0133). */
interface FlowStart {
  /** The address it was counted with (or the shared one of those that bring none). */
  address: string;
  /** The start of the window it was counted in, in milliseconds. */
  windowStartedAt: number;
}

interface FlowState {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  exp: number;
  /**
   * Only if the start was counted by address. It goes sealed with the rest. A cookie without this
   * field (from before this change, or from an installation without an address) discounts nothing.
   */
  start?: FlowStart;
  /**
   * Only in a flow to identify again. It goes sealed with the rest: it cannot be added or changed
   * from the browser. A cookie without this field is always a normal sign-in.
   */
  reauth?: ReauthRequest;
  /** Who started it. Without this, the provider of the server's variables. */
  provider?: string;
  /** Like `reauth`, only in a flow with another purpose. */
  purpose?: FlowPurpose;
}

interface LinkState {
  providerId: string;
  sub: string;
  userId: string;
  email: string;
  next: string;
  exp: number;
}

export interface OidcDeps {
  db: Database;
  settings: OidcSettings;
  /** Which of the providers of the installation this is. Without it, `SERVER_PROVIDER`. */
  id?: string;
  /** Where it returns the person. Without it, the address of always. */
  callbackPath?: string;
  /** How it is reached. Without it, straight. */
  reach?: ProviderFetch;
  appUrl: string;
  /** Seals the pass data that travels in cookies. See `./flow-box`. */
  flowBox: SecretBox;
  logger: Logger;
  /**
   * Caps of the provider return (ADR 0125) and of the start (ADR 0133). Mandatory: forgetting them
   * would be to be left without a limit. No return reaches the provider without being counted
   * first.
   */
  limits: OidcLimits;
  /**
   * Whether the installation said from which header the address comes (`CLIENT_IP_HEADER`). With
   * that, a request that does not bring it is counted on a shared key, instead of being left
   * without a limit.
   */
  trackAddress: boolean;
  /** How long a failure to read the provider description is kept, in milliseconds. */
  discoveryRetryMs: number;
  /** Where what the limit rejects is noted (ADR 0122). */
  securityLog: SecurityLog;
  now?: () => Date;
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function isReauthRequest(value: unknown): value is ReauthRequest {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return isText(v.userId) && isText(v.sessionId);
}

function isFlowStart(value: unknown): value is FlowStart {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return isText(v.address) && Number.isFinite(v.windowStartedAt);
}

function isFlowPurpose(value: unknown): value is FlowPurpose {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.kind === "connect") return isText(v.userId) && isText(v.sessionId);
  return v.kind === "invite" ? isText(v.token) : v.kind === "setup";
}

function isFlowState(value: unknown): value is FlowState {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    isText(v.state) &&
    isText(v.nonce) &&
    isText(v.verifier) &&
    isText(v.next) &&
    typeof v.exp === "number" &&
    (v.reauth === undefined || isReauthRequest(v.reauth)) &&
    (v.provider === undefined || isText(v.provider)) &&
    (v.purpose === undefined || isFlowPurpose(v.purpose)) &&
    (v.start === undefined || isFlowStart(v.start))
  );
}

/** The most that may have passed since the person identified themselves at the provider. */
const REAUTH_MAX_AGE_SECONDS = REAUTH_WINDOW_MS / 1000;

/**
 * How long before issuing the token the person identified themselves, according to the token
 * itself: `iat` minus `auth_time`, two times from the same clock, the provider's. A provider time
 * is never compared with that of the app or of the database. That the token is from now does not
 * come from any time: it carries the `nonce` of this flow, which was born at most
 * `OIDC_FLOW_TTL_MS` ago.
 *
 * Null if the token does not prove it: without `auth_time` (the standard demands it when `max_age`
 * was asked for), without `iat`, or with an `auth_time` later than the issuance.
 */
export function identificationAge(claims: { auth_time?: unknown; iat?: unknown }): number | null {
  const { auth_time: authTime, iat } = claims;
  if (typeof authTime !== "number" || !Number.isFinite(authTime)) return null;
  if (typeof iat !== "number" || !Number.isFinite(iat)) return null;
  const age = iat - authTime;
  return age >= 0 ? age : null;
}

function isLinkState(value: unknown): value is LinkState {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    isText(v.providerId) &&
    isText(v.sub) &&
    isText(v.userId) &&
    isText(v.email) &&
    isText(v.next) &&
    typeof v.exp === "number"
  );
}

/**
 * How the app presents itself to the provider: with the method the provider announces. If it
 * announces none, the standard says it is the secret in the header.
 */
export function clientAuth(secret: string | (() => string)): client.ClientAuth {
  return (server, metadata, body, headers) => {
    const today = typeof secret === "string" ? secret : secret();
    const supported = server.token_endpoint_auth_methods_supported;
    const usePost =
      supported !== undefined &&
      !supported.includes("client_secret_basic") &&
      supported.includes("client_secret_post");
    const present = usePost ? client.ClientSecretPost : client.ClientSecretBasic;
    present(today)(server, metadata, body, headers);
  };
}

/** Shape of an error code of the standard, like `access_denied`. */
const PROVIDER_ERROR_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Of a library error what it was is noted, never the whole response of the provider. The error code
 * arrives in the return address, which anyone writes: it is only noted if it has the shape of a
 * code.
 */
function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { name: "unknown" };
  const code = (error as { code?: unknown }).code;
  const provider = (error as { error?: unknown }).error;
  return {
    name: error.name,
    message: error.message,
    ...(typeof code === "string" ? { code } : {}),
    ...(typeof provider === "string"
      ? { providerError: PROVIDER_ERROR_CODE.test(provider) ? provider : "other" }
      : {}),
  };
}

/**
 * Says whether an email carries some letter outside the basic alphabet which, on going to
 * lowercase, is left equal to a basic letter. Two different emails would compare as the same, so
 * such an email is not used to find the account.
 */
function foldsIntoBasicLetters(email: string): boolean {
  for (const char of email) {
    if ((char.codePointAt(0) ?? 0) < 0x80) continue;
    if (Array.from(char.toLowerCase()).every((lower) => (lower.codePointAt(0) ?? 0) < 0x80)) {
      return true;
    }
  }
  return false;
}

export function createOidc({
  db,
  settings,
  id = SERVER_PROVIDER,
  callbackPath = OIDC_CALLBACK_PATH,
  reach = plainFetch,
  appUrl,
  flowBox,
  logger,
  limits,
  trackAddress,
  discoveryRetryMs,
  securityLog,
  now,
}: OidcDeps) {
  const clock = now ?? (() => new Date());
  const limitOptions = { db, logger, ...(now ? { now } : {}) };
  const redirectUri = new URL(callbackPath, appUrl).toString();
  const ways = waysOf(settings.issuer);
  const providerUrl = new URL(settings.issuer);
  /**
   * The kept description: since when and for how long it holds (an hour; a failure, a short while).
   */
  let discovered:
    | { at: number; ttlMs: number; configuration: Promise<client.Configuration> }
    | undefined;

  /**
   * The provider description, read from its well-known address. It is kept for an hour. A failure
   * is kept for `discoveryRetryMs`: meanwhile, whoever starts or returns receives the same failure
   * without the provider being asked again. Reads arriving at once share a single one.
   */
  function configuration(): Promise<client.Configuration> {
    const at = clock().getTime();
    if (discovered && at - discovered.at < discovered.ttlMs) return discovered.configuration;
    const pending = client
      .discovery(providerUrl, settings.clientId, undefined, clientAuth(settings.clientSecret), {
        timeout: PROVIDER_TIMEOUT_SECONDS,
        [client.customFetch]: libraryFetch(reach),
        execute: [
          // The token signature is checked even though it arrives straight from the provider.
          client.enableNonRepudiationChecks,
          // The configuration only lets http through when the provider is on the machine itself.
          ...(providerUrl.protocol === "http:" ? [client.allowInsecureRequests] : []),
        ],
      })
      .then((config) => {
        // From here on, each call of the library to the provider is counted before going out.
        config[client.customFetch] = gatedFetch(reach);
        return config;
      });
    const entry = { at, ttlMs: DISCOVERY_TTL_MS, configuration: pending };
    discovered = entry;
    pending.catch(() => {
      // The failure is kept from when it was known, not from when it was asked.
      if (discovered === entry) {
        discovered = { at: clock().getTime(), ttlMs: discoveryRetryMs, configuration: pending };
      }
    });
    return pending;
  }

  async function seal(value: FlowState | LinkState, context: string): Promise<string> {
    return flowBox.seal(JSON.stringify(value), context);
  }

  async function unseal(sealed: string | undefined, context: string): Promise<unknown> {
    if (!sealed) return null;
    try {
      const value: unknown = JSON.parse(await flowBox.open(sealed, context));
      const exp = (value as { exp?: unknown } | null)?.exp;
      if (typeof exp !== "number" || exp <= clock().getTime()) return null;
      return value;
    } catch {
      return null;
    }
  }

  /**
   * Starts the sign-in: returns where to send the person and the cookie that has to be left with
   * them. Throws if the provider description cannot be read, and `OidcRateLimitedError` if the
   * address of `request` passed its cap of starts that did not end in a sign-in (ADR 0133).
   *
   * The start is counted by the address of whoever asks, before reading the provider description;
   * if afterwards something fails and no cookie goes out, it is discounted. Without `request` (or
   * without an address, in an installation that did not say where it comes from) it is not counted:
   * there is nothing to trust.
   *
   * With `reauth` it is a flow to identify again from the account (ADR 0117): it asks the provider
   * for a new identification even if the person has their session open there (`prompt=login`, and
   * `max_age=0`, with which the standard obliges to send `auth_time`), and the return goes to the
   * screen that asked for it (`returnTo`) or, if it does not say, to the account. `next` is not
   * looked at. Google and Apple neither ask again nor say when the person identified themselves: with
   * them, it is a new round trip (ADR 0383).
   *
   * With `purpose`, the return gives back who the provider says it is and signs nobody in.
   */
  async function begin(
    next: unknown,
    options: { reauth?: ReauthRequest; purpose?: FlowPurpose; request?: RequestInfo } = {},
  ): Promise<{ redirectTo: string; flowCookie: string; state: string }> {
    const { reauth, purpose } = options;
    const request = options.request ?? {};
    const address = addressForLimit(request.address ?? null, trackAddress);
    if (trackAddress && !request.address) securityLog.addressUnresolved(request);
    let start: { admission: Extract<Admission, { ok: true }>; flow: FlowStart } | undefined;
    if (address) {
      const rule = oidcStartRule(limits, address);
      const admission = await admit(limitOptions, [rule]);
      if (!admission.ok) {
        securityLog.rateLimited(
          {
            scope: "oidc_start",
            by: admission.by,
            until: admission.until,
            subject: admission.subject,
            ...(reauth ? { userId: reauth.userId } : {}),
          },
          request,
        );
        throw new OidcRateLimitedError(admission.retryAfterSeconds);
      }
      const counted = admission.counted.find((entry) => entry.key === rule.key);
      if (counted) {
        start = {
          admission,
          flow: { address, windowStartedAt: counted.windowStartedAt.getTime() },
        };
      }
    }
    try {
      const config = await configuration();
      const verifier = client.randomPKCECodeVerifier();
      const state = client.randomState();
      const nonce = client.randomNonce();
      const url = client.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: settings.scopes,
        ...(ways.pkce
          ? {
              code_challenge: await client.calculatePKCECodeChallenge(verifier),
              code_challenge_method: "S256",
            }
          : {}),
        state,
        nonce,
        ...(ways.responseMode ? { response_mode: ways.responseMode } : {}),
        ...(reauth && ways.reauth === "auth_time"
          ? { prompt: "login", max_age: "0" }
          : ways.prompt
            ? { prompt: ways.prompt }
            : {}),
      });
      const flowCookie = await seal(
        {
          state,
          nonce,
          verifier,
          next: safeReturnPath(reauth ? (reauth.returnTo ?? ACCOUNT_PATH) : next),
          exp: clock().getTime() + OIDC_FLOW_TTL_MS,
          ...(reauth ? { reauth: { userId: reauth.userId, sessionId: reauth.sessionId } } : {}),
          ...(purpose ? { purpose } : {}),
          ...(id === SERVER_PROVIDER ? {} : { provider: id }),
          ...(start ? { start: start.flow } : {}),
        },
        FLOW_CONTEXT,
      );
      return { redirectTo: url.toString(), flowCookie, state };
    } catch (error) {
      // No cookie went out: that start is not left counted. The start rule is one of those that
      // discount what goes well, so `refundSuccess` discounts it whole.
      await start?.admission.refundSuccess();
      throw error;
    }
  }

  interface Identity {
    issuer: string;
    sub: string;
    email: string | null;
    /** The provider delivered an email, but it is no use for comparing. */
    emailAmbiguous: boolean;
    emailVerified: boolean;
    name: string | null;
    /**
     * How long before issuing the token the person identified themselves (`identificationAge`), or
     * null if the token does not say.
     */
    identificationAge: number | null;
  }

  /**
   * Exchanges the code and returns who the provider says it is. Throws if something does not add
   * up.
   */
  async function identityFrom(params: URLSearchParams, flow: FlowState): Promise<Identity> {
    const config = await configuration();
    // The address is built with that of the app, not with the one the request brings: behind an
    // intermediary they may not match, and the provider compares with the registered one.
    const currentUrl = new URL(redirectUri);
    currentUrl.search = params.toString();
    const tokens = await client.authorizationCodeGrant(config, currentUrl, {
      ...(ways.pkce ? { pkceCodeVerifier: flow.verifier } : {}),
      expectedState: flow.state,
      expectedNonce: flow.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims) throw new Error("the provider returned no ID token");
    const issuer = config.serverMetadata().issuer;
    const { sub } = claims;
    if (!isText(sub) || sub.length > SUB_MAX_LENGTH) throw new Error("invalid subject");

    // The email comes from the token. If the token does not bring it, the provider is asked, which
    // has to answer for the same person.
    let source: Readonly<Record<string, unknown>> = claims;
    if (claims.email === undefined && config.serverMetadata().userinfo_endpoint) {
      source = await client.fetchUserInfo(config, tokens.access_token, sub);
    }
    const email = isText(source.email) ? source.email : null;
    const emailAmbiguous = email !== null && foldsIntoBasicLetters(email);
    return {
      issuer,
      sub,
      email: email === null || emailAmbiguous ? null : normalizeEmail(email),
      emailAmbiguous,
      // Only the real true holds: neither a text "true" nor a missing value. Google and Apple
      // document that theirs may come as text.
      emailVerified:
        source.email_verified === true || (ways.verifiedAsText && source.email_verified === "true"),
      name: isText(source.name) ? source.name : null,
      // From the token, never from the separate query: it is what the provider signed for this
      // flow.
      identificationAge: identificationAge(claims),
    };
  }

  /**
   * Links the provider identity with a person of the app. Repeating it changes nothing. Answers
   * false, without touching anything, if in between the identity got linked to another person.
   */
  async function link(userId: string, providerId: string, sub: string): Promise<boolean> {
    return db.transaction(async (tx) => {
      await tx
        .insert(account)
        .values({ userId, providerId, accountId: sub })
        .onConflictDoNothing({ target: [account.providerId, account.accountId] });
      const [owner] = await tx
        .select({ userId: account.userId })
        .from(account)
        .where(and(eq(account.providerId, providerId), eq(account.accountId, sub)));
      if (owner?.userId !== userId) return false;
      // The provider answered for the email: it is left checked in the app too.
      await tx
        .update(user)
        .set({ emailVerified: true })
        .where(and(eq(user.id, userId), eq(user.emailVerified, false)));
      return true;
    });
  }

  /** Decides to whom the identity the provider delivered corresponds. */
  async function resolve(identity: Identity, next: string): Promise<OidcOutcome> {
    const providerId = oidcProviderId(identity.issuer);
    const [linked] = await db
      .select({ userId: account.userId })
      .from(account)
      .where(and(eq(account.providerId, providerId), eq(account.accountId, identity.sub)));
    if (linked) return { kind: "signed_in", userId: linked.userId, next, linked: false };

    if (identity.email === null) {
      const reason = identity.emailAmbiguous ? "email_ambiguous" : "no_email";
      return { kind: "rejected", reason, next };
    }
    if (!identity.emailVerified) return { kind: "rejected", reason: "email_unverified", next };
    const [found] = await db
      .select({ id: user.id, emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.email, identity.email));
    if (!found) return { kind: "rejected", reason: "no_account", next, email: identity.email };

    // Two cases ask for one more proof before linking:
    // - The app never checked the account email. If whoever created it is not the owner of the
    //   email, linking without more would leave them an account the owner would use believing it
    //   theirs.
    // - The account already has another identity of this provider. The same email with another
    //   `sub` may be another person who inherited the email. The proof is the account password:
    //   whoever knows it proves the account is theirs.
    const [sameProvider] = await db
      .select({ id: account.id })
      .from(account)
      .where(and(eq(account.userId, found.id), eq(account.providerId, providerId)));
    if (!found.emailVerified || sameProvider) {
      const [credential] = await db
        .select({ password: account.password })
        .from(account)
        .where(and(eq(account.userId, found.id), eq(account.providerId, CREDENTIAL_PROVIDER)));
      if (credential?.password) {
        const linkCookie = await seal(
          {
            providerId,
            sub: identity.sub,
            userId: found.id,
            email: identity.email,
            next,
            exp: clock().getTime() + OIDC_FLOW_TTL_MS,
          },
          LINK_CONTEXT,
        );
        return { kind: "confirm_password", linkCookie, next };
      }
      // Without a password there is nothing to confirm with. An account nobody could use yet
      // (without a password and without another identity) is linked; one with another identity, no.
      if (sameProvider) return { kind: "rejected", reason: "identity_conflict", next };
    }
    if (!(await link(found.id, providerId, identity.sub))) {
      return { kind: "rejected", reason: "identity_conflict", next };
    }
    return { kind: "signed_in", userId: found.id, next, linked: true };
  }

  /**
   * The return of a flow to identify again. Only the identity already linked to the person who
   * asked for it holds: nothing is linked and the password is not asked for. And the token has to
   * prove an identification at most `REAUTH_WINDOW_MS` ago, measured with the provider's clock
   * (`identificationAge`). If the provider does not prove it, nothing changes.
   */
  async function resolveReauth(
    identity: Identity,
    reauth: ReauthRequest,
    next: string,
    /** How long ago the flow started, by the clock of the app. */
    flowAgeSeconds: number,
  ): Promise<OidcOutcome> {
    const [linked] = await db
      .select({ userId: account.userId })
      .from(account)
      .where(
        and(
          eq(account.providerId, oidcProviderId(identity.issuer)),
          eq(account.accountId, identity.sub),
        ),
      );
    if (linked?.userId !== reauth.userId) {
      return { kind: "rejected", reason: "reauth_other_person", next, reauth: true };
    }
    // Without a time of theirs, the person was there at some point of this flow: its start is what
    // counts. Whoever has a password uses it, which does ask again (ADR 0383).
    const age =
      identity.identificationAge ??
      (ways.reauth === "round_trip" && !(await hasLocalPassword(db, reauth.userId))
        ? flowAgeSeconds
        : null);
    if (age === null) return { kind: "rejected", reason: "reauth_unproven", next, reauth: true };
    if (age > REAUTH_MAX_AGE_SECONDS) {
      return { kind: "rejected", reason: "reauth_stale", next, reauth: true };
    }
    return {
      kind: "reidentified",
      userId: reauth.userId,
      sessionId: reauth.sessionId,
      ageSeconds: age,
      next,
    };
  }

  /**
   * Finishes the sign-in with what the provider returned and the flow cookie. It never throws
   * because of something that comes from outside: what does not add up ends in a rejection with its
   * reason.
   */
  async function complete(input: {
    params: URLSearchParams;
    flowCookie: string | undefined;
    /**
     * Where the return arrived from: its address (if the installation configured it) and its
     * number.
     */
    request: RequestInfo;
    /** The name that came apart from the token, if the provider does it that way (Apple). */
    name?: string | null;
  }): Promise<OidcOutcome> {
    const flow = await unseal(input.flowCookie, FLOW_CONTEXT);
    const { reauth, purpose } = isFlowState(flow) ? flow : {};
    const why = {
      ...(reauth ? { reauth: true as const } : {}),
      ...(purpose ? { purpose: purpose.kind } : {}),
    };
    const reject = (
      reason: OidcRejection,
      next: string,
      detail?: Record<string, unknown>,
      email?: string,
    ): OidcOutcome => {
      logger.warn("auth.oidc.rejected", { reason, ...why, ...detail });
      return { kind: "rejected", reason, next, ...why, ...(email ? { email } : {}) };
    };
    if (!isFlowState(flow)) return reject("flow_invalid", safeReturnPath(null));
    // What one provider started is not finished by another.
    if ((flow.provider ?? SERVER_PROVIDER) !== id) {
      return reject("flow_invalid", safeReturnPath(flow.next));
    }
    const next = safeReturnPath(flow.next);
    if (input.params.get("state") !== flow.state) return reject("flow_invalid", next);

    // It is counted just before the first call to the provider, from inside the library
    // (`gatedFetch`, ADR 0133). What it rejects before calling (an `iss` that does not match, an
    // error the return brings) spends no key, just as a cookie that does not open or a `state` that
    // does not match spend none. The keys of the address and of everyone discount what ends in a
    // sign-in.
    const flowCookie = input.flowCookie ?? "";
    let admitted: Extract<Admission, { ok: true }> | undefined;
    let refused: Extract<Admission, { ok: false }> | undefined;
    let countFailed: { error: unknown } | undefined;
    let counting: Promise<void> | undefined;
    const gate: ProviderGate = {
      pass() {
        counting ??= (async () => {
          const address = addressForLimit(input.request.address ?? null, trackAddress);
          if (trackAddress && !input.request.address) securityLog.addressUnresolved(input.request);
          let result: Admission;
          try {
            result = await admit(limitOptions, oidcCallbackRules(limits, { flowCookie, address }));
          } catch (error) {
            // The database did not answer: the call does not go out, and the return ends with that
            // error.
            countFailed = { error };
            throw error;
          }
          if (!result.ok) {
            refused = result;
            throw new ProviderCallRefused();
          }
          admitted = result;
        })();
        return counting;
      },
    };

    let identity: Identity;
    try {
      identity = await providerCalls.run(gate, () => identityFrom(input.params, flow));
    } catch (error) {
      // What happened is read from the count, not from the error the library lets out.
      if (countFailed) throw countFailed.error;
      if (refused) {
        securityLog.rateLimited(
          {
            scope: "oidc_callback",
            by: refused.by,
            until: refused.until,
            subject: refused.subject,
          },
          input.request,
        );
        return { kind: "rejected", reason: "rate_limited", next, ...why };
      }
      const denied = error instanceof client.AuthorizationResponseError;
      return reject(denied ? "provider_denied" : "provider_error", next, {
        error: describeError(error),
      });
    }
    /** What ends in a sign-in spends no quota of the address or of everyone, nor its start. */
    const refund = async () => {
      await admitted?.refundSuccess();
      if (flow.start) {
        await refundOidcStart(limitOptions, limits, {
          flowCookie,
          address: flow.start.address,
          windowStartedAt: new Date(flow.start.windowStartedAt),
        });
      }
    };
    if (purpose) {
      await refund();
      return {
        kind: "identified",
        purpose,
        next,
        identity: {
          providerId: oidcProviderId(identity.issuer),
          sub: identity.sub,
          email: identity.email,
          emailVerified: identity.emailVerified,
          name: identity.name ?? input.name ?? null,
        },
      };
    }
    if (reauth) {
      const startedAt = flow.exp - OIDC_FLOW_TTL_MS;
      const flowAge = Math.max(0, Math.ceil((clock().getTime() - startedAt) / 1000));
      const outcome = await resolveReauth(identity, reauth, next, flowAge);
      if (outcome.kind === "rejected") return reject(outcome.reason, next);
      await refund();
      return outcome;
    }
    const outcome = await resolve(identity, next);
    if (outcome.kind === "rejected") {
      return reject(outcome.reason, next, undefined, outcome.email);
    }
    await refund();
    if (outcome.kind === "signed_in") {
      logger.info("auth.oidc.signed_in", { userId: outcome.userId, linked: outcome.linked });
    } else {
      logger.info("auth.oidc.confirmation_required");
    }
    return outcome;
  }

  /** What the screen that asks for the password shows, or null if there is nothing pending. */
  async function readPendingLink(linkCookie: string | undefined): Promise<PendingLink | null> {
    const pending = await unseal(linkCookie, LINK_CONTEXT);
    if (!isLinkState(pending)) return null;
    return { email: pending.email, next: safeReturnPath(pending.next) };
  }

  /**
   * Links the pending identity if the password is that of the account. The password is checked
   * through the usual sign-in: it counts towards the same attempt limit and, if it is good, leaves
   * the session open.
   */
  async function confirmLink(
    input: { linkCookie: string | undefined; password: string },
    service: Pick<AuthService, "signIn">,
    requestHeaders: Headers,
  ): Promise<WithHeaders<ConfirmLinkResult>> {
    const pending = await unseal(input.linkCookie, LINK_CONTEXT);
    if (!isLinkState(pending)) {
      return { result: { ok: false, reason: "expired" }, responseHeaders: new Headers() };
    }
    const signedIn = await service.signIn(
      { email: pending.email, password: input.password },
      requestHeaders,
    );
    if (!signedIn.result.ok) return { ...signedIn, result: signedIn.result };
    if (signedIn.result.userId !== pending.userId) {
      // The email no longer belongs to the account that was pending: nothing is linked.
      logger.warn("auth.oidc.rejected", { reason: "link_user_changed" });
      return { ...signedIn, result: { ok: false, reason: "expired" } };
    }
    if (!(await link(pending.userId, pending.providerId, pending.sub))) {
      // While the person was typing their password, the identity got linked to another account.
      logger.warn("auth.oidc.rejected", { reason: "identity_conflict" });
      return { ...signedIn, result: { ok: false, reason: "expired" } };
    }
    logger.info("auth.oidc.signed_in", { userId: pending.userId, linked: true });
    return {
      ...signedIn,
      result: { ok: true, userId: pending.userId, next: safeReturnPath(pending.next) },
    };
  }

  /**
   * Marks as identified the session that returned from the provider and gives it a new token
   * (`markIdentified`), and sets its cookie with `issueCookie`. Only if the session of this browser
   * (`session`: its number and the token of its cookie, read in this request) is the one that
   * started the flow and still has that token: if meanwhile it signed out, signed in with another
   * account, the session was closed or got a new token elsewhere, it marks nothing. Says whether it
   * was marked.
   *
   * If the database does not answer on marking, it does not mark either: it is noted through the
   * log, which does not write the values of the query (the cookie token goes among them), and the
   * person returns to the screen that asked for it with the notice. If setting the cookie fails, the mark stays
   * made with a token nobody has: the person signs in again. It is noted, without the token.
   */
  async function reidentify(
    outcome: Extract<OidcOutcome, { kind: "reidentified" }>,
    browser: {
      session: { id: string; token: string } | null;
      issueCookie: (token: string) => Promise<void>;
    },
  ): Promise<boolean> {
    const reject = (reason: OidcRejection) => {
      logger.warn("auth.oidc.rejected", { reason, reauth: true });
      return false;
    };
    if (browser.session?.id !== outcome.sessionId) return reject("reauth_session_changed");
    let token: string | null;
    try {
      token = await markIdentified(db, {
        userId: outcome.userId,
        sessionId: outcome.sessionId,
        sessionToken: browser.session.token,
        ageSeconds: outcome.ageSeconds,
      });
    } catch (error) {
      logger.error("auth.reidentify_failed", { userId: outcome.userId, by: "provider", error });
      return false;
    }
    if (token === null) return reject("reauth_session_changed");
    logger.info("auth.reidentified", { userId: outcome.userId, by: "provider" });
    try {
      await browser.issueCookie(token);
    } catch (error) {
      logger.error("auth.rotated_session_cookie_failed", { userId: outcome.userId, error });
    }
    return true;
  }

  /** The `state` of the flow a browser has started, or null if it has none that holds. */
  async function stateOf(flowCookie: string | undefined): Promise<string | null> {
    const flow = await unseal(flowCookie, FLOW_CONTEXT);
    return isFlowState(flow) ? flow.state : null;
  }

  return {
    /** Name for the button, if the installation set one. */
    name: settings.name,
    redirectUri,
    begin,
    stateOf,
    complete,
    reidentify,
    readPendingLink,
    confirmLink,
  };
}

export type Oidc = ReturnType<typeof createOidc>;
