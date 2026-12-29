/**
 * What the agents screen shows (F2b task 12, ADR 0281): the settings, what was stopped and the
 * activity of a workspace. The permission is checked here, inside the server function and with the
 * workspace asked for, and not on the screen: a new screen that calls it cannot forget it.
 */
import { type Actor, type AgentSettings, assertCan } from "@mixto/core";
import {
  type AgentCallFilter,
  type AgentCallPage,
  type AuditCursor,
  type Database,
  getAgentSettings,
  type LimitedSummaryRow,
  listAgentCallGrants,
  listAgentCalls,
  summarizeLimitedCalls,
} from "@mixto/db";

export interface AgentActivityView {
  settings: AgentSettings;
  page: AgentCallPage;
  grants: { id: string; name: string }[];
  limited: LimitedSummaryRow[];
}

/** Asks for `agent.configure` in the requested workspace. */
export async function readAgentActivity(
  db: Database,
  actor: Actor,
  workspaceId: string,
  query: { filter: Omit<AgentCallFilter, "workspaceId">; after?: AuditCursor },
): Promise<AgentActivityView> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  const [settings, page, grants, limited] = await Promise.all([
    getAgentSettings(db, workspaceId),
    listAgentCalls(db, { ...query.filter, workspaceId }, query.after ? { after: query.after } : {}),
    listAgentCallGrants(db, workspaceId),
    summarizeLimitedCalls(db, workspaceId),
  ]);
  return { settings, page, grants, limited };
}
