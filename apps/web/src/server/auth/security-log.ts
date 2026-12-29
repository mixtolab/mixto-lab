/**
 * The security log: who signed in, who signed out, who failed to sign in and who was denied a
 * permission (SR-07, ADR 0122). It is a technical log, one line per event; it is not `audit_log`,
 * which notes data changes.
 *
 * Three rules, all three with a test:
 * - **Never a secret.** Each event is built with a closed list of fields that come from the
 *   session, from the permission decision and from the route; never from the request body. The
 *   email whoever fails types is not noted, nor its fingerprint: only the account id if it exists.
 * - **A single point per event.** Routes and actions call the functions here; whoever calls them
 *   does not build security lines on their own.
 * - **Bounded volume.** Whoever tries thousands of passwords or probes thousands of routes does not
 *   fill the disk or cover the other events: each event has its cap per window, by subject and in
 *   total (`SECURITY_LOG_LIMITS`). What goes past the cap is counted and comes out in a summary
 *   line.
 */
import { isAppError, isUuid, type Logger } from "@mixto/core";
import { REQUEST_ID_HEADER, REQUEST_PATH_HEADER } from "../request-guard";
import { pathForLog } from "./paths";
import {
  SECURITY_LOG_LIMITS,
  SECURITY_LOG_MAX_SUBJECTS,
  SECURITY_LOG_WINDOW_MS,
  type SecurityLogLimit,
} from "./policy";
import { isSharedLimit, type RateLimitBy, type RateLimitScope } from "./rate-limit";

export type SecurityEventName = keyof typeof SECURITY_LOG_LIMITS;

/** Where the request arrived from, as it may go to the log. */
export interface RequestInfo {
  requestId?: string | undefined;
  /** The route, without address parameters and with the single-use tokens covered. */
  route?: string | undefined;
  method?: string | undefined;
  /** Only if the installation said from which header the address comes. */
  address?: string | null | undefined;
}

export type AddressOf = (headers: Headers) => string | null;

export type SignInMethod = "password" | "session_start";
export type DeniedVia = "api" | "action" | "page" | "agent";

export interface DeniedEvent extends RequestInfo {
  via: DeniedVia;
  userId?: string | null | undefined;
  workspaceId?: string | undefined;
  slug?: string | undefined;
  /** The permission or the action that was denied. */
  action?: string | undefined;
  /** The reason of the permission decision. */
  reason?: string | undefined;
}

/** A request the request limit rejected (ADR 0125). */
export interface RateLimitedEvent {
  scope: RateLimitScope;
  /** Which key ran out. `global`, `connection` and `workspace` are everyone's, not a person's. */
  by: RateLimitBy;
  /** Until when there is no room. */
  until: Date;
  /**
   * Who spent the key (the fingerprint of a flow, an address, an id). It distributes the log quota
   * and is not written: the fingerprint of a cookie has no reason to stay in a file.
   */
  subject: string;
  userId?: string | undefined;
  workspaceId?: string | undefined;
  connectionId?: string | undefined;
}

/** The placeholder with which `pathForLog` covers the token of a single-use route. */
const TOKEN_MARK = "[token]";
const MAX_ROUTE_LENGTH = 200;
const MAX_SEGMENT_LENGTH = 64;
const SAFE_SEGMENT = /^[A-Za-z0-9._~-]+$/;
/** A permission or reason code: letters, numbers and a few signs. A free text does not pass. */
const SAFE_CODE = /^[A-Za-z0-9._:-]{1,80}$/;
const OVERFLOW_SUBJECT = "\u0000overflow";
/** How much of a library message is used to distribute its quota. */
const MAX_LIBRARY_SUBJECT_LENGTH = 120;

/**
 * The route as it goes to the log: single-use routes with their token covered (`pathForLog`) and,
 * of what is left, a segment that does not have the shape of an identifier or a name (long or with
 * signs) is replaced by a placeholder. Whoever types into an address something that is not a route
 * does not leave it in the log.
 */
