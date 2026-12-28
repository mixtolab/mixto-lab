/**
 * Lo que la puerta le pone a `runTool` (ADR 0258) para una petición: quién llama, el turno, dónde
 * queda anotada cada llamada y la huella de su entrada (ADR 0262).
 */
import { createHash, createHmac } from "node:crypto";
import type { Logger } from "@mixto/core";
import type { Database } from "@mixto/db";
import type { ToolHost } from "@mixto/tools";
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

export function createAgentToolHost(input: AgentHostInput): ToolHost<AgentToolServices> {
  const { db, logger, securityLog, request, key, fingerprintSecret, signal } = input;
  const { widgets, connectors, query, runner } = input;
  const inputKey = agentInputKey(fingerprintSecret);
  return {
    caller: () => readAgentCaller(db, key),
    services: { db, logger, widgets, connectors, query, runner },
    signal,
    logger,
    fingerprint: (text) => createHmac("sha256", inputKey).update(text, "utf8").digest("hex"),
    async takeTurn({ caller, tool, perMinute }) {
      // Sin llave ni aprobación (el agente de la app) se cuenta por persona. Por la puerta siempre hay.
      const grantId = caller.grantId ?? caller.actor.userId;
      const admission = await admit({ db, logger }, [agentCallRule({ grantId, tool, perMinute })]);
      if (admission.ok) return { granted: true };
      securityLog.rateLimited(
        {
          scope: "agent_call",
          by: admission.by,
          until: admission.until,
          subject: admission.subject,
          userId: caller.actor.userId,
          workspaceId: caller.actor.workspaceId,
        },
        request,
      );
      return { granted: false, retryAfterSeconds: admission.retryAfterSeconds };
    },
    // Hasta la tarea 12 (tabla de llamadas y pantalla de actividad) queda en el registro técnico.
    // Nunca lleva la entrada ni un valor de los datos.
    journal: {
      // Ya quedó en el registro de seguridad al negar el turno, con tope de líneas.
      async limited() {},
      async start(call) {
        logger.info("agent.tool_call_started", { ...call });
      },
      async finish(call) {
        logger.info("agent.tool_call_finished", { ...call });
      },
    },
  };
}
