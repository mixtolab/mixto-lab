/**
 * Request limit by fixed window, for what is not "failures in a row": the return of the identity
 * provider and the connection tests (ADR 0125). It counts in `auth_throttle` (Postgres,
 * `countInWindow`), so it holds the same with several instances and on serverless: nothing depends
 * on requests reaching the same process.
 *
 * A request goes through a list of rules, from the most personal to the most shared. Each rule is a
 * key with its cap and its window:
 *
 * - All are counted before doing what costs (opening the network to the provider or the source),
 *   and in order: if one rejects, what was counted before is discounted, because the request did
 *   not get to be made. That way an already blocked person does not spend quota of what is shared,
 *   and an exhausted shared key does not spend the person's quota.
 * - No shared quota fits within that of a single person (the configuration demands it): a person
 *   does not leave the others without their way out.
 * - Rejecting does not count or lengthen the block: it ends only when the window closes.
 */
import { createHash } from "node:crypto";
import type { AppConfig, Logger } from "@mixto/core";
import { countInWindow, type Database, pruneWindows, releaseInWindow } from "@mixto/db";
import type { ConnectionTestLimits, OidcCallbackLimits, OidcLimits } from "./policy";
import {
  AGENT_CALL_WINDOW_MS,
  AGENT_KEY_MAX_FAILURES_PER_ADDRESS,
  AGENT_KEY_WINDOW_MS,
  AGENT_UNKNOWN_TOOL_PER_MINUTE,
  CONNECTION_TEST_WINDOW_MS,
  LONGEST_THROTTLE_WINDOW_MS,
  OIDC_CALLBACK_WINDOW_MS,
  OIDC_FLOW_WINDOW_MS,
  OIDC_START_WINDOW_MS,
} from "./policy";

/**
 * Which key rejected. It comes out in the security log so that whoever operates knows why it fails.
 */
export type RateLimitBy =
  | "flow"
  | "address"
  | "global"
  | "person"
  | "person_connection"
  | "connection"
  | "draft_person"
  | "workspace"
  | "agent_grant";

/** The keys that are everyone's and not of a person, an address or a flow. */
const SHARED_BY: ReadonlySet<RateLimitBy> = new Set(["global", "connection", "workspace"]);

export function isSharedLimit(by: RateLimitBy): boolean {
  return SHARED_BY.has(by);
}

export type RateLimitScope =
  | "oidc_start"
  | "oidc_callback"
  | "connection_test"
  | "connection_draft"
  | "connection_write"
  | "agent_key"
  | "agent_call";

export interface RateRule {
  by: RateLimitBy;
  /** Who spends this key: it is not written in the log (it may be the fingerprint of a flow). */
  subject: string;
  key: string;
  max: number;
  windowMs: number;
  /** If the attempt turned out well, is it discounted? Only where failures are counted. */
  refundOnSuccess: boolean;
}

export type Admission =
  | {
      ok: true;
      /** In which window each rule was counted, in case it has to be discounted later. */
      counted: readonly { by: RateLimitBy; key: string; windowStartedAt: Date }[];
      /** Discounts the rules that do not count what went well. It does not throw: see `admit`. */
      refundSuccess(): Promise<void>;
    }
  | { ok: false; by: RateLimitBy; subject: string; until: Date; retryAfterSeconds: number };

export interface AdmitOptions {
  db: Database;
  logger: Logger;
  now?: () => Date;
}

/**
 * Counts the request against each rule, in order. Returns which one rejected it and until when, or
 * a discount for the rules that do not count what goes well.
 *
 * If the database fails while counting, it throws: the request is not made. A discount that fails
 * does not throw (the request was already made and there is nothing to undo): it leaves the count
 * too high, which is the safe side, and a warning is given.
 */
export async function admit(options: AdmitOptions, rules: readonly RateRule[]): Promise<Admission> {
  const { db, logger } = options;
  const at = options.now?.();
  const counted: { rule: RateRule; windowStartedAt: Date }[] = [];

  const release = async (items: readonly { rule: RateRule; windowStartedAt: Date }[]) => {
    for (const { rule, windowStartedAt } of items) {
      try {
        await releaseInWindow(db, rule.key, rule, windowStartedAt);
      } catch (error) {
        logger.warn("auth.rate_limit_release_failed", { by: rule.by, error });
      }
    }
  };

  for (const rule of rules) {
    let state: Awaited<ReturnType<typeof countInWindow>>;
    try {
      state = await countInWindow(db, rule.key, rule, at);
    } catch (error) {
      // It could not be counted: what was counted before must not stay spent by a request that does
      // not run.
      await release(counted);
      throw error;
    }
    if (state.blocked) {
      await release(counted);
      return {
        ok: false,
        by: rule.by,
        subject: rule.subject,
        until: state.until,
        // The database subtracts how much is left, with the time it counted with: the clock of this
        // process does not come in, so a process with a skewed time does not send anyone to wait
        // too long or too little.
        retryAfterSeconds: Math.max(1, Math.ceil(state.retryAfterMs / 1000)),
      };
    }
    counted.push({ rule, windowStartedAt: state.windowStartedAt });
  }
  // The old windows are deleted in passing, so that the table does not grow without end: an
  // installation that signs in only with the provider never goes through the cleanup of the
  // password sign-in. They are cut with the database's time, the same they are counted with
  // (`pruneWindows`): the clock of this process does not decide which window is still current. If
  // it fails, it does not matter: it is cleanup.
  try {
    await pruneWindows(db, LONGEST_THROTTLE_WINDOW_MS, at);
  } catch (error) {
    logger.warn("auth.rate_limit_prune_failed", { error });
  }
  return {
    ok: true,
    counted: counted.map(({ rule, windowStartedAt }) => ({
      by: rule.by,
      key: rule.key,
      windowStartedAt,
    })),
    refundSuccess: () => release(counted.filter(({ rule }) => rule.refundOnSuccess)),
  };
}

