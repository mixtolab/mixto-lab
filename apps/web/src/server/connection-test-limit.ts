/**
 * The limit of connection tests (ADR 0125) and of changes of target or secret (ADR 0244): each one is a
 * new attempt against a source. Testing a connection opens the network towards a source: without a cap,
 * a person can probe ports with drafts, guess the password of a database with another secret, or fill
 * `audit_log` with `connection.tested`.
 *
 * It is counted AFTER checking that whoever asks administers the workspace (whoever cannot receives 403
 * and spends nobody's quota) and BEFORE reading the connection, opening its secrets or calling the
 * source. A rejection leaves no row in `audit_log` or changes the date of the last test: nothing was
 * tested. It stays in the security log (ADR 0122), with its own cap.
 *
 * The keys and the caps are in `./auth/rate-limit` and `./auth/policy`.
 */
import { type Actor, AppError, type Logger } from "@mixto/core";
import type { Database } from "@mixto/db";
import type { ConnectionTestLimits } from "./auth/policy";
import { admit, createRules, draftTestRules, savedTestRules } from "./auth/rate-limit";
import type { RequestInfo, SecurityLog } from "./auth/security-log";

export interface ConnectionTestGuard {
  /** Counts a test of a saved connection. Throws `rate_limited` if it does not fit. */
  admitSaved(actor: Actor, target: { workspaceId: string; connectionId: string }): Promise<void>;
  /** Counts a test of data that is not saved. Throws `rate_limited` if it does not fit. */
  admitDraft(actor: Actor, target: { workspaceId: string; connectionId?: string }): Promise<void>;
  /**
   * Counts a new connection that carries target data or secrets (ADR 0244): opening it afterwards
   * reaches the source with what was typed.
   */
  admitCreate(actor: Actor, target: { workspaceId: string }): Promise<void>;
  /** Counts a change of the target or of the secrets of a saved connection (ADR 0244). */
  admitChange(actor: Actor, target: { workspaceId: string; connectionId: string }): Promise<void>;
}

export interface ConnectionTestGuardOptions {
  db: Database;
  logger: Logger;
  /** Caps per window. Mandatory: forgetting them would be to be left without a limit. */
  limits: ConnectionTestLimits;
  securityLog: SecurityLog;
  /** Which request it comes from, for the log. */
  request?: RequestInfo;
  now?: () => Date;
}

export function createConnectionTestGuard(
  options: ConnectionTestGuardOptions,
): ConnectionTestGuard {
  const { db, logger, limits, securityLog } = options;
  const request = options.request ?? {};
  const config = { db, logger, ...(options.now ? { now: options.now } : {}) };

  async function check(
    scope: "connection_test" | "connection_draft" | "connection_write",
    rules: Parameters<typeof admit>[1],
    who: { userId: string; workspaceId: string; connectionId?: string | undefined },
  ): Promise<void> {
    const admission = await admit(config, rules);
    if (admission.ok) return;
    securityLog.rateLimited(
      {
        scope,
        by: admission.by,
        until: admission.until,
        subject: admission.subject,
        userId: who.userId,
        workspaceId: who.workspaceId,
        connectionId: who.connectionId,
      },
      request,
    );
    // Whoever asks is not told which key ran out: if it was everyone's, they do not find out who
    // else is testing.
    throw new AppError("rate_limited", "Too many connection tests", {
      details: {
        reason: scope === "connection_write" ? "connection_change_limit" : "connection_test_limit",
        retryAfterSeconds: admission.retryAfterSeconds,
      },
    });
  }

  return {
    // It is taken field by field: the caller may pass the whole draft, with its configuration and
    // its secrets, and only the numbers matter from it.
    admitSaved: (actor, target) =>
      check(
        "connection_test",
        savedTestRules(limits, { userId: actor.userId, connectionId: target.connectionId }),
        {
          userId: actor.userId,
          workspaceId: target.workspaceId,
          connectionId: target.connectionId,
        },
      ),
    admitDraft: (actor, target) =>
      check(
        "connection_draft",
        draftTestRules(limits, { userId: actor.userId, workspaceId: target.workspaceId }),
        {
          userId: actor.userId,
          workspaceId: target.workspaceId,
          // Whoever asks wrote it and nobody checked it yet: the log notes it only if it has the
          // shape of an identifier (`SecurityLog.rateLimited`).
          connectionId: target.connectionId,
        },
      ),
    admitCreate: (actor, target) =>
      check("connection_write", createRules(limits, { userId: actor.userId }), {
        userId: actor.userId,
        workspaceId: target.workspaceId,
      }),
    admitChange: (actor, target) =>
      check(
        "connection_write",
        savedTestRules(limits, { userId: actor.userId, connectionId: target.connectionId }),
        {
          userId: actor.userId,
          workspaceId: target.workspaceId,
          connectionId: target.connectionId,
        },
      ),
  };
}
