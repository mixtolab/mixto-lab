/**
 * What the agents screen shows (F2b task 12, ADR 0281 and 0318): the settings, what each key did in
 * the last days, what was stopped and the calls of one of them. The permission is checked here,
 * inside the server function and with the workspace asked for, and not on the screen: a new screen
 * that calls it cannot forget it.
 */
import { type Actor, type AgentSettings, assertCan, effectiveRetentionDays } from "@mixto/core";
import {
  type AgentCallFilter,
  type AgentCallPage,
  type AgentUseRow,
  type AuditCursor,
  type Database,
  getAgentSettings,
  type LimitedSummaryRow,
  listAgentCallGrants,
  listAgentCalls,
  summarizeAgentUse,
  summarizeLimitedCalls,
} from "@mixto/db";

/** The days the screen adds up. A workspace that keeps less only has what it keeps. */
const AGENT_USE_DAYS = 30;

export interface AgentUseView {
  settings: AgentSettings;
  /** How many days `use` covers. */
  days: number;
  use: AgentUseRow[];
  /** Every grant with a stored call, also those already deleted. */
  grants: { id: string; name: string }[];
  limited: LimitedSummaryRow[];
}

/** Asks for `agent.configure` in the requested workspace. */
export async function readAgentUse(
  db: Database,
  actor: Actor,
  workspaceId: string,
): Promise<AgentUseView> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  const settings = await getAgentSettings(db, workspaceId);
  const days = Math.min(AGENT_USE_DAYS, effectiveRetentionDays(settings));
  const [use, grants, limited] = await Promise.all([
    summarizeAgentUse(db, workspaceId, days),
    listAgentCallGrants(db, workspaceId),
    summarizeLimitedCalls(db, workspaceId),
  ]);
  return { settings, days, use, grants, limited };
}

/** The calls, from newest to oldest. Asks for `agent.configure` in the requested workspace. */
export async function readAgentCalls(
  db: Database,
  actor: Actor,
  workspaceId: string,
  query: { filter: Omit<AgentCallFilter, "workspaceId">; after?: AuditCursor },
): Promise<AgentCallPage> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  return listAgentCalls(
    db,
    { ...query.filter, workspaceId },
    query.after ? { after: query.after } : {},
  );
}