/** The caps of the sign-in with the provider, from the installation configuration. */
export function oidcLimitsFrom(
  config: Pick<
    AppConfig,
    | "OIDC_CALLBACK_MAX_PER_FLOW"
    | "OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS"
    | "OIDC_CALLBACK_MAX_FAILURES"
    | "OIDC_START_MAX_PER_ADDRESS"
  >,
): OidcLimits {
  return {
    perFlow: config.OIDC_CALLBACK_MAX_PER_FLOW,
    perAddress: config.OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS,
    global: config.OIDC_CALLBACK_MAX_FAILURES,
    startPerAddress: config.OIDC_START_MAX_PER_ADDRESS,
  };
}

/** The caps of the connection tests, from the installation configuration. */
export function connectionTestLimitsFrom(
  config: Pick<
    AppConfig,
    | "CONNECTION_TEST_MAX_PER_PERSON"
    | "CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION"
    | "CONNECTION_TEST_MAX_PER_CONNECTION"
    | "CONNECTION_DRAFT_MAX_PER_PERSON"
    | "CONNECTION_DRAFT_MAX_PER_WORKSPACE"
  >,
): ConnectionTestLimits {
  return {
    perPerson: config.CONNECTION_TEST_MAX_PER_PERSON,
    perPersonAndConnection: config.CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION,
    perConnection: config.CONNECTION_TEST_MAX_PER_CONNECTION,
    draftPerPerson: config.CONNECTION_DRAFT_MAX_PER_PERSON,
    draftPerWorkspace: config.CONNECTION_DRAFT_MAX_PER_WORKSPACE,
  };
}

// ── The rules of each surface ──────────────────────────────────────────────────────

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * The address counted with when the installation said from which header it comes
 * (`CLIENT_IP_HEADER`) and the request does not bring it (ADR 0133). All of those share a single
 * key: removing the header leaves nobody without a limit. It is not an address, so it clashes with
 * none.
 */
export const UNRESOLVED_ADDRESS = "sin-direccion";

/**
 * With which address a request is counted: its own; the shared one of those that do not bring it,
 * if the installation said where it comes from; or none, if it did not say (without an address to
 * trust, the per-address limit does not run).
 */
export function addressForLimit(address: string | null, trackAddress: boolean): string | null {
  if (address) return address;
  return trackAddress ? UNRESOLVED_ADDRESS : null;
}

/**
 * Start of the sign-in with the provider, by address (ADR 0133). It counts each start and is
 * discounted when that flow ends in a sign-in (`refundOidcStart`): a whole office behind a same
 * address signs in at once; what is bounded are the flows nobody finishes.
 */
export function oidcStartRule(
  limits: Pick<OidcLimits, "startPerAddress">,
  address: string,
): RateRule {
  return {
    by: "address",
    subject: address,
    key: oidcStartKey(address),
    max: limits.startPerAddress,
    windowMs: OIDC_START_WINDOW_MS,
    refundOnSuccess: true,
  };
}

const oidcStartKey = (address: string) => `os:a:${address}`;

/**
 * Discounts the start of a flow that ended in a sign-in. The start travels sealed in the flow
 * cookie (its address and its window), so it is discounted from the key that counted it even if the
 * return arrives from another address.
 *
 * Once per flow: the cookie can be repeated and, with two codes for the same request, one can sign
 * in twice. The first sign-in spends a single-use key of the flow; the following ones find it spent
 * and discount nothing. If the database fails, it does not discount (it stays counted: the safe
 * side) and a warning is given.
 */
export async function refundOidcStart(
  options: AdmitOptions,
  limits: Pick<OidcLimits, "startPerAddress">,
  input: { flowCookie: string; address: string; windowStartedAt: Date },
): Promise<void> {
  const { db, logger } = options;
  try {
    const once = await countInWindow(
      db,
      `os:r:${sha256(input.flowCookie)}`,
      { max: 1, windowMs: OIDC_FLOW_WINDOW_MS },
      options.now?.(),
    );
    if (once.blocked) return;
    await releaseInWindow(
      db,
      oidcStartKey(input.address),
      { max: limits.startPerAddress, windowMs: OIDC_START_WINDOW_MS },
      input.windowStartedAt,
    );
  } catch (error) {
    logger.warn("auth.rate_limit_release_failed", { by: "address", error });
  }
}

