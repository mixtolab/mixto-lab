/**
 * Audit log: writing a row and querying them. The row is written with the same transaction that
 * makes the change: if the change is undone, the row too; if the change stays, the row stays. The
 * table is insert-only (migration 0001).
 *
 * The row's time (`at`) is set by the database with `now()`, the start of the transaction: no
 * process writes it. Two rows of one same transaction have the same time and are told apart by
 * `id`. The list is ordered by (`at`, `id`) and not only by `id` (ADR 0077).
 */
import { type AuditAction, isUuid, redact } from "@mixto/core";
import { and, desc, eq, gte, lt, type SQL, sql } from "drizzle-orm";
import type { DatabaseExecutor } from "./client";
import { auditLog, user } from "./schema";

export interface AuditEntry {
  workspaceId: string;
  /** Who made the change. Empty when a person did not make it (for example, a task). */
  actorId: string | null;
  action: AuditAction;
  entityType: string;
  entityId?: string | null;
  /** How it was and how it ended up. Secrets are cleaned out before storing them. */
  before?: unknown;
  after?: unknown;
  ip?: string | null;
}

/** Writes a row. Pass the transaction of the change, not the database, so that they go together. */
export async function recordAudit(db: DatabaseExecutor, entry: AuditEntry): Promise<void> {
  await db.insert(auditLog).values({
    workspaceId: entry.workspaceId,
    actorId: entry.actorId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    before: entry.before === undefined ? null : redact(entry.before),
    after: entry.after === undefined ? null : redact(entry.after),
    ip: entry.ip ?? null,
  });
}

export interface AuditFilter {
  workspaceId: string;
  action?: string;
  actorId?: string;
  /** From this time, included. */
  from?: Date;
  /** Up to this time, excluded. */
  to?: Date;
}

/**
 * Where to continue. The order of the list is that of the time the database stored in the row
 * (`at`) and, at the same time, that of the `id`, from newest to oldest (ADR 0077). The `id` is a
 * UUID v7 made with the clock of each process: it serves to break ties, not to order, because with
 * two instances and clocks out of step it does not follow the database time.
 *
 * `at` goes as text and not as `Date`: Postgres stores microseconds and a JavaScript date only
 * milliseconds. A cursor rounded to milliseconds would leave out the rows that fall in the same
 * millisecond and a little later. The text is `AAAA-MM-DDTHH:MM:SS.ffffffZ`, with six decimals, and
 * the database itself writes it.
 */
export interface AuditCursor {
  at: string;
  id: string;
}

const CURSOR_AT = /^[12]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Whether `at` is a real time in the cursor format (it rejects 30 February). */
function isCursorTime(at: string): boolean {
  if (!CURSOR_AT.test(at)) return false;
  const millis = `${at.slice(0, 23)}Z`;
  const parsed = Date.parse(millis);
  return !Number.isNaN(parsed) && new Date(parsed).toISOString() === millis;
}

/** Whether the value is a complete and well-formed cursor. */
export function isAuditCursor(value: unknown): value is AuditCursor {
  if (typeof value !== "object" || value === null) return false;
  const { at, id } = value as Partial<Record<keyof AuditCursor, unknown>>;
  return typeof at === "string" && isCursorTime(at) && isUuid(id);
}

/** The cursor as a single text, to put it in an address. */
export function encodeAuditCursor(cursor: AuditCursor): string {
  return `${cursor.at}_${cursor.id}`;
}

/**
 * Reads a cursor from an address. Returns nothing if it is not a complete cursor: an old one (only the `id`),
 * a cut one or a made-up one. The caller decides what to do: the screen goes back to the beginning and says
 * so.
 */
export function parseAuditCursor(text: string): AuditCursor | null {
  const cut = text.indexOf("_");
  if (cut < 0) return null;
  const cursor = { at: text.slice(0, cut), id: text.slice(cut + 1) };
  return isAuditCursor(cursor) ? cursor : null;
}

export interface AuditRow {
  id: string;
  at: Date;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
}

export interface AuditPage {
  rows: AuditRow[];
  /** Where the next page continues, or nothing if there is no more. */
  next: AuditCursor | null;
}

export const AUDIT_PAGE_SIZE = 50;

/**
 * Rows of a workspace, from newest to oldest by the database time and, at the same time, by `id`,
 * `limit` at a time. The next page starts right after the last row (`after`), without repeating or
 * losing rows even if several have the same time.
 */
export async function listAudit(
  db: DatabaseExecutor,
  filter: AuditFilter,
  options: { limit?: number; after?: AuditCursor } = {},
): Promise<AuditPage> {
  const limit = Math.min(Math.max(options.limit ?? AUDIT_PAGE_SIZE, 1), 200);
  const conditions: (SQL | undefined)[] = [eq(auditLog.workspaceId, filter.workspaceId)];
  if (filter.action) conditions.push(eq(auditLog.action, filter.action));
  if (filter.actorId) conditions.push(eq(auditLog.actorId, filter.actorId));
  if (filter.from) conditions.push(gte(auditLog.at, filter.from));
  if (filter.to) conditions.push(lt(auditLog.at, filter.to));
  if (options.after) {
    if (!isAuditCursor(options.after)) throw new TypeError("Cursor de auditoría mal formado");
    // Row comparison: it follows the order of the index (workspace, at, id) and does not lose those
    // that tie on `at`. The cursor text goes in with its microseconds, without going through a
    // `Date`.
    conditions.push(
      sql`(${auditLog.at}, ${auditLog.id}) < (${options.after.at}::timestamptz, ${options.after.id}::uuid)`,
    );
  }
  const found = await db
    .select({
      id: auditLog.id,
      at: auditLog.at,
      // The exact time of the row, as text, for the cursor. `at time zone` and `to_char` do not
      // depend on the session's time zone.
      cursorAt: sql<string>`to_char(${auditLog.at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      action: auditLog.action,
      entityType: auditLog.entityType,
      entityId: auditLog.entityId,
      before: auditLog.before,
      after: auditLog.after,
      ip: auditLog.ip,
      actorId: auditLog.actorId,
      actorName: user.name,
      actorEmail: user.email,
    })
    .from(auditLog)
    .leftJoin(user, eq(user.id, auditLog.actorId))
    .where(and(...conditions))
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(limit + 1);
  const page = found.slice(0, limit);
  const last = page[page.length - 1];
  const rows = page.map(({ cursorAt: _cursorAt, ...row }) => row);
  return { rows, next: found.length > limit && last ? { at: last.cursorAt, id: last.id } : null };
}

/** People who appear as author in the log of a workspace, for the filter. */
export async function listAuditActors(
  db: DatabaseExecutor,
  workspaceId: string,
): Promise<{ id: string; name: string; email: string }[]> {
  return db
    .selectDistinct({ id: user.id, name: user.name, email: user.email })
    .from(auditLog)
    .innerJoin(user, eq(user.id, auditLog.actorId))
    .where(eq(auditLog.workspaceId, workspaceId))
    .orderBy(user.name, user.email);
}
