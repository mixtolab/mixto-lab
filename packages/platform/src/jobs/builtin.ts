/**
 * Tareas de la instalación que existen desde F0:
 * - `heartbeat` (latido), cada minuto: prueba que el programador llama y que la base responde.
 *   Su rastro son sus corridas en `job_run`.
 * - `housekeeping` (limpieza), cada hora: borra lo que ya no sirve para que las tablas no
 *   crezcan sin fin.
 *
 * Cada llamada además deja lista la comprobación de la llave maestra (`ensureKeyCheck`) y, si la
 * llave es la correcta, vuelve a sellar un lote de secretos guardados con una llave anterior
 * (`resealConnectionSecrets`).
 */
import {
  type Logger,
  SESSION_MAX_AGE_HOURS_LIMIT,
  SESSION_PENDING_EXPIRES_AT_MS,
  type SecretBox,
  uuidv7,
} from "@mixto/core";
import {
  agentGrant,
  type Database,
  invitation,
  job,
  jobRun,
  passwordReset,
  pruneAgentActivity,
  pruneThrottle,
  session,
} from "@mixto/db";
import { and, eq, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { Cache } from "../cache/types";
import type { FileStore } from "../files/types";
import { pruneResultFiles } from "../result-cache/result-cache";
import { ensureKeyCheck } from "../secrets/key-check";
import { resealConnectionSecrets } from "../secrets/reseal";
import { closePruneDays, pruneQueryRuns } from "./query-run-prune";
import { databaseNow, type JobDefinition, runDueJobs, type TickResult } from "./runner";

export const HEARTBEAT = "heartbeat";
export const HOUSEKEEPING = "housekeeping";

/** Tipo y programación de cada tarea de la instalación. */
export const INSTALLATION_JOBS: readonly { kind: string; schedule: string }[] = [
  { kind: HEARTBEAT, schedule: "every 1m" },
  { kind: HOUSEKEEPING, schedule: "every 1h" },
];

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** Cuánto se guarda cada cosa antes de que la limpieza la borre. */
export const RETENTION = {
  succeededRunsMs: 7 * DAY,
  failedRunsMs: 30 * DAY,
  /** Invitaciones no aceptadas, contado desde que vencieron. */
  expiredInvitationsMs: 30 * DAY,
  /** Llaves de agentes que ya no valen, contado desde que vencieron o se revocaron (ADR 0259). */
  endedAgentGrantsMs: 30 * DAY,
  /** Restos de escrituras de archivos cortadas. Una escritura dura segundos. */
  tempFilesMs: DAY,
  /**
   * Sesiones que nacieron pendientes y no quedaron vigentes (ADR 0112): una entrada que se cortó
   * entre escribir la fila y activarla. Contado desde que se escribió. Una entrada activa su fila
   * dentro de la misma petición; un año (la vida máxima más larga que se puede configurar) es un
   * margen que ninguna petición alcanza. Eso se supone: si una activación llegara después de esta
   * limpieza, no encuentra su fila y la entrada se rechaza, sin perder nada.
   */
  pendingSessionsMs: SESSION_MAX_AGE_HOURS_LIMIT * HOUR,
  /**
   * Cuentas de intentos (`auth_throttle`) sin bloqueo vigente, contado desde su último intento.
   * Tiene que ser más largo que la ventana más larga de quienes cuentan (hoy, una hora): pasado
   * ese tiempo la fila ya no suma a ninguna serie. La app comprueba esa relación en sus pruebas.
   */
  throttleMs: 2 * HOUR,
  /**
   * El historial de ejecuciones (`query_run`), contado desde que se anotó cada una. Es el valor
   * por defecto; la instalación lo cambia con `QUERY_RUN_RETENTION_DAYS` (ADR 0043).
   */
  queryRunsMs: 90 * DAY,
} as const;

export const heartbeatJob: JobDefinition = {
  kind: HEARTBEAT,
  maxDurationMs: 30_000,
  async run({ db }) {
    await db.execute(sql`select 1`);
  },
};

export interface HousekeepingResult {
  sessions: number;
  invitations: number;
  passwordResets: number;
  agentGrants: number;
  throttles: number;
  runs: number;
  cacheEntries: number;
  tempFiles: number;
  /** Archivos de resultados grandes de la caché que ya no tienen su entrada (ADR 0041). */
  resultFiles: number;
  /** Filas del historial de ejecuciones que pasaron su retención (ADR 0043). */
  queryRuns: number;
  /** Notas de llamadas de agentes que pasaron su retención (ADR 0281). */
  agentCalls: number;
}

export async function housekeeping(
  db: Database,
  cache: Cache | undefined,
  now: Date,
  files?: FileStore,
  queryRunsMs: number = RETENTION.queryRunsMs,
  logger?: Logger,
  signal?: AbortSignal,
): Promise<HousekeepingResult> {
  const before = (ms: number) => new Date(now.getTime() - ms);
  const pending = new Date(SESSION_PENDING_EXPIRES_AT_MS);
  const sessions = await db
    .delete(session)
    .where(
      and(
        lt(session.expiresAt, now),
        or(
          ne(session.expiresAt, pending),
          lt(session.createdAt, before(RETENTION.pendingSessionsMs)),
        ),
      ),
    )
    .returning({ id: session.id });
  const invitations = await db
    .delete(invitation)
    .where(
      and(
        isNull(invitation.acceptedAt),
        lt(invitation.expiresAt, before(RETENTION.expiredInvitationsMs)),
      ),
    )
    .returning({ id: invitation.id });
  // Un enlace para cambiar la contraseña vencido no sirve para nada: se borra apenas vence.
  const passwordResets = await db
    .delete(passwordReset)
    .where(lt(passwordReset.expiresAt, now))
    .returning({ id: passwordReset.id });
  // `least` salta los nulos: el fin es la revocación o el vencimiento, lo que pasó primero.
  const agentGrants = await db
    .delete(agentGrant)
    .where(
      lt(
        sql`least(${agentGrant.revokedAt}, ${agentGrant.expiresAt})`,
        before(RETENTION.endedAgentGrantsMs).toISOString(),
      ),
    )
    .returning({ id: agentGrant.id });
  // Las pantallas públicas (entrar, pedir la recuperación) dejan una fila por cada correo y
  // dirección que prueban, exista o no la cuenta. Sin esto la tabla crecería sin tope.
  const throttles = await pruneThrottle(db, before(RETENTION.throttleMs), now);
  const succeeded = await db
    .delete(jobRun)
    .where(
      and(eq(jobRun.status, "succeeded"), lt(jobRun.startedAt, before(RETENTION.succeededRunsMs))),
    )
    .returning({ id: jobRun.id });
  const failed = await db
    .delete(jobRun)
    .where(and(eq(jobRun.status, "failed"), lt(jobRun.startedAt, before(RETENTION.failedRunsMs))))
    .returning({ id: jobRun.id });
  const cacheEntries = cache ? await cache.prune() : 0;
  const tempFiles = files?.prune ? await files.prune(before(RETENTION.tempFilesMs)) : 0;
  const resultFiles = cache && files ? await pruneResultFiles(cache, files) : 0;
  // La señal de corte llega hasta los lotes: una corrida que el programador dio por fallida deja
  // de borrar (ADR 0135).
  const pruneOptions = { ...(logger ? { logger } : {}), ...(signal ? { signal } : {}) };
  const queryRuns = await pruneQueryRuns(db, now, queryRunsMs, pruneOptions);
  const agentCalls = await pruneAgentActivity(db, now);
  // Los días que ya terminaron dejan su fila de auditoría (una por día y por espacio, ADR 0116).
  await closePruneDays(db, now, pruneOptions);
  return {
    sessions: sessions.length,
    invitations: invitations.length,
    passwordResets: passwordResets.length,
    agentGrants: agentGrants.length,
    throttles,
    runs: succeeded.length + failed.length,
    cacheEntries,
    tempFiles,
    resultFiles,
    queryRuns,
    agentCalls,
  };
}

export function housekeepingJob(
  cache?: Cache,
  files?: FileStore,
  queryRunsMs: number = RETENTION.queryRunsMs,
): JobDefinition {
  return {
    kind: HOUSEKEEPING,
    maxDurationMs: 5 * 60_000,
    async run({ db, now, logger, signal }) {
      const removed = await housekeeping(db, cache, now, files, queryRunsMs, logger, signal);
      logger.info("jobs.housekeeping", { removed });
    },
  };
}

/** Una tarea que suma la app a las de la instalación, con su programación (ADR 0043). */
export interface AppJob {
  schedule: string;
  definition: JobDefinition;
}

export interface InstallationJobsOptions {
  cache?: Cache;
  files?: FileStore;
  /** Cuánto se guarda el historial de ejecuciones. Por defecto, `RETENTION.queryRunsMs`. */
  queryRunsMs?: number;
  /**
   * Tareas de la app (el precalentado, la limpieza de subidas). Corren por la misma cola que las
   * de la instalación: `job` y `job_run`, con su toma exclusiva y su tiempo máximo.
   */
  appJobs?: readonly AppJob[];
}

/** Las definiciones de las tareas de la instalación, listas para el punto de entrada. */
export function installationJobs(options: InstallationJobsOptions = {}): JobDefinition[] {
  return [
    heartbeatJob,
    housekeepingJob(options.cache, options.files, options.queryRunsMs),
    ...(options.appJobs ?? []).map((appJob) => appJob.definition),
  ];
}

/**
 * Deja creadas las tareas de la instalación que falten. Se puede llamar en cada llamada al
 * punto de entrada: si ya existen no hace nada, y dos llamadas a la vez dejan una sola fila.
 */
export async function ensureInstallationJobs(
  db: Database,
  now: Date,
  appJobs: readonly AppJob[] = [],
): Promise<void> {
  const all = [
    ...INSTALLATION_JOBS,
    ...appJobs.map((appJob) => ({ kind: appJob.definition.kind, schedule: appJob.schedule })),
  ];
  for (const { kind, schedule } of all) {
    await db.execute(sql`
      insert into ${job} (id, kind, schedule, next_run_at)
      values (${uuidv7()}, ${kind}, ${schedule}, ${now.toISOString()}::timestamptz)
      on conflict (kind) where workspace_id is null do nothing`);
  }
}

export interface TickOptions extends InstallationJobsOptions {
  /** La caja de los secretos guardados. Con ella, cada llamada deja lista la comprobación. */
  secretBox?: SecretBox;
  /** Hora de la llamada. Sin ella se usa la de la base. */
  now?: Date;
  logger?: Logger;
}

async function resealBatch(db: Database, box: SecretBox, logger?: Logger): Promise<void> {
  try {
    const result = await resealConnectionSecrets(db, box, { origin: "tick" });
    // Otra instancia tiene el turno del lote: lo hará ella, o la siguiente llamada.
    if (result.busy) return;
    if (result.resealed > 0) logger?.info("secrets.resealed", { ...result });
    if (result.failed > 0) logger?.warn("secrets.reseal_failed", { ...result });
  } catch (error) {
    logger?.error("secrets.reseal_error", { error });
  }
}

/** Lo que hace cada llamada al punto de entrada de tareas. */
export async function tick(db: Database, options: TickOptions = {}): Promise<TickResult> {
  const now = options.now ?? (await databaseNow(db));
  await ensureInstallationJobs(db, now, options.appJobs);
  if (options.secretBox) {
    const keyCheck = await ensureKeyCheck(db, options.secretBox);
    // La llave de la instalación no abre lo que guardó: se avisa en cada llamada, sin
    // detener las tareas. La guía de restauración dice qué hacer.
    if (keyCheck === "mismatch") options.logger?.error("secrets.key_mismatch");
    // Con la llave correcta, un lote de lo que quedó sellado con una llave anterior pasa a la
    // de hoy. Una falla aquí no detiene las tareas.
    else await resealBatch(db, options.secretBox, options.logger);
  }
  const run = { now, ...(options.logger ? { logger: options.logger } : {}) };
  const jobs: InstallationJobsOptions = {
    ...(options.cache ? { cache: options.cache } : {}),
    ...(options.files ? { files: options.files } : {}),
    ...(options.queryRunsMs === undefined ? {} : { queryRunsMs: options.queryRunsMs }),
    ...(options.appJobs ? { appJobs: options.appJobs } : {}),
  };
  return runDueJobs(db, installationJobs(jobs), run);
}
