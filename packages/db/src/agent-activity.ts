/**
 * What the app knows about the agents that come in through the door (F2b task 12, ADR 0281): the
 * switch and the limits of each workspace, the note of each call and what had no turn.
 *
 * Nothing here stores an input or a value of the data. A call carries the keyed fingerprint of what
 * was sent and the identifiers of what was read.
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

// ── Switch and limits ───────────────────────────────────────────────────────────────

/**
 * What is stored for a workspace. Without a row, or with the workspace deleted, the door is off.
 */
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
 * Stores what changes of the switch and the limits, and returns how they were: what is not passed
 * stays as it is, so two people changing two things at once do not undo each other. Pass the
 * transaction of the change along with its audit row. The prior read takes the row with a lock, so
 * two changes at once end up one before the other and each one notes what it really replaced.
 */
export async function saveAgentSettings(
  db: DatabaseExecutor,
  input: { workspaceId: string; userId: string; settings: Partial<AgentSettings> },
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
    .set({ ...settings, updatedBy: userId })
    .where(eq(agentSettings.workspaceId, workspaceId));
  return before ?? AGENT_SETTINGS_OFF;
}

// ── 24-hour cap ────────────────────────────────────────────────────────────────────

export type DailyTurn = { granted: true } | { granted: false; retryAfterSeconds: number };

/**
 * Counts a call against the 24-hour cap of a grant. A single statement on the grant's row: two
 * calls at once do not go over the cap. The window opens with the first call and closes 24 hours
 * later, with the database time.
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

// ── The note of each call ─────────────────────────────────────────────────────────────

export interface AgentCallStart {
  id: string;
  workspaceId: string;
  userId: string;
  grantId: string | null;
  tool: string | null;
  effect: string | null;
  inputFingerprint: string;
}

/** Notes down that a call started. If it fails, the call is not made. */
export async function recordAgentCallStart(
  db: DatabaseExecutor,
  call: AgentCallStart,
): Promise<void> {
  await db.insert(agentCall).values({
    ...call,
    // The name is copied: the grant may be deleted and the activity has to stay readable.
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

/** Completes the note of a call. Only one that has not ended yet: an ending is never rewritten. */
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

/** Adds a held-back call to the count of its minute. Never one row per call. */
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

// ── The activity ────────────────────────────────────────────────────────────────────────

export interface AgentCallFilter {
  workspaceId: string;
  grantId?: string;
  outcome?: AgentCallOutcome | "unfinished";
  tool?: string;
  /** The effect of the tool (`TOOL_EFFECTS` of `@mixto/tools`). */
  effect?: string;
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
 * The calls of a workspace, from newest to oldest by the database time and, at the same time, by
 * `id`. Same cursor as the audit (ADR 0077).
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
  if (filter.effect) conditions.push(eq(agentCall.effect, filter.effect));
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

export interface AgentUseRow {
  /** Null: the app's own agent, which enters without a key. */
  grantId: string | null;
  tool: string | null;
  effect: string | null;
  calls: number;
  /** Those that ended well. */
  succeeded: number;
  /** Rows read among all of them. */
  rows: number;
  firstAt: Date;
}

/**
 * What each grant did in the last days, added up by tool. It goes by the workspace index: with a
 * million and a half calls stored, half a million of them in the window, it takes 0.2 s.
 */
export async function summarizeAgentUse(
  db: DatabaseExecutor,
  workspaceId: string,
  days: number,
): Promise<AgentUseRow[]> {
  const rows = await db
    .select({
      grantId: agentCall.grantId,
      tool: agentCall.tool,
      effect: agentCall.effect,
      calls: sql<number>`count(*)::int`,
      succeeded: sql<number>`(count(*) filter (where ${agentCall.outcome} = 'ok'))::int`,
      // A sum of integers is a bigint, which arrives as text.
      rows: sql<string>`coalesce(sum(${agentCall.rows}), 0)`,
      firstAt: sql<Date>`min(${agentCall.startedAt})`,
    })
    .from(agentCall)
    .where(
      and(
        eq(agentCall.workspaceId, workspaceId),
        sql`${agentCall.startedAt} > clock_timestamp() - make_interval(days => ${days})`,
      ),
    )
    .groupBy(agentCall.grantId, agentCall.tool, agentCall.effect);
  return rows.map((row) => ({
    ...row,
    rows: Number(row.rows),
    firstAt: new Date(row.firstAt),
  }));
}

export interface LimitedSummaryRow {
  subjectId: string;
  grantName: string | null;
  tool: string;
  reason: AgentLimitReason;
  calls: number;
  lastMinute: Date;
}

/** What was held back in the last 24 hours, added up by grant, tool and reason. */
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

/** Grants that appear in the activity, for the filter. */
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

// ── Cleanup ────────────────────────────────────────────────────────────────────────────

/**
 * Deletes what went past the retention of its workspace (the one it set, or
 * `AGENT_CALL_RETENTION_DAYS_DEFAULT`): the call notes and the counts of what was held back. With
 * the database time. It also deletes the 24-hour windows that have already closed. Returns how many
 * notes went away.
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
