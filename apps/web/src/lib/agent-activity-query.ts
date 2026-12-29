/** Reads the agent activity filters from the address. The invalid is ignored. */
import { AGENT_CALL_OUTCOMES, type AgentCallOutcome, isUuid } from "@mixto/core";
import { type AuditCursor, encodeAuditCursor, parseAuditCursor } from "@mixto/db";

export interface AgentActivityQuery {
  grantId?: string;
  outcome?: AgentCallOutcome | "unfinished";
  after?: AuditCursor;
  /**
   * The address brought a cursor that does not serve: the list starts from the beginning and it is
   * warned.
   */
  staleCursor?: true;
}

type Raw = Record<string, string | string[] | undefined>;

const one = (raw: Raw, key: string): string | undefined => {
  const v = raw[key];
  return typeof v === "string" && v !== "" ? v : undefined;
};

export function parseAgentActivityQuery(raw: Raw): AgentActivityQuery {
  const query: AgentActivityQuery = {};
  const grant = one(raw, "grant");
  if (grant && isUuid(grant)) query.grantId = grant;
  const outcome = one(raw, "outcome");
  if (
    outcome === "unfinished" ||
    (AGENT_CALL_OUTCOMES as readonly string[]).includes(outcome ?? "")
  ) {
    query.outcome = outcome as AgentCallOutcome | "unfinished";
  }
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
  if (query.grantId) params.set("grant", query.grantId);
  if (query.outcome) params.set("outcome", query.outcome);
  if (query.after) params.set("after", encodeAuditCursor(query.after));
  const text = params.toString();
  return text ? `${base}?${text}` : base;
}
