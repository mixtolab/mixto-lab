/**
 * Lo que la app sabe de los agentes que entran por la puerta (F2b tarea 12, ADR 0281): el
 * interruptor y los límites de cada espacio, la nota de cada llamada y lo que no tuvo turno.
 *
 * Nada de aquí guarda una entrada ni un valor de los datos. Una llamada lleva la huella con llave
 * de lo que se mandó y los identificadores de lo que se leyó.
 */
import {
  AGENT_CALL_RETENTION_DAYS_DEFAULT,
  AGENT_CALLS_WINDOW_MS,
  AGENT_SETTINGS_OFF,
  type AgentCallOutcome,
  type AgentLimitReason,
  type AgentSettings,
} from "@mixto/core";
import { and, desc, eq, isNull, lt, type SQL, sql } from "drizzle-orm";
import { type AuditCursor, isAuditCursor } from "./audit";
import type { DatabaseExecutor } from "./client";
import {
  agentCall,
  agentCallLimited,
  agentCallWindow,
  agentGrant,
  agentSettings,
  user,
} from "./schema";

// ── Interruptor y límites ───────────────────────────────────────────────────────────────

/** Lo guardado de un espacio. Sin fila, o con el espacio borrado, la puerta está apagada. */
export async function getAgentSettings(
  db: DatabaseExecutor,
  workspaceId: string,
): Promise<AgentSettings> {
  const [row] = await db
    .select({
      enabled: agentSettings.enabled,
      callsPerDay: agentSettings.callsPerDay,
      retentionDays: agentSettings.retentionDays,
    })
    .from(agentSettings)
    .where(eq(agentSettings.workspaceId, workspaceId));
  return row ?? AGENT_SETTINGS_OFF;
}

/**
 * Guarda el interruptor y los límites, y devuelve cómo estaban. Pasar la transacción del cambio
 * junto con su fila de auditoría. La lectura previa toma la fila con candado, así dos cambios a la
 * vez quedan uno antes del otro y cada uno anota lo que de verdad reemplazó.
 */
export async function saveAgentSettings(
  db: DatabaseExecutor,
  input: { workspaceId: string; userId: string; settings: AgentSettings },
): Promise<AgentSettings> {
  const { workspaceId, userId, settings } = input;
  await db
    .insert(agentSettings)
    .values({ workspaceId, enabled: false })
    .onConflictDoNothing({ target: agentSettings.workspaceId });
  const [before] = await db
    .select({
      enabled: agentSettings.enabled,
      callsPerDay: agentSettings.callsPerDay,
      retentionDays: agentSettings.retentionDays,
    })
    .from(agentSettings)
    .where(eq(agentSettings.workspaceId, workspaceId))
    .for("update");
  await db
    .update(agentSettings)
    .set({
      enabled: settings.enabled,
      callsPerDay: settings.callsPerDay,
      retentionDays: settings.retentionDays,
      updatedBy: userId,
    })
    .where(eq(agentSettings.workspaceId, workspaceId));
  return before ?? AGENT_SETTINGS_OFF;
}

// ── Tope de 24 horas ────────────────────────────────────────────────────────────────────

export type DailyTurn = { granted: true } | { granted: false; retryAfterSeconds: number };

/**
 * Cuenta una llamada contra el tope de 24 horas de una autorización. Una sola sentencia sobre la
 * fila de la autorización: dos llamadas a la vez no pasan del tope. La ventana abre con la primera
 * llamada y se cierra 24 horas después, con la hora de la base.
 */
export async function takeDailyCall(
  db: DatabaseExecutor,
  input: { subjectId: string; workspaceId: string; max: number },
): Promise<DailyTurn> {
  const windowMs = AGENT_CALLS_WINDOW_MS;
  const expired = sql`${agentCallWindow.startedAt} <= clock_timestamp() - make_interval(secs => ${windowMs / 1000})`;
  const taken = await db
    .insert(agentCallWindow)
    .values({
      subjectId: input.subjectId,
      workspaceId: input.workspaceId,
      startedAt: sql`clock_timestamp()`,
      calls: 1,
    })
    .onConflictDoUpdate({
      target: agentCallWindow.subjectId,
      set: {
        startedAt: sql`case when ${expired} then clock_timestamp() else ${agentCallWindow.startedAt} end`,
        calls: sql`case when ${expired} then 1 else ${agentCallWindow.calls} + 1 end`,
      },
      setWhere: sql`${expired} or ${agentCallWindow.calls} < ${input.max}`,
    })
    .returning({ calls: agentCallWindow.calls });
  if (taken.length > 0) return { granted: true };
  const [window] = await db
    .select({
      seconds: sql<number>`extract(epoch from (${agentCallWindow.startedAt} + make_interval(secs => ${windowMs / 1000}) - clock_timestamp()))`,
    })
    .from(agentCallWindow)
    .where(eq(agentCallWindow.subjectId, input.subjectId));
  return {
    granted: false,
    retryAfterSeconds: Math.max(1, Math.ceil(Number(window?.seconds ?? 1))),
  };
}

