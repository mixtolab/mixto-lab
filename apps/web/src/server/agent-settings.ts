/**
 * The switch and the limits of a workspace's agents (F2b task 12, ADR 0281). Changing them asks for
 * `agent.configure` and leaves its audit row in the same transaction. Whoever is no longer a member
 * changes nothing: the permission is checked with the actor that arrives, read in this request.
 *
 * It also has what the screen of the keys asks for (ADR 0317): creating one from its form, and the
 * list of those of the workspace. The key itself is the business of `auth/agent-grants`.
 */
import { hasControlCharacters } from "@mixto/connectors";
import {
  type Actor,
  AGENT_CALL_RETENTION_DAYS_MAX,
  AGENT_CALLS_PER_DAY_MAX,
  type AgentSettings,
  AppError,
  assertCan,
} from "@mixto/core";
import {
  AGENT_GRANT_NAME_MAX_LENGTH,
  type Database,
  getAgentSettings,
  recordAudit,
  saveAgentSettings,
} from "@mixto/db";
import { TOOL_SCOPES, type ToolScope } from "@mixto/tools";
import {
  AGENT_KEY_DEFAULT_DAYS,
  AGENT_KEY_MAX_DAYS,
  type CreateAgentKeyInput,
  type CreatedAgentKey,
  createAgentKey,
} from "./auth/agent-grants";

export { getAgentSettings };

/**
 * Checks what arrives from outside, with only what changes: a cap that is not an integer between 1
 * and the maximum is not saved. Null leaves the factory value.
 */
export function parseAgentSettings(input: {
  enabled?: unknown;
  callsPerDay?: unknown;
  retentionDays?: unknown;
}): Partial<AgentSettings> {
  const change: { -readonly [Field in keyof AgentSettings]?: AgentSettings[Field] } = {};
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") {
      throw new AppError("validation_failed", "enabled must be true or false", {
        details: { field: "enabled" },
      });
    }
    change.enabled = input.enabled;
  }
  for (const [field, max] of [
    ["callsPerDay", AGENT_CALLS_PER_DAY_MAX],
    ["retentionDays", AGENT_CALL_RETENTION_DAYS_MAX],
  ] as const) {
    const value = input[field];
    if (value === undefined) continue;
    if (
      value !== null &&
      (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max)
    ) {
      throw new AppError("validation_failed", `${field} is out of range`, { details: { field } });
    }
    change[field] = value;
  }
  return change;
}

/**
 * Saves what changes of the switch and the caps. If nothing changed, it leaves no audit row.
 */
export async function updateAgentSettings(
  db: Database,
  actor: Actor,
  workspaceId: string,
  change: Partial<AgentSettings>,
): Promise<{ before: AgentSettings; after: AgentSettings }> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  return db.transaction(async (tx) => {
    const before = await saveAgentSettings(tx, {
      workspaceId,
      userId: actor.userId,
      settings: change,
    });
    const after = { ...before, ...change };
    if (
      before.enabled !== after.enabled ||
      before.callsPerDay !== after.callsPerDay ||
      before.retentionDays !== after.retentionDays
    ) {
      await recordAudit(tx, {
        workspaceId,
        actorId: actor.userId,
        action: "agent_settings.changed",
        entityType: "agent_settings",
        entityId: workspaceId,
        before,
        after,
      });
    }
    return { before, after };
  });
}

/** The terms the form offers, in days. The last one is the longest a key can last. */
export const AGENT_KEY_TERMS: readonly number[] = [
  7,
  30,
  AGENT_KEY_DEFAULT_DAYS,
  180,
  AGENT_KEY_MAX_DAYS,
];

/** The path of the door (`app/api/mcp`), which an agent is given as an address. */
const AGENT_DOOR_PATH = "/api/mcp";

/** The address an agent connects to, in the installation served at `appUrl`. */
export const agentDoorUrl = (appUrl: string): string => new URL(AGENT_DOOR_PATH, appUrl).toString();

export interface AgentKeyForm {
  name: string;
  scope: ToolScope;
  expiresInDays: number;
}

/**
 * Reads the form of a new key. What does not hold is said by field, as a key of `forms.errors`;
 * `createAgentKey` checks it again and is the one that decides.
 */
export function parseAgentKeyForm(input: {
  name: string;
  scope: string;
  expiresInDays: string;
}):
  | { ok: true; key: AgentKeyForm }
  | { ok: false; errors: Partial<Record<keyof AgentKeyForm, string>> } {
  const name = input.name.trim();
  const scope = TOOL_SCOPES.find((one) => one === input.scope);
  const days = AGENT_KEY_TERMS.find((one) => String(one) === input.expiresInDays);
  const nameError =
    name === ""
      ? "required"
      : name.length > AGENT_GRANT_NAME_MAX_LENGTH
        ? "tooLong"
        : hasControlCharacters(name)
          ? "invalidCharacters"
          : null;
  if (nameError !== null || scope === undefined || days === undefined) {
    return {
      ok: false,
      errors: {
        ...(nameError === null ? {} : { name: nameError }),
        ...(scope === undefined ? { scope: "notAnOption" } : {}),
        ...(days === undefined ? { expiresInDays: "notAnOption" } : {}),
      },
    };
  }
  return { ok: true, key: { name, scope, expiresInDays: days } };
}

/**
 * Creates a key from the settings screen. It asks for `agent.configure`, besides what
 * `createAgentKey` already asks for: `agent.use` and having identified oneself recently. The key
 * belongs to whoever creates it and acts with their permissions.
 */
export async function createAgentKeyFromSettings(
  db: Database,
  actor: Actor,
  input: CreateAgentKeyInput,
): Promise<CreatedAgentKey> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId: input.workspaceId });
  return createAgentKey(db, actor, input);
}
