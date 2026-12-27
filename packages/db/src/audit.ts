/**
 * Registro de auditoría: escribir una fila y consultarlas. La fila se escribe con la misma
 * transacción que hace el cambio: si el cambio se deshace, la fila también; si el cambio queda,
 * la fila queda. La tabla es solo inserción (migración 0001).
 *
 * La hora de la fila (`at`) la pone la base con `now()`, el inicio de la transacción: ningún
 * proceso la escribe. Dos filas de una misma transacción tienen la misma hora y se desempatan por
 * `id`. La lista se ordena por (`at`, `id`) y no solo por `id` (ADR 0077).
 */
import { type AuditAction, isUuid, redact } from "@mixto/core";
import { and, desc, eq, gte, lt, type SQL, sql } from "drizzle-orm";
import type { DatabaseExecutor } from "./client";
import { auditLog, user } from "./schema";

export interface AuditEntry {
  workspaceId: string;
  /** Quién hizo el cambio. Vacío cuando no lo hizo una persona (por ejemplo, una tarea). */
  actorId: string | null;
  action: AuditAction;
  entityType: string;
  entityId?: string | null;
  /** Cómo estaba y cómo quedó. Se limpian de secretos antes de guardarse. */
  before?: unknown;
  after?: unknown;
  ip?: string | null;
}

/** Escribe una fila. Pasar la transacción del cambio, no la base, para que vayan juntos. */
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
  /** Desde esta hora, incluida. */
  from?: Date;
  /** Hasta esta hora, excluida. */
  to?: Date;
}

/**
 * Dónde seguir. El orden de la lista es el de la hora que la base guardó en la fila (`at`) y, a
 * igual hora, el del `id`, de la más nueva a la más vieja (ADR 0077). El `id` es un UUID v7 hecho
 * con el reloj de cada proceso: sirve para desempatar, no para ordenar, porque con dos instancias
 * y relojes desfasados no sigue la hora de la base.
 *
 * `at` va como texto y no como `Date`: Postgres guarda microsegundos y una fecha de JavaScript
 * solo milisegundos. Un cursor redondeado a milisegundos dejaría fuera las filas que caen en el
 * mismo milisegundo y un poco después. El texto es `AAAA-MM-DDTHH:MM:SS.ffffffZ`, con seis
 * decimales, y lo escribe la propia base.
 */
export interface AuditCursor {
  at: string;
  id: string;
}

const CURSOR_AT = /^[12]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Si `at` es una hora real en el formato del cursor (rechaza un 30 de febrero). */
function isCursorTime(at: string): boolean {
  if (!CURSOR_AT.test(at)) return false;
  const millis = `${at.slice(0, 23)}Z`;
  const parsed = Date.parse(millis);
  return !Number.isNaN(parsed) && new Date(parsed).toISOString() === millis;
}

/** Si el valor es un cursor completo y bien formado. */
export function isAuditCursor(value: unknown): value is AuditCursor {
  if (typeof value !== "object" || value === null) return false;
  const { at, id } = value as Partial<Record<keyof AuditCursor, unknown>>;
  return typeof at === "string" && isCursorTime(at) && isUuid(id);
}

/** El cursor como un solo texto, para ponerlo en una dirección. */
export function encodeAuditCursor(cursor: AuditCursor): string {
  return `${cursor.at}_${cursor.id}`;
}

/**
 * Lee un cursor de una dirección. Devuelve nada si no es un cursor completo: uno de antes (solo el `id`), uno cortado o uno inventado. Quien lo llama decide qué hacer: la pantalla
 * vuelve al principio y lo avisa.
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
  /** Dónde sigue la página siguiente, o nada si no hay más. */
  next: AuditCursor | null;
}

export const AUDIT_PAGE_SIZE = 50;

/**
 * Filas de un espacio, de la más nueva a la más vieja por la hora de la base y, a igual hora, por
 * `id`, de a `limit`. La página siguiente empieza justo después de la última fila (`after`), sin
 * repetir ni perder filas aunque varias tengan la misma hora.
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
    // Comparación de fila: sigue el orden del índice (espacio, at, id) y no pierde a las que
    // empatan en `at`. El texto del cursor entra con sus microsegundos, sin pasar por un `Date`.
    conditions.push(
      sql`(${auditLog.at}, ${auditLog.id}) < (${options.after.at}::timestamptz, ${options.after.id}::uuid)`,
    );
  }
  const found = await db
    .select({
      id: auditLog.id,
      at: auditLog.at,
      // La hora exacta de la fila, en texto, para el cursor. `at time zone` y `to_char` no
      // dependen de la zona horaria de la sesión.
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

/** Personas que aparecen como autor en el registro de un espacio, para el filtro. */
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