// ── La nota de cada llamada ─────────────────────────────────────────────────────────────

export interface AgentCallStart {
  id: string;
  workspaceId: string;
  userId: string;
  grantId: string | null;
  tool: string | null;
  effect: string | null;
  inputFingerprint: string;
}

/** Anota que una llamada empezó. Si falla, la llamada no se hace. */
export async function recordAgentCallStart(
  db: DatabaseExecutor,
  call: AgentCallStart,
): Promise<void> {
  await db.insert(agentCall).values({
    ...call,
    // El nombre se copia: la autorización puede borrarse y la actividad tiene que seguir legible.
    grantName:
      call.grantId === null
        ? null
        : sql<
            string | null
          >`(select ${agentGrant.name} from ${agentGrant} where ${agentGrant.id} = ${call.grantId})`,
  });
}

export interface AgentCallEnd {
  id: string;
  outcome: AgentCallOutcome;
  reason: string | null;
  durationMs: number;
  replyBytes: number;
  rows: number;
  cut: boolean;
  uncertain: boolean;
  sources: readonly { kind: string; id: string }[];
}

/** Completa la nota de una llamada. Solo una que aún no terminó: nunca se reescribe un final. */
export async function recordAgentCallEnd(db: DatabaseExecutor, end: AgentCallEnd): Promise<void> {
  const done = await db
    .update(agentCall)
    .set({
      finishedAt: sql`clock_timestamp()`,
      outcome: end.outcome,
      reason: end.reason,
      durationMs: end.durationMs,
      replyBytes: end.replyBytes,
      rows: end.rows,
      cut: end.cut,
      uncertain: end.uncertain,
      sources: [...end.sources],
    })
    .where(and(eq(agentCall.id, end.id), isNull(agentCall.outcome)))
    .returning({ id: agentCall.id });
  if (done.length === 0) throw new Error("The call has no open note to complete");
}

/** Suma una llamada frenada a la cuenta de su minuto. Nunca una fila por llamada. */
export async function countLimitedAgentCall(
  db: DatabaseExecutor,
  call: { workspaceId: string; subjectId: string; tool: string | null; reason: AgentLimitReason },
): Promise<void> {
  await db
    .insert(agentCallLimited)
    .values({
      workspaceId: call.workspaceId,
      subjectId: call.subjectId,
      tool: call.tool ?? "",
      reason: call.reason,
      minute: sql`date_trunc('minute', clock_timestamp())`,
      calls: 1,
    })
    .onConflictDoUpdate({
      target: [
        agentCallLimited.subjectId,
        agentCallLimited.tool,
        agentCallLimited.reason,
        agentCallLimited.minute,
      ],
      set: { calls: sql`${agentCallLimited.calls} + 1` },
    });
}

// ── La actividad ────────────────────────────────────────────────────────────────────────

export interface AgentCallFilter {
  workspaceId: string;
  grantId?: string;
  outcome?: AgentCallOutcome | "unfinished";
  tool?: string;
}

export interface AgentCallRow {
  id: string;
  startedAt: Date;
  finishedAt: Date | null;
  grantId: string | null;
  grantName: string | null;
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  tool: string | null;
  effect: string | null;
  outcome: AgentCallOutcome | null;
  reason: string | null;
  durationMs: number | null;
  replyBytes: number | null;
  rows: number | null;
  cut: boolean | null;
  uncertain: boolean | null;
  sources: unknown;
}

export interface AgentCallPage {
  rows: AgentCallRow[];
  next: AuditCursor | null;
}

export const AGENT_CALL_PAGE_SIZE = 50;

/**
 * Las llamadas de un espacio, de la más nueva a la más vieja por la hora de la base y, a igual
 * hora, por `id`. Mismo cursor que la auditoría (ADR 0077).
 */
