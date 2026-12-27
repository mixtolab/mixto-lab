/**
 * Ejecuta las tareas vencidas. Lo llama el punto de entrada `/api/internal/tick` cada vez que
 * el programador de la instalación lo pide; no hay proceso residente.
 *
 * Reglas:
 * - Una tarea vencida la toma una sola instancia. Se toma con un bloqueo de fila
 *   (`FOR UPDATE SKIP LOCKED`) y, en la misma transacción, se anota su corrida y se mueve su
 *   próximo turno. Diez instancias que reciben la llamada a la vez dejan una sola corrida.
 * - Una tarea no se pisa consigo misma: mientras tenga una corrida abierta no se vuelve a tomar.
 * - No se pone al día: si nadie llamó durante una hora, la tarea corre una vez y sigue en el
 *   turno siguiente.
 * - Una corrida que falla, que pasa su tiempo máximo o cuyo proceso se cayó queda como
 *   fallida, con el motivo. Nunca como exitosa.
 * - Una instancia solo toma los tipos de tarea que conoce: durante una actualización, una
 *   versión vieja no toma (ni da por fallida) una tarea nueva.
 * - Lo que una corrida le pide a la base lleva el plazo de lo largo (ADR 0088).
 */
import { createLogger, type Logger, redact, uuidv7 } from "@mixto/core";
import { type Database, job, jobRun, withQueryDeadline } from "@mixto/db";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { nextRunAfter, parseSchedule } from "./schedule";

export interface JobContext {
  db: Database;
  /** La hora en que se tomó la corrida. */
  now: Date;
  /** Se activa cuando la corrida pasa su tiempo máximo. */
  signal: AbortSignal;
  logger: Logger;
  job: { id: string; kind: string; workspaceId: string | null; payload: unknown };
}

export interface JobDefinition {
  kind: string;
  /** Tiempo máximo de una corrida. Por defecto, 5 minutos. */
  maxDurationMs?: number;
  run(context: JobContext): Promise<void>;
}

export interface RunDueJobsOptions {
  /** Hora de la llamada. Sin ella se usa la de la base, igual para todas las instancias. */
  now?: Date;
  /** Cuántas tareas toma una llamada como máximo. Por defecto, 20. */
  maxJobs?: number;
  logger?: Logger;
}

export interface TickResult {
  /** Corridas tomadas en esta llamada. */
  started: number;
  succeeded: number;
  failed: number;
  /** Corridas abiertas de procesos que se cayeron, cerradas como fallidas. */
  abandoned: number;
}

export const DEFAULT_MAX_DURATION_MS = 5 * 60_000;
/** Margen antes de dar por caída una corrida abierta que pasó su tiempo máximo. */
export const ABANDON_GRACE_MS = 60_000;
const MAX_ERROR_LENGTH = 1000;

class JobTimeout extends Error {
  constructor(ms: number) {
    super(`Job run exceeded its maximum duration of ${ms} ms`);
    this.name = "JobTimeout";
  }
}

/** Motivo de una corrida fallida, sin los valores de una consulta ni secretos en direcciones. */
export function describeFailure(error: unknown): string {
  const clean = redact(error);
  const text =
    typeof clean === "object" && clean !== null && "message" in clean
      ? `${"name" in clean ? String(clean.name) : "Error"}: ${String(clean.message)}`
      : String(clean);
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text;
}

/** La hora de la base: la misma para todas las instancias. */
export async function databaseNow(db: Database): Promise<Date> {
  const result = await db.execute<{ now: Date | string }>(sql`select now() as now`);
  const value = result.rows[0]?.now;
  return value instanceof Date ? value : new Date(String(value));
}

interface Claimed {
  runId: string;
  definition: JobDefinition;
  job: JobContext["job"];
}

