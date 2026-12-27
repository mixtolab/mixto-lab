/**
 * Limpieza del historial de ejecuciones (`query_run`) y su rastro en la auditoría (ADR 0043,
 * cambiado por el ADR 0116).
 *
 * Una fila `query_run.pruned` por día y por espacio, no una por hora. Como `audit_log` es solo
 * inserción, la fila del día no se puede ir sumando: cada lote que borra historial suma lo
 * borrado al día de su espacio en `query_run_prune_day` (en la misma transacción del borrado), y
 * cuando el día termina `closePruneDays` escribe la fila de auditoría con el total y borra la del
 * día, también en una sola transacción.
 *
 * El día es la fecha del calendario en la zona horaria del espacio, leída con el lector de zonas de
 * `@mixto/core` (ADR 0187: el mismo que valida la zona al guardarse, en los ajustes del espacio y
 * en el primer arranque, y que usan las fechas relativas del motor de consultas) sobre la hora de
 * la tarea (`now`: la de la base cuando la llama `tick`). Una prueba comprueba que da lo mismo que
 * `calendarDateIn` de `@mixto/query`.
 *
 * Una zona que el lector no reconozca no puede llegar por la app (se valida al guardar), pero sí por
 * una escritura directa en la base. El dato malo de un espacio no puede parar la retención de los
 * demás: ese espacio queda **fuera de la selección** (sus filas de historial no se borran y sus
 * días no se cierran, así que no se pierde nada), los demás siguen, y el espacio saltado se
 * informa en el registro (`jobs.housekeeping.workspace_skipped`, con su id y su zona), una vez por
 * llamada. No se elige otra zona por él: en cuanto se corrige la zona, se limpia y se cierra todo
 * lo que quedó.
 */
import { type Logger, zoneClock } from "@mixto/core";
import {
  type Database,
  type DatabaseExecutor,
  queryRun,
  queryRunPruneDay,
  recordAudit,
  workspace,
} from "@mixto/db";
import { and, eq, inArray, lt, notInArray, sql } from "drizzle-orm";

const DAY_MS = 24 * 60 * 60_000;

/**
 * La fecha del calendario (`AAAA-MM-DD`) que es en una zona horaria en un instante. Una zona que no
 * existe es un `AppError` con la razón `invalid_timezone`, y un instante fuera de los años 0001 a
 * 9999 en esa zona, uno con `date_out_of_range`.
 */
export function localDay(timezone: string, instant: Date): string {
  return zoneClock(timezone).dateAt(instant.getTime());
}

/** Un espacio que la limpieza saltó: su zona horaria no la reconoce el lector de zonas. */
export interface SkippedWorkspace {
  workspaceId: string;
  timezone: string;
}

/** Cuántos espacios saltados nombra una línea del registro: el resto se cuenta, no se lista. */
const SKIPPED_LISTED = 50;

/** Los espacios cuya zona no acepta el lector de zonas, con la zona que tienen guardada. */
async function workspacesWithInvalidZone(
  db: DatabaseExecutor,
  now: Date,
): Promise<SkippedWorkspace[]> {
  const rows = await db
    .select({ workspaceId: workspace.id, timezone: workspace.timezone })
    .from(workspace);
  return rows.filter((row) => {
    try {
      localDay(row.timezone, now);
      return false;
    } catch {
      return true;
    }
  });
}

/** Dice en el registro qué espacios se saltó una limpieza, y por qué. Nunca lanza. */
function reportSkipped(
  logger: Logger | undefined,
  step: "query_run.prune" | "query_run.close_days",
  skipped: readonly SkippedWorkspace[],
): void {
  if (logger === undefined || skipped.length === 0) return;
  logger.warn("jobs.housekeeping.workspace_skipped", {
    step,
    reason: "invalid_timezone",
    count: skipped.length,
    workspaces: skipped
      .slice(0, SKIPPED_LISTED)
      .map((row) => ({ workspaceId: row.workspaceId, timezone: row.timezone.slice(0, 64) })),
  });
}

