/**
 * What the door puts on `runTool` (ADR 0258) for a request: who calls, the turn, where each call is
 * noted and the fingerprint of its input (ADR 0262).
 */
import { createHash, createHmac } from "node:crypto";
import { type AgentLimitReason, AppError, effectiveCallsPerDay, type Logger } from "@mixto/core";
import {
  countLimitedAgentCall,
  type Database,
  getAgentSettings,
  recordAgentCallEnd,
  recordAgentCallStart,
  takeDailyCall,
} from "@mixto/db";
import type { ToolCaller, ToolHost } from "@mixto/tools";
import { readAgentCaller } from "../auth/agent-grants";
import { admit, agentCallRule } from "../auth/rate-limit";
import type { RequestInfo, SecurityLog } from "../auth/security-log";
import type { AgentToolServices } from "./services";

/** The key of the fingerprint of an input: derived from the installation secret, only for this. */
const agentInputKey = (authSecret: string): Buffer =>
  createHash("sha256").update(`mixto/agent-input/v1:${authSecret}`).digest();

export interface AgentHostInput {
  db: Database;
  logger: Logger;
  securityLog: SecurityLog;
  widgets: AgentToolServices["widgets"];
  connectors: AgentToolServices["connectors"];
  query: AgentToolServices["query"];
  runner?: AgentToolServices["runner"];
  request: RequestInfo;
  /** The key as it arrived. It is read again on each call. */
  key: string;
  fingerprintSecret: string;
  signal: AbortSignal;
}

/** The reason a call is denied with when the workspace switch is off. */
export const AGENTS_OFF_REASON = "agents_off";

export const agentsOff = (): AppError =>
  new AppError("forbidden", "Agent access is turned off for this workspace", {
    details: { reason: AGENTS_OFF_REASON },
  });

/**
 * Notes an attempt the switched-off switch rejected, in the same per-minute count of what was
 * stopped: that way whoever turned off the door sees whether the agent keeps insisting, without one
 * row per attempt. If the count fails, the rejection goes out all the same and the lack stays in
 * the log.
 */
export async function countRefusedWhileOff(
  db: Database,
  logger: Logger,
  caller: ToolCaller,
): Promise<void> {
  try {
    await countLimitedAgentCall(db, {
      workspaceId: caller.actor.workspaceId,
      subjectId: caller.grantId ?? caller.actor.userId,
      tool: null,
      reason: "agents_off",
    });
  } catch (error) {
    logger.error("agent.refusal_not_counted", { error });
  }
}

export function createAgentToolHost(input: AgentHostInput): ToolHost<AgentToolServices> {
  const { db, logger, securityLog, request, key, fingerprintSecret, signal } = input;
  const { widgets, connectors, query, runner } = input;
  const inputKey = agentInputKey(fingerprintSecret);
  // A request brings a single call: what is known about it is kept here.
  let limitedBy: AgentLimitReason = "per_minute";
  return {
    async caller() {
      const caller = await readAgentCaller(db, key);
      // On each call, not only on entering: turning off the switch cuts the next one (ADR 0281).
      const settings = await getAgentSettings(db, caller.actor.workspaceId);
      if (!settings.enabled) {
        await countRefusedWhileOff(db, logger, caller);
        throw agentsOff();
      }
      return caller;
    },
    // If the switch was turned off while the call was running, its reply does not go out. `runTool`
    // notes the call as held, with what was read, and the agent receives the reason (ADR 0281).
    async holdReply(caller) {
      const settings = await getAgentSettings(db, caller.actor.workspaceId);
      if (settings.enabled) return null;
      return {
        reason: AGENTS_OFF_REASON,
        message: "Agent access was turned off while this call was running",
        hint: "The answer was not delivered. Ask a workspace administrator to turn agent access back on.",
      };
    },
    services: { db, logger, widgets, connectors, query, runner },
    signal,
    logger,
    fingerprint: (text) => createHmac("sha256", inputKey).update(text, "utf8").digest("hex"),
    async takeTurn({ caller, tool, perMinute }) {
      // Without key or approval (the app's agent) it is counted by person. Through the door there
      // always is.
      const grantId = caller.grantId ?? caller.actor.userId;
      const { userId, workspaceId } = caller.actor;
      const refuse = (
        reason: AgentLimitReason,
        by: "agent_grant",
        until: Date,
        retryAfterSeconds: number,
      ) => {
        limitedBy = reason;
        securityLog.rateLimited(
          { scope: "agent_call", by, until, subject: grantId, userId, workspaceId },
          request,
        );
        return { granted: false, retryAfterSeconds } as const;
      };
      const admission = await admit({ db, logger }, [agentCallRule({ grantId, tool, perMinute })]);
      if (!admission.ok) {
        return refuse("per_minute", "agent_grant", admission.until, admission.retryAfterSeconds);
      }
      const settings = await getAgentSettings(db, workspaceId);
      const day = await takeDailyCall(db, {
        subjectId: grantId,
        workspaceId,
        max: effectiveCallsPerDay(settings),
      });
      if (!day.granted) {
        const until = new Date(Date.now() + day.retryAfterSeconds * 1000);
        return refuse("per_day", "agent_grant", until, day.retryAfterSeconds);
      }
      return { granted: true };
    },
    journal: {
      // One count per authorization, tool, reason and minute: never one row per call.
      async limited(call) {
        await countLimitedAgentCall(db, {
          workspaceId: call.workspaceId,
          subjectId: call.grantId ?? call.userId,
          tool: call.tool,
          reason: limitedBy,
        });
      },
      async start(call) {
        await recordAgentCallStart(db, {
          id: call.callId,
          workspaceId: call.workspaceId,
          userId: call.userId,
          grantId: call.grantId,
          tool: call.tool,
          effect: call.effect,
          inputFingerprint: call.inputFingerprint,
        });
        logger.info("agent.tool_call_started", { ...call });
      },
      async finish(call) {
        await recordAgentCallEnd(db, { id: call.callId, ...call, sources: [...call.sources] });
        logger.info("agent.tool_call_finished", { ...call });
      },
    },
  };
}