export function routeForLog(pathname: string): string {
  const path = pathForLog(pathname.split(/[?#]/, 1)[0] ?? "");
  const safe = path
    .split("/")
    .map((part) =>
      part === "" ||
      part === TOKEN_MARK ||
      (part.length <= MAX_SEGMENT_LENGTH && SAFE_SEGMENT.test(part))
        ? part
        : "[x]",
    )
    .join("/");
  return safe.length > MAX_ROUTE_LENGTH ? `${safe.slice(0, MAX_ROUTE_LENGTH)}…` : safe;
}

/**
 * Where a request arrived from: its identifier, its route and its address. From a request the route
 * of its address is taken; from headers alone (a server action), the one set by the pre-step
 * (`proxy.ts`), which nobody outside can dictate.
 */
export function requestInfoFrom(
  source: Request | Headers,
  addressOf?: AddressOf,
  method?: string,
): RequestInfo {
  const headers = source instanceof Request ? source.headers : source;
  const path = source instanceof Request ? new URL(source.url).pathname : null;
  const route = path ?? headers.get(REQUEST_PATH_HEADER);
  return {
    requestId: headers.get(REQUEST_ID_HEADER) ?? undefined,
    route: route === null ? undefined : routeForLog(route),
    method: method ?? (source instanceof Request ? source.method : undefined),
    address: addressOf ? addressOf(headers) : null,
  };
}

/** The fields of a line, without those that do not come. */
function compact(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined && value !== null),
  );
}

function requestFields(request: RequestInfo): Record<string, unknown> {
  return {
    requestId: request.requestId,
    route: request.route,
    httpMethod: request.method,
    address: request.address,
  };
}

interface Window {
  startedAt: number;
  subjects: Map<string, number>;
  written: number;
  bySubject: number;
  byGlobal: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface SecurityLogOptions {
  logger: Logger;
  now?: () => Date;
  /**
   * Whether on the first suppressed one the window summary is scheduled. Without this, the summary
   * comes out with the next event of that name or with `flush`. Yes by default.
   */
  timers?: boolean;
  limits?: Readonly<Record<SecurityEventName, SecurityLogLimit>>;
  windowMs?: number;
  maxSubjects?: number;
}

/** A real origin is scheme, host and port: this is plenty. */
const MAX_ORIGIN_LENGTH = 200;

export function createSecurityLog(options: SecurityLogOptions) {
  const { logger } = options;
  const clock = options.now ?? (() => new Date());
  const timers = options.timers ?? true;
  const limits = options.limits ?? SECURITY_LOG_LIMITS;
  const windowMs = options.windowMs ?? SECURITY_LOG_WINDOW_MS;
  const maxSubjects = options.maxSubjects ?? SECURITY_LOG_MAX_SUBJECTS;
  const windows = new Map<SecurityEventName, Window>();
  const seenErrors = new WeakSet<object>();

  function summarize(event: SecurityEventName, window: Window): void {
    if (window.timer) clearTimeout(window.timer);
    const suppressed = window.bySubject + window.byGlobal;
    if (suppressed === 0) return;
    logger.warn("security_log.summary", {
      event,
      windowStartedAt: new Date(window.startedAt).toISOString(),
      windowMs,
      written: window.written,
      suppressed,
      suppressedBySubject: window.bySubject,
      suppressedByGlobal: window.byGlobal,
    });
  }

  /** Closes the windows that already ended and writes their summary. */
  function flush(): void {
    const at = clock().getTime();
    for (const [event, window] of windows) {
      // A clock that goes back does not leave the window frozen: it closes all the same.
      const elapsed = at - window.startedAt;
      if (elapsed >= 0 && elapsed < windowMs) continue;
      windows.delete(event);
      summarize(event, window);
    }
  }

  /**
   * Whether this line fits in the quota of its event and of its subject. What does not fit is
   * counted.
   */
  function admit(event: SecurityEventName, subject: string): boolean {
    flush();
    const at = clock().getTime();
    let window = windows.get(event);
    if (!window) {
      window = {
        startedAt: at,
        subjects: new Map(),
        written: 0,
        bySubject: 0,
        byGlobal: 0,
        timer: null,
      };
      windows.set(event, window);
    }
    const limit = limits[event];
    const key =
      window.subjects.has(subject) || window.subjects.size < maxSubjects
        ? subject
        : OVERFLOW_SUBJECT;
    const used = window.subjects.get(key) ?? 0;
    const cause =
      window.written >= limit.global ? "global" : used >= limit.perSubject ? "subject" : null;
    if (cause === null) {
      window.subjects.set(key, used + 1);
      window.written += 1;
      return true;
    }
    if (window.bySubject + window.byGlobal === 0) {
      logger.warn("security_log.limited", {
        event,
        cause,
        limit: cause === "global" ? limit.global : limit.perSubject,
        windowMs,
      });
      if (timers) {
        const timer = setTimeout(flush, Math.max(1, windowMs - (at - window.startedAt) + 1));
        timer.unref?.();
        window.timer = timer;
      }
    }
    if (cause === "global") window.byGlobal += 1;
    else window.bySubject += 1;
    return false;
  }

  function write(
    event: SecurityEventName,
    level: "debug" | "info" | "warn" | "error",
    subject: string,
    fields: Record<string, unknown>,
  ): void {
    if (!admit(event, subject)) return;
    logger[level](event, compact(fields));
  }

  /**
   * A denied permission. It is the only point where `authz.denied` is written. It discards nothing
   * on its own: what is not written is because it went past the quota, and stays counted. The
   * caller takes care not to note the same thing twice within a request (`registerDenied`,
   * `./denied`).
   */
  function denied(event: DeniedEvent): void {
    write("authz.denied", "warn", event.userId ?? event.address ?? "anon", {
      via: event.via,
      userId: event.userId,
      workspaceId: event.workspaceId,
      slug: event.slug,
      action: event.action,
      reason: event.reason,
      ...requestFields(event),
    });
  }

  return {
    flush,

    /** A sign-in that worked. `method` says by where: password, or session opened without it. */
    signedIn(event: { userId: string; method: SignInMethod }, request: RequestInfo): void {
      write("auth.signed_in", "info", event.userId, {
        userId: event.userId,
        method: event.method,
        ...requestFields(request),
      });
    },

    signedOut(event: { userId: string }, request: RequestInfo): void {
      write("auth.signed_out", "info", event.userId, {
        userId: event.userId,
        ...requestFields(request),
      });
    },

    /**
     * An attempt that did not get in. `userId` is the account of the typed email, only if it
     * exists; the email itself is never noted. An attempt blocked because of too many failures goes
     * in `signInBlocked`.
     */
    signInFailed(
      event: { reason: "invalid_credentials" | "session_superseded"; userId: string | null },
      request: RequestInfo,
    ): void {
      write("auth.sign_in_failed", "warn", event.userId ?? request.address ?? "anon", {
        reason: event.reason,
        known: event.userId !== null,
        userId: event.userId,
        ...requestFields(request),
      });
    },

    /**
     * An attempt the failure limit rejected. `subject` distinguishes who is blocked (the
     * fingerprint of the email or the address); it is used only for the quota, it is never written.
     * With `by: "queue"`, the full password queue of the process rejected it (ADR 0133): it has no
     * until when.
     */
    signInBlocked(
      event:
        | { by: "email" | "address"; until: Date; subject: string }
        | { by: "queue"; subject: string },
      request: RequestInfo,
    ): void {
      write("auth.sign_in_blocked", "warn", `${event.by}:${event.subject}`, {
        by: event.by,
        until: "until" in event ? event.until : undefined,
        requestId: request.requestId,
      });
    },

    /**
     * The installation asked to limit by address and the request does not bring it. All share a
     * single quota: whoever sends thousands of attempts without an address does not leave one line
     * for each.
     */
    addressUnresolved(request: RequestInfo): void {
      write("auth.address_unresolved", "warn", "all", { requestId: request.requestId });
    },

    /**
     * What the session library says. Each message has its quota: on each failed attempt it writes
     * its own ("User not found", "Invalid password"), and without a cap whoever tries thousands of
     * passwords would leave thousands of lines even though `auth.sign_in_failed` is bounded.
     */
    library(
      level: "debug" | "info" | "warn" | "error",
      message: string,
      details: readonly unknown[],
    ): void {
      write(
        "auth.library",
        level,
        message.slice(0, MAX_LIBRARY_SUBJECT_LENGTH),
        details.length > 0 ? { message, details } : { message },
      );
    },

    /**
     * A request the request limit rejected: the return of the provider or a connection test (ADR
     * 0125). The shared keys (`by` `global`, `connection`, `workspace`) go in their own event, with
     * their own quota: a spray of personal keys does not cover the notice that everyone's ran out,
     * which is what explains to whoever operates why sign-in fails.
     *
     * `connectionId` passes only if it has the shape of an identifier: in a draft whoever asks
     * writes it, and a free text does not reach the log (the closed list of fields of ADR 0122).
     */
    rateLimited(event: RateLimitedEvent, request: RequestInfo): void {
      write(
        isSharedLimit(event.by) ? "request.rate_limited_shared" : "request.rate_limited",
        "warn",
        `${event.scope}:${event.by}:${event.subject}`,
        {
          scope: event.scope,
          by: event.by,
          until: event.until,
          userId: event.userId,
          workspaceId: event.workspaceId,
          connectionId: isUuid(event.connectionId) ? event.connectionId : undefined,
          ...requestFields(request),
        },
      );
    },

    denied,

    /** A write that came from another site. `origin` is clipped: the caller writes it. */
    crossSiteRejected(event: {
      requestId: string;
      method: string;
      path: string;
      origin: string | null;
    }): void {
      write("request.cross_site_rejected", "warn", "all", {
        requestId: event.requestId,
        method: event.method,
        path: event.path,
        origin: event.origin?.slice(0, MAX_ORIGIN_LENGTH),
      });
    },

    /** An attempt to get in through the agents' door with a key that does not hold (ADR 0262). */
    agentKeyRejected(request: RequestInfo): void {
      write("auth.agent_key_rejected", "warn", request.address ?? "anon", requestFields(request));
    },

    /**
     * Notes the error if it is a `403`, and only once per error: if the same error goes through two
     * borders (an action that calls a route), a single line stays. Any other error is ignored, so
     * it is safe to call it from any `catch`.
     */
    registerDenied(error: unknown, context: Omit<DeniedEvent, "action" | "reason">): void {
      if (!isAppError(error) || error.code !== "forbidden") return;
      if (seenErrors.has(error)) return;
      seenErrors.add(error);
      const { action, reason } = error.details;
      denied({
        ...context,
        action: typeof action === "string" && SAFE_CODE.test(action) ? action : undefined,
        reason: typeof reason === "string" && SAFE_CODE.test(reason) ? reason : undefined,
      });
    },
  };
}

export type SecurityLog = ReturnType<typeof createSecurityLog>;