/**
 * La hora de la base en este instante (`clock_timestamp()`, no `now()`: esta última es la del
 * inicio de la transacción y la suma tiene que leerla **después** de tomar el candado).
 */
export type DatabaseClock = (tx: DatabaseExecutor) => Promise<Date>;

const databaseClock: DatabaseClock = async (tx) => {
  const result = await tx.execute<{ now: Date | string }>(sql`select clock_timestamp() as now`);
  const value = result.rows[0]?.now;
  return value instanceof Date ? value : new Date(String(value));
};

/**
 * El turno de un espacio para sumar a un día y para cerrarlo (ADR 0135): la fila del espacio,
 * tomada con `for no key update`. Lo toman las dos cosas y lo sueltan al terminar su transacción.
 * Es algo que la base nombra (ADR 0067), no un número suelto: dos espacios distintos no se
 * esperan, y quien inserta historial o auditoría del espacio (que solo toma `for key share` sobre
 * la fila) tampoco espera. Lo único que espera es otra suma, otro cierre o un cambio de los
 * ajustes del mismo espacio, que dura lo que el turno.
 */
export async function lockPruneDays(tx: DatabaseExecutor, workspaceId: string): Promise<void> {
  await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .for("no key update");
}

/** Cuántas filas del historial se borran por vuelta: la limpieza no toma una transacción enorme. */
const QUERY_RUN_PRUNE_BATCH = 5000;
/** Cuántas vueltas da una limpieza: lo que quede lo toma la hora siguiente. */
const QUERY_RUN_PRUNE_ROUNDS = 20;

/**
 * Borra del historial lo que pasó su retención y suma lo borrado al día de cada espacio. Cada
 * vuelta borra a lo más `QUERY_RUN_PRUNE_BATCH` filas y da hasta `QUERY_RUN_PRUNE_ROUNDS` vueltas:
 * lo que quede lo toma la hora siguiente. Devuelve cuántas filas borró. La fila de auditoría no
 * sale aquí: la escribe `closePruneDays` cuando el día termina.
 *
 * Un espacio con una zona que el lector de zonas no acepta queda fuera de la selección de cada
 * lote (ver arriba): si solo se lo saltara después de elegir las filas, las suyas llenarían el lote, la
 * transacción se desharía y la hora siguiente elegiría las mismas, para siempre. Sus filas no se
 * borran. `batchSize` existe para las pruebas.
 */
export async function pruneQueryRuns(
  db: Database,
  now: Date,
  retentionMs: number,
  options: {
    logger?: Logger;
    batchSize?: number;
    /** Señal de corte: activada, no empieza otro lote ni borra más (ADR 0135). */
    signal?: AbortSignal;
    /** La hora de la base con que se elige el día de una suma. Existe para las pruebas. */
    clock?: DatabaseClock;
  } = {},
): Promise<number> {
  const batchSize = options.batchSize ?? QUERY_RUN_PRUNE_BATCH;
  // Los espacios ya informados en esta llamada: el aviso no se repite en cada lote.
  const reported = new Set<string>();
  let total = 0;
  for (let round = 0; round < QUERY_RUN_PRUNE_ROUNDS; round++) {
    // La tarea que el programador dio por fallida deja de borrar (ADR 0135).
    if (options.signal?.aborted) break;
    const removed = await pruneQueryRunsBatch(
      db,
      now,
      retentionMs,
      batchSize,
      options.clock ?? databaseClock,
      options.signal,
      (skipped) => {
        const fresh = skipped.filter((row) => !reported.has(row.workspaceId));
        for (const row of fresh) reported.add(row.workspaceId);
        reportSkipped(options.logger, "query_run.prune", fresh);
      },
    );
    total += removed;
    if (removed < batchSize) break;
  }
  return total;
}

