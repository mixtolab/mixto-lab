/** Reads what the agents screen shows from its address (ADR 0318). The invalid is ignored. */
import { isUuid } from "@mixto/core";
import { type AuditCursor, encodeAuditCursor, parseAuditCursor } from "@mixto/db";
import { TOOL_SCOPES, type ToolScope } from "@mixto/tools";

export interface AgentActivityQuery {
  /** The key whose calls are shown. */
  grantId?: string;
  /** Only what it did at this level. */
  level?: ToolScope;
  after?: AuditCursor;
  /**
   * The address brought a cursor that does not serve: the list starts from the beginning and it is
   * warned.
   */
  staleCursor?: true;
  /** The panel to connect an agent is open. */
  connect?: true;
}

type Raw = Record<string, string | string[] | undefined>;

const one = (raw: Raw, key: string): string | undefined => {
  const v = raw[key];
  return typeof v === "string" && v !== "" ? v : undefined;
};

export function parseAgentActivityQuery(raw: Raw): AgentActivityQuery {
  if (one(raw, "connect") !== undefined) return { connect: true };
  const query: AgentActivityQuery = {};
  const grant = one(raw, "agent");
  // A level or a cursor belong to the calls of one agent.
  if (!grant || !isUuid(grant)) return query;
  query.grantId = grant;
  const level = TOOL_SCOPES.find((scope) => scope === one(raw, "level"));
  if (level) query.level = level;
  const after = raw.after;
  if (after !== undefined && after !== "") {
    const cursor = typeof after === "string" ? parseAuditCursor(after) : null;
    if (cursor) query.after = cursor;
    else query.staleCursor = true;
  }
  return query;
}

export function agentActivityHref(base: string, query: AgentActivityQuery): string {
  const params = new URLSearchParams();
  if (query.connect) params.set("connect", "1");
  if (query.grantId) params.set("agent", query.grantId);
  if (query.level) params.set("level", query.level);
  if (query.after) params.set("after", encodeAuditCursor(query.after));
  const text = params.toString();
  return text ? `${base}?${text}` : base;
}