export async function runDueJobs(
  db: Database,
  definitions: readonly JobDefinition[],
  options: RunDueJobsOptions = {},
): Promise<TickResult> {
  const logger = options.logger ?? createLogger();
  const at = options.now ?? (await databaseNow(db));
  const byKind = new Map(definitions.map((d) => [d.kind, d]));
  const result: TickResult = { started: 0, succeeded: 0, failed: 0, abandoned: 0 };
  if (byKind.size === 0) return result;

  // 1. Cierra las corridas abiertas de procesos que se cayeron.
  for (const definition of byKind.values()) {
    const limit = (definition.maxDurationMs ?? DEFAULT_MAX_DURATION_MS) + ABANDON_GRACE_MS;
    const closed = await db
      .update(jobRun)
      .set({
        status: "failed",
        finishedAt: at,
        error: "Abandoned: the run did not finish within its maximum duration",
      })
      .where(
        and(
          eq(jobRun.status, "running"),
          lt(jobRun.startedAt, new Date(at.getTime() - limit)),
          inArray(
            jobRun.jobId,
            db.select({ id: job.id }).from(job).where(eq(job.kind, definition.kind)),
          ),
        ),
      )
      .returning({ id: jobRun.id });
    result.abandoned += closed.length;
    if (closed.length > 0) {
      logger.warn("jobs.run_abandoned", { kind: definition.kind, runs: closed.map((r) => r.id) });
    }
  }

  // 2. Toma las tareas vencidas, anota su corrida y mueve su próximo turno, todo junto.
  const claimed = await db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(job)
      .where(
        and(
          eq(job.enabled, true),
          sql`${job.nextRunAt} <= ${at.toISOString()}::timestamptz`,
          inArray(job.kind, [...byKind.keys()]),
          sql`not exists (select 1 from ${jobRun} where ${jobRun.jobId} = ${job.id} and ${jobRun.status} = 'running')`,
        ),
      )
      .orderBy(job.nextRunAt)
      .limit(options.maxJobs ?? 20)
      .for("update", { of: job, skipLocked: true });

    // El filtro de arriba mira las corridas abiertas tal como estaban al empezar la consulta.
    // Otra llamada pudo anotar una y soltar la fila justo después; como esta ya tiene la fila
    // tomada, una segunda mirada ve todo lo confirmado y nadie más puede anotar otra.
    const open =
      due.length === 0
        ? []
        : await tx
            .select({ jobId: jobRun.jobId })
            .from(jobRun)
            .where(
              and(
                eq(jobRun.status, "running"),
                inArray(
                  jobRun.jobId,
                  due.map((row) => row.id),
                ),
              ),
            );
    const busy = new Set(open.map((run) => run.jobId));

    const out: Claimed[] = [];
    for (const row of due) {
      const definition = byKind.get(row.kind);
      if (!definition || busy.has(row.id)) continue;
      const schedule = parseSchedule(row.schedule);
      if (!schedule) {
        // Una programación que no se entiende no se adivina: queda la falla y la tarea se apaga.
        await tx.update(job).set({ enabled: false, updatedAt: at }).where(eq(job.id, row.id));
        await tx.insert(jobRun).values({
          jobId: row.id,
          startedAt: at,
          finishedAt: at,
          status: "failed",
          error: `Invalid schedule "${row.schedule}": the job was disabled`,
        });
        result.failed += 1;
        logger.error("jobs.invalid_schedule", { jobId: row.id, kind: row.kind });
        continue;
      }
      const runId = uuidv7();
      await tx
        .update(job)
        .set({ nextRunAt: nextRunAfter(schedule, at), updatedAt: at })
        .where(eq(job.id, row.id));
      await tx
        .insert(jobRun)
        .values({ id: runId, jobId: row.id, startedAt: at, status: "running" });
      out.push({
        runId,
        definition,
        job: { id: row.id, kind: row.kind, workspaceId: row.workspaceId, payload: row.payload },
      });
    }
    return out;
  });
  result.started = claimed.length;

  // 3. Corre lo tomado. Cada corrida cierra la suya, aunque falle o se pase de tiempo.
  const startedAt = performance.now();
  const finishedAt = () => new Date(at.getTime() + Math.round(performance.now() - startedAt));
  await Promise.all(
    claimed.map(async ({ runId, definition, job: claimedJob }) => {
      const maxMs = definition.maxDurationMs ?? DEFAULT_MAX_DURATION_MS;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new JobTimeout(maxMs));
        }, maxMs);
      });
      let error: unknown;
      let ok = false;
      try {
        await Promise.race([
          // Lo que la tarea le pida a la base lleva el plazo de lo largo (ADR 0088): una tarea
          // borra o carga de a mucho, y no puede caer por el plazo pensado para una petición.
          withQueryDeadline("long", () =>
            definition.run({ db, now: at, signal: controller.signal, logger, job: claimedJob }),
          ),
          timeout,
        ]);
        ok = true;
      } catch (caught) {
        error = caught;
      } finally {
        clearTimeout(timer);
      }
      const closed = await db
        .update(jobRun)
        .set(
          ok
            ? { status: "succeeded", finishedAt: finishedAt() }
            : { status: "failed", finishedAt: finishedAt(), error: describeFailure(error) },
        )
        // Si otra llamada ya la dio por caída, se respeta: no pasa a exitosa.
        .where(and(eq(jobRun.id, runId), eq(jobRun.status, "running")))
        .returning({ id: jobRun.id });
      if (ok && closed.length > 0) {
        result.succeeded += 1;
      } else {
        result.failed += 1;
        logger.error("jobs.run_failed", {
          jobId: claimedJob.id,
          kind: claimedJob.kind,
          runId,
          error: ok ? "closed as abandoned by another call" : error,
        });
      }
    }),
  );
  return result;
}