async function pruneQueryRunsBatch(
  db: Database,
  now: Date,
  retentionMs: number,
  batchSize: number,
  clock: DatabaseClock,
  signal: AbortSignal | undefined,
  onSkipped: (skipped: SkippedWorkspace[]) => void,
): Promise<number> {
  const before = new Date(now.getTime() - retentionMs);
  const retentionDays = Math.round(retentionMs / DAY_MS);
  return db.transaction(async (tx) => {
    // Pudo esperar una conexión: si mientras tanto la dieron por fallida, no borra.
    if (signal?.aborted) return 0;
    // Se mira dentro del lote: así lo que se saltó es lo mismo que se usa más abajo para elegir.
    const skipped = await workspacesWithInvalidZone(tx, now);
    onSkipped(skipped);
    const old = await tx
      .select({ id: queryRun.id })
      .from(queryRun)
      .where(
        skipped.length === 0
          ? lt(queryRun.createdAt, before)
          : and(
              lt(queryRun.createdAt, before),
              notInArray(
                queryRun.workspaceId,
                skipped.map((row) => row.workspaceId),
              ),
            ),
      )
      .orderBy(queryRun.id)
      .limit(batchSize)
      // Dos limpiezas a la vez toman filas distintas: ninguna espera a la otra ni se traban.
      .for("update", { skipLocked: true });
    if (old.length === 0) return 0;
    const rows = await tx
      .delete(queryRun)
      .where(
        inArray(
          queryRun.id,
          old.map((row) => row.id),
        ),
      )
      .returning({ workspaceId: queryRun.workspaceId });
    const perWorkspace = new Map<string, number>();
    for (const row of rows) {
      perWorkspace.set(row.workspaceId, (perWorkspace.get(row.workspaceId) ?? 0) + 1);
    }
    if (perWorkspace.size === 0) return 0;
    const zones = await tx
      .select({ id: workspace.id, timezone: workspace.timezone })
      .from(workspace)
      .where(inArray(workspace.id, [...perWorkspace.keys()]));
    const zoneOf = new Map(zones.map((row) => [row.id, row.timezone]));
    // En orden fijo: dos limpiezas que suman a los mismos días toman sus filas en el mismo orden.
    for (const [workspaceId, runs] of [...perWorkspace].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const timezone = zoneOf.get(workspaceId);
      // Un espacio borrado a la mitad: sus filas de historial se van con él (cascada).
      if (timezone === undefined) continue;
      // El candado que también toma el cierre y, solo después, la hora de la base: un cierre que
      // ya escribió su día se ve en esa hora, y uno que llegue después espera a esta suma.
      await lockPruneDays(tx, workspaceId);
      // El día nunca es anterior al de la base. `now` es la hora con que arrancó la corrida y
      // puede ser de ayer (corrida larga, proceso detenido que despierta): sumar con ella a un día
      // que otra corrida ya cerró dejaba dos filas de auditoría para el mismo día.
      const at = new Date(Math.max(now.getTime(), (await clock(tx)).getTime()));
      // La suma la hace la base: dos limpiezas a la vez suman las dos, ninguna pisa a la otra.
      await tx
        .insert(queryRunPruneDay)
        .values({
          workspaceId,
          day: localDay(timezone, at),
          runs,
          firstAt: now,
          lastAt: now,
          lastOlderThan: before,
          retentionDays,
        })
        .onConflictDoUpdate({
          target: [queryRunPruneDay.workspaceId, queryRunPruneDay.day],
          set: {
            runs: sql`${queryRunPruneDay.runs} + excluded.runs`,
            firstAt: sql`least(${queryRunPruneDay.firstAt}, excluded.first_at)`,
            // La hora, el corte y la retención de la limpieza más reciente del día.
            retentionDays: sql`case when excluded.last_at >= ${queryRunPruneDay.lastAt}
              then excluded.retention_days else ${queryRunPruneDay.retentionDays} end`,
            lastOlderThan: sql`case when excluded.last_at >= ${queryRunPruneDay.lastAt}
              then excluded.last_older_than else ${queryRunPruneDay.lastOlderThan} end`,
            lastAt: sql`greatest(${queryRunPruneDay.lastAt}, excluded.last_at)`,
          },
        });
    }
    return rows.length;
  });
}

