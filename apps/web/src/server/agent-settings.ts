/**
 * El interruptor y los límites de los agentes de un espacio (F2b tarea 12, ADR 0281). Cambiarlos
 * pide `agent.configure` y deja su fila de auditoría en la misma transacción. Quien ya no es
 * miembro no cambia nada: el permiso se comprueba con el actor que llega, leído en esta petición.
 */
import {
  type Actor,
  AGENT_CALL_RETENTION_DAYS_MAX,
  AGENT_CALLS_PER_DAY_MAX,
  type AgentSettings,
  AppError,
  assertCan,
} from "@mixto/core";
import { type Database, getAgentSettings, recordAudit, saveAgentSettings } from "@mixto/db";

export { getAgentSettings };

/** Revisa lo que llega de afuera: un tope que no es un entero entre 1 y el máximo no se guarda. */
export function parseAgentSettings(input: {
  enabled: unknown;
  callsPerDay: unknown;
  retentionDays: unknown;
}): AgentSettings {
  if (typeof input.enabled !== "boolean") {
    throw new AppError("validation_failed", "enabled must be true or false", {
      details: { field: "enabled" },
    });
  }
  const bounded = (field: "callsPerDay" | "retentionDays", max: number): number | null => {
    const value = input[field];
    if (value === null) return null;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
      throw new AppError("validation_failed", `${field} is out of range`, { details: { field } });
    }
    return value;
  };
  return {
    enabled: input.enabled,
    callsPerDay: bounded("callsPerDay", AGENT_CALLS_PER_DAY_MAX),
    retentionDays: bounded("retentionDays", AGENT_CALL_RETENTION_DAYS_MAX),
  };
}

/** Guarda el interruptor y el tope. Si nada cambió, no deja fila de auditoría. */
export async function updateAgentSettings(
  db: Database,
  actor: Actor,
  workspaceId: string,
  settings: AgentSettings,
): Promise<{ before: AgentSettings; after: AgentSettings }> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  return db.transaction(async (tx) => {
    const before = await saveAgentSettings(tx, {
      workspaceId,
      userId: actor.userId,
      settings,
    });
    if (
      before.enabled !== settings.enabled ||
      before.callsPerDay !== settings.callsPerDay ||
      before.retentionDays !== settings.retentionDays
    ) {
      await recordAudit(tx, {
        workspaceId,
        actorId: actor.userId,
        action: "agent_settings.changed",
        entityType: "agent_settings",
        entityId: workspaceId,
        before,
        after: settings,
      });
    }
    return { before, after: settings };
  });
}