/**
 * Return of the provider. From the most bounded to the most shared, the reverse of how they spend:
 * first everyone's key, because it is the one that bounds how many new rows whoever invents flows
 * can create; a later rejection discounts the previous ones.
 *
 * The flow key counts everything, also what goes well: the sealed cookie is not spent on the server
 * and can be repeated while it lives. The address and the global one count only what did not end in
 * a sign-in: a whole office behind a same address signing in at nine does not block itself.
 */
export function oidcCallbackRules(
  limits: OidcCallbackLimits,
  request: { flowCookie: string; address: string | null },
): RateRule[] {
  const rules: RateRule[] = [
    {
      by: "global",
      subject: "all",
      key: "o:g",
      max: limits.global,
      windowMs: OIDC_CALLBACK_WINDOW_MS,
      refundOnSuccess: true,
    },
  ];
  if (request.address) {
    rules.push({
      by: "address",
      subject: request.address,
      key: `o:a:${request.address}`,
      max: limits.perAddress,
      windowMs: OIDC_CALLBACK_WINDOW_MS,
      refundOnSuccess: true,
    });
  }
  const flow = sha256(request.flowCookie);
  rules.push({
    by: "flow",
    subject: flow,
    key: `o:f:${flow}`,
    max: limits.perFlow,
    windowMs: OIDC_FLOW_WINDOW_MS,
    refundOnSuccess: false,
  });
  return rules;
}

/**
 * Testing a saved connection: first what covers the whole person (all their tests, saved and
 * drafts), then theirs with that connection, at the end everyone's with it. Everything is counted,
 * whether it goes well or badly: a success resets nothing.
 */
export function savedTestRules(
  limits: ConnectionTestLimits,
  who: { userId: string; connectionId: string },
): RateRule[] {
  return [
    personRule(limits, who.userId),
    {
      by: "person_connection",
      subject: `${who.userId}:${who.connectionId}`,
      key: `ct:pc:${who.userId}:${who.connectionId}`,
      max: limits.perPersonAndConnection,
      windowMs: CONNECTION_TEST_WINDOW_MS,
      refundOnSuccess: false,
    },
    {
      by: "connection",
      subject: who.connectionId,
      key: `ct:c:${who.connectionId}`,
      max: limits.perConnection,
      windowMs: CONNECTION_TEST_WINDOW_MS,
      refundOnSuccess: false,
    },
  ];
}

/**
 * Testing data that is not saved. The person's drafts key does not carry the workspace: changing
 * workspace does not evade it.
 */
export function draftTestRules(
  limits: ConnectionTestLimits,
  who: { userId: string; workspaceId: string },
): RateRule[] {
  return [
    personRule(limits, who.userId),
    {
      by: "draft_person",
      subject: who.userId,
      key: `cd:p:${who.userId}`,
      max: limits.draftPerPerson,
      windowMs: CONNECTION_TEST_WINDOW_MS,
      refundOnSuccess: false,
    },
    {
      by: "workspace",
      subject: who.workspaceId,
      key: `cd:w:${who.workspaceId}`,
      max: limits.draftPerWorkspace,
      windowMs: CONNECTION_TEST_WINDOW_MS,
      refundOnSuccess: false,
    },
  ];
}

/**
 * A new connection has no number yet: it counts only in what covers the whole person, together with
 * their tests (ADR 0244). That way, creating one connection per target does not take it out of the
 * cap.
 */
export function createRules(limits: ConnectionTestLimits, who: { userId: string }): RateRule[] {
  return [personRule(limits, who.userId)];
}

/**
 * The agents' door, by address (ADR 0262). Only the keys that do not hold are counted, after
 * looking them up: one that holds does not go through here.
 */
export function agentKeyRule(address: string): RateRule {
  return {
    by: "address",
    subject: address,
    key: `ak:a:${address}`,
    max: AGENT_KEY_MAX_FAILURES_PER_ADDRESS,
    windowMs: AGENT_KEY_WINDOW_MS,
    refundOnSuccess: false,
  };
}

/**
 * A call to a tool, by key and tool, with the cap the tool declares. `tool` is a name of the
 * registry or null: what an agent writes creates no new rows.
 */
export function agentCallRule(call: {
  grantId: string;
  tool: string | null;
  perMinute: number | null;
}): RateRule {
  return {
    by: "agent_grant",
    subject: call.grantId,
    key: `at:${call.grantId}:${call.tool ?? "?"}`,
    max: call.perMinute ?? AGENT_UNKNOWN_TOOL_PER_MINUTE,
    windowMs: AGENT_CALL_WINDOW_MS,
    refundOnSuccess: false,
  };
}

function personRule(limits: ConnectionTestLimits, userId: string): RateRule {
  return {
    by: "person",
    subject: userId,
    key: `ct:u:${userId}`,
    max: limits.perPerson,
    windowMs: CONNECTION_TEST_WINDOW_MS,
    refundOnSuccess: false,
  };
}