/**
 * Cierra los días que ya terminaron: por cada día de un espacio anterior a hoy (en la zona del
 * espacio) escribe una fila `query_run.pruned` con el total, sin autor (la hizo la tarea), y
 * borra la fila del día. Todo en una transacción: si algo falla o el proceso muere, no se pierde
 * ningún día ni queda escrito dos veces. El `delete ... returning` es lo que toma el día: dos
 * instancias a la vez no lo cierran las dos (la segunda espera la fila y ya no la encuentra).
 *
 * Un día en que la limpieza no borró nada no tiene fila aquí, así que no deja fila de auditoría.
 * Si el espacio cambia de zona, ninguna suma se pierde: cada día se cierra con las filas que
 * tiene, y a lo más un mismo día de calendario sale en dos filas de auditoría.
 *
 * Un espacio con una zona que el lector de zonas no acepta se salta: sus días quedan sin cerrar (su
 * suma sigue en `query_run_prune_day`) y los demás se cierran. Se informa en el registro, una vez
 * por llamada.
 *
 * El cierre toma, por espacio, el candado de las sumas antes de tomar el día. Se supone que `now`
 * no va por delante de la hora de la base (`tick` la saca de la base): si fallara, un día se
 * cierra antes de tiempo y una suma de ese mismo día abre otra fila que se cierra aparte; no se
 * pierde ninguna suma (ADR 0135).
 *
 * Devuelve cuántos días cerró.
 */
export async function closePruneDays(
  db: Database,
  now: Date,
  options: { logger?: Logger; signal?: AbortSignal } = {},
): Promise<number> {
  const skipped = new Map<string, SkippedWorkspace>();
  const closed = await closeDays(db, now, skipped, options.signal);
  reportSkipped(options.logger, "query_run.close_days", [...skipped.values()]);
  return closed;
}

async function closeDays(
  db: Database,
  now: Date,
  skipped: Map<string, SkippedWorkspace>,
  signal: AbortSignal | undefined,
): Promise<number> {
  return db.transaction(async (tx) => {
    if (signal?.aborted) return 0;
    const pending = await tx
      .select({
        workspaceId: queryRunPruneDay.workspaceId,
        day: queryRunPruneDay.day,
        timezone: workspace.timezone,
      })
      .from(queryRunPruneDay)
      .innerJoin(workspace, eq(workspace.id, queryRunPruneDay.workspaceId))
      // En orden fijo: dos cierres a la vez toman las filas en el mismo orden.
      .orderBy(queryRunPruneDay.workspaceId, queryRunPruneDay.day);
    let closed = 0;
    for (const row of pending) {
      let today: string;
      try {
        today = localDay(row.timezone, now);
      } catch {
        skipped.set(row.workspaceId, { workspaceId: row.workspaceId, timezone: row.timezone });
        continue;
      }
      if (row.day >= today) continue;
      // El mismo candado de las sumas: la suma que ya empezó termina antes de cerrar el día, y la
      // que llegue después elige su día con la hora de la base, que ya no es este.
      await lockPruneDays(tx, row.workspaceId);
      const [gone] = await tx
        .delete(queryRunPruneDay)
        .where(
          and(eq(queryRunPruneDay.workspaceId, row.workspaceId), eq(queryRunPruneDay.day, row.day)),
        )
        .returning();
      // Otra instancia ya lo cerró.
      if (gone === undefined) continue;
      await recordAudit(tx, {
        workspaceId: gone.workspaceId,
        actorId: null,
        action: "query_run.pruned",
        entityType: "query_run",
        after: {
          day: gone.day,
          runs: gone.runs,
          firstAt: gone.firstAt.toISOString(),
          lastAt: gone.lastAt.toISOString(),
          olderThan: gone.lastOlderThan.toISOString(),
          retentionDays: gone.retentionDays,
        },
      });
      closed += 1;
    }
    return closed;
  });
}
