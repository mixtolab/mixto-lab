/**
 * The switch and the limits of a workspace's agents (F2b task 12, ADR 0281). Changing them asks for
 * `agent.configure` and leaves its audit row in the same transaction. Whoever is no longer a member
 * changes nothing: the permission is checked with the actor that arrives, read in this request.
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

/**
 * Checks what arrives from outside: a cap that is not an integer between 1 and the maximum is not
 * saved.
 */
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

/** Saves the switch and the cap. If nothing changed, it leaves no audit row. */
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
