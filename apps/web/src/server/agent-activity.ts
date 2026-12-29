/**
 * Lo que muestra la pantalla de agentes (F2b tarea 12, ADR 0281): los ajustes, lo frenado y la
 * actividad de un espacio. El permiso se comprueba aquí, dentro de la función del servidor y con el
 * espacio que se pide, y no en la pantalla: una pantalla nueva que la llame no puede olvidarlo.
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

/** Pide `agent.configure` en el espacio pedido. */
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