export async function listAgentCalls(
  db: DatabaseExecutor,
  filter: AgentCallFilter,
  options: { limit?: number; after?: AuditCursor } = {},
): Promise<AgentCallPage> {
  const limit = Math.min(Math.max(options.limit ?? AGENT_CALL_PAGE_SIZE, 1), 200);
  const conditions: (SQL | undefined)[] = [eq(agentCall.workspaceId, filter.workspaceId)];
  if (filter.grantId) conditions.push(eq(agentCall.grantId, filter.grantId));
  if (filter.tool) conditions.push(eq(agentCall.tool, filter.tool));
  if (filter.outcome === "unfinished") conditions.push(isNull(agentCall.outcome));
  else if (filter.outcome) conditions.push(eq(agentCall.outcome, filter.outcome));
  if (options.after) {
    if (!isAuditCursor(options.after)) throw new TypeError("Cursor de actividad mal formado");
    conditions.push(
      sql`(${agentCall.startedAt}, ${agentCall.id}) < (${options.after.at}::timestamptz, ${options.after.id}::uuid)`,
    );
  }
  const found = await db
    .select({
      id: agentCall.id,
      startedAt: agentCall.startedAt,
      cursorAt: sql<string>`to_char(${agentCall.startedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      finishedAt: agentCall.finishedAt,
      grantId: agentCall.grantId,
      grantName: agentCall.grantName,
      userId: agentCall.userId,
      userName: user.name,
      userEmail: user.email,
      tool: agentCall.tool,
      effect: agentCall.effect,
      outcome: agentCall.outcome,
      reason: agentCall.reason,
      durationMs: agentCall.durationMs,
      replyBytes: agentCall.replyBytes,
      rows: agentCall.rows,
      cut: agentCall.cut,
      uncertain: agentCall.uncertain,
      sources: agentCall.sources,
    })
    .from(agentCall)
    .leftJoin(user, eq(user.id, agentCall.userId))
    .where(and(...conditions))
    .orderBy(desc(agentCall.startedAt), desc(agentCall.id))
    .limit(limit + 1);
  const page = found.slice(0, limit);
  const last = page[page.length - 1];
  const rows = page.map(({ cursorAt: _cursorAt, ...row }) => row);
  return { rows, next: found.length > limit && last ? { at: last.cursorAt, id: last.id } : null };
}

export interface LimitedSummaryRow {
  subjectId: string;
  grantName: string | null;
  tool: string;
  reason: AgentLimitReason;
  calls: number;
  lastMinute: Date;
}

/** Lo frenado en las últimas 24 horas, sumado por autorización, herramienta y motivo. */
export async function summarizeLimitedCalls(
  db: DatabaseExecutor,
  workspaceId: string,
): Promise<LimitedSummaryRow[]> {
  const rows = await db
    .select({
      subjectId: agentCallLimited.subjectId,
      grantName: agentGrant.name,
      tool: agentCallLimited.tool,
      reason: agentCallLimited.reason,
      calls: sql<number>`sum(${agentCallLimited.calls})::int`,
      lastMinute: sql<Date>`max(${agentCallLimited.minute})`,
    })
    .from(agentCallLimited)
    .leftJoin(agentGrant, eq(agentGrant.id, agentCallLimited.subjectId))
    .where(
      and(
        eq(agentCallLimited.workspaceId, workspaceId),
        sql`${agentCallLimited.minute} > clock_timestamp() - interval '24 hours'`,
      ),
    )
    .groupBy(
      agentCallLimited.subjectId,
      agentGrant.name,
      agentCallLimited.tool,
      agentCallLimited.reason,
    )
    .orderBy(desc(sql`max(${agentCallLimited.minute})`));
  return rows.map((row) => ({ ...row, lastMinute: new Date(row.lastMinute) }));
}

/** Autorizaciones que aparecen en la actividad, para el filtro. */
export async function listAgentCallGrants(
  db: DatabaseExecutor,
  workspaceId: string,
): Promise<{ id: string; name: string }[]> {
  const rows = await db
    .selectDistinct({ id: agentCall.grantId, name: agentCall.grantName })
    .from(agentCall)
    .where(and(eq(agentCall.workspaceId, workspaceId), sql`${agentCall.grantId} is not null`))
    .orderBy(agentCall.grantName);
  return rows.flatMap((row) => (row.id ? [{ id: row.id, name: row.name ?? "" }] : []));
}

// ── Limpieza ────────────────────────────────────────────────────────────────────────────

/**
 * Borra lo que pasó la retención de su espacio (la que fijó, o `AGENT_CALL_RETENTION_DAYS_DEFAULT`):
 * las notas de llamadas y las cuentas de lo frenado. Con la hora de la base. Borra además las
 * ventanas de 24 horas que ya cerraron. Devuelve cuántas notas se fueron.
 */
export async function pruneAgentActivity(db: DatabaseExecutor, now: Date): Promise<number> {
  const keepDays = sql`coalesce((select ${agentSettings.retentionDays} from ${agentSettings} where ${agentSettings.workspaceId} = ${agentCall.workspaceId}), ${AGENT_CALL_RETENTION_DAYS_DEFAULT})`;
  const keepDaysLimited = sql`coalesce((select ${agentSettings.retentionDays} from ${agentSettings} where ${agentSettings.workspaceId} = ${agentCallLimited.workspaceId}), ${AGENT_CALL_RETENTION_DAYS_DEFAULT})`;
  const calls = await db
    .delete(agentCall)
    .where(
      sql`${agentCall.startedAt} < ${now.toISOString()}::timestamptz - make_interval(days => ${keepDays})`,
    )
    .returning({ id: agentCall.id });
  await db
    .delete(agentCallLimited)
    .where(
      sql`${agentCallLimited.minute} < ${now.toISOString()}::timestamptz - make_interval(days => ${keepDaysLimited})`,
    );
  await db
    .delete(agentCallWindow)
    .where(lt(agentCallWindow.startedAt, new Date(now.getTime() - AGENT_CALLS_WINDOW_MS)));
  return calls.length;
}
