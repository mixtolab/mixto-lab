/** Reads the audit screen filters from the address. The invalid is ignored. */
import { isAuditAction, isUuid } from "@mixto/core";
import { type AuditCursor, encodeAuditCursor, parseAuditCursor } from "@mixto/db";

export interface AuditQuery {
  action?: string;
  actorId?: string;
  /** Where the list continues: the database time and the id of the last row seen. */
  after?: AuditCursor;
  /**
   * The address brought an `after` that is not a complete cursor (a link from before, which only
   * carried the id, a cut one or a made-up one). It is ignored, the list starts from the beginning
   * and the screen warns it (ADR 0077). It does not get into the address of the new links.
   */
  staleCursor?: true;
}

type Raw = Record<string, string | string[] | undefined>;

function one(raw: Raw, key: string): string | undefined {
  const v = raw[key];
  return typeof v === "string" && v !== "" ? v : undefined;
}

export function parseAuditQuery(raw: Raw): AuditQuery {
  const action = one(raw, "action");
  const actor = one(raw, "actor");
  const query: AuditQuery = {};
  if (action && isAuditAction(action)) query.action = action;
  if (actor && isUuid(actor)) query.actorId = actor;
  const after = raw.after;
  if (after !== undefined && after !== "") {
    const cursor = typeof after === "string" ? parseAuditCursor(after) : null;
    if (cursor) query.after = cursor;
    else query.staleCursor = true;
  }
  return query;
}

/** Address of the screen with some filters, for the "older" link. */
export function auditHref(base: string, query: AuditQuery): string {
  const params = new URLSearchParams();
  if (query.action) params.set("action", query.action);
  if (query.actorId) params.set("actor", query.actorId);
  if (query.after) params.set("after", encodeAuditCursor(query.after));
  const text = params.toString();
  return text ? `${base}?${text}` : base;
}
