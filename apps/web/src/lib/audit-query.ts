/** Lee los filtros de la pantalla de auditoría desde la dirección. Lo inválido se ignora. */
import { isAuditAction, isUuid } from "@mixto/core";
import { type AuditCursor, encodeAuditCursor, parseAuditCursor } from "@mixto/db";

export interface AuditQuery {
  action?: string;
  actorId?: string;
  /** Dónde sigue la lista: la hora de la base y el id de la última fila vista. */
  after?: AuditCursor;
  /**
   * La dirección traía un `after` que no es un cursor completo (un enlace de antes, que
   * solo llevaba el id, uno cortado o uno inventado). Se ignora, la lista parte desde el
   * principio y la pantalla lo avisa (ADR 0077). No entra a la dirección de los enlaces nuevos.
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

/** Dirección de la pantalla con unos filtros, para el enlace "más antiguas". */
export function auditHref(base: string, query: AuditQuery): string {
  const params = new URLSearchParams();
  if (query.action) params.set("action", query.action);
  if (query.actorId) params.set("actor", query.actorId);
  if (query.after) params.set("after", encodeAuditCursor(query.after));
  const text = params.toString();
  return text ? `${base}?${text}` : base;
}
