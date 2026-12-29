/**
 * Lo que la puerta le pone a `runTool` (ADR 0258) para una petición: quién llama, el turno, dónde
 * queda anotada cada llamada y la huella de su entrada (ADR 0262).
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

/** La llave de la huella de una entrada: derivada del secreto de la instalación, solo para esto. */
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
  /** La llave tal como llegó. Se vuelve a leer en cada llamada. */
  key: string;
  fingerprintSecret: string;
  signal: AbortSignal;
}

/** El motivo con que se niega una llamada cuando el interruptor del espacio está apagado. */
export const AGENTS_OFF_REASON = "agents_off";

export const agentsOff = (): AppError =>
  new AppError("forbidden", "Agent access is turned off for this workspace", {
    details: { reason: AGENTS_OFF_REASON },
  });

/**
 * Anota un intento que el interruptor apagado rechazó, en la misma cuenta por minuto de lo frenado:
 * así quien apagó la puerta ve si el agente sigue insistiendo, sin una fila por intento. Si la
 * cuenta falla, el rechazo sale igual y la falta queda en el registro.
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
  // Una petición trae una sola llamada: lo que se sabe de ella se guarda aquí.
  let limitedBy: AgentLimitReason = "per_minute";
  return {
    async caller() {
      const caller = await readAgentCaller(db, key);
      // En cada llamada, no solo al entrar: apagar el interruptor corta la siguiente (ADR 0281).
      const settings = await getAgentSettings(db, caller.actor.workspaceId);
      if (!settings.enabled) {
        await countRefusedWhileOff(db, logger, caller);
        throw agentsOff();
      }
      return caller;
    },
    // Si apagaron el interruptor mientras la llamada corría, su respuesta no sale. `runTool` anota la
    // llamada como retenida, con lo que se leyó, y el agente recibe el motivo (ADR 0281).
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
      // Sin llave ni aprobación (el agente de la app) se cuenta por persona. Por la puerta siempre hay.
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
      // Una cuenta por autorización, herramienta, motivo y minuto: nunca una fila por llamada.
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
