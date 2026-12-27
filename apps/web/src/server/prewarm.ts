/**
 * Precalentado (tarea 19 de F1, ADR 0043): recalcular la versión publicada de un dataset, con sus
 * valores por defecto, justo después de que vence lo guardado, sin que nadie lo pida.
 *
 * Corre por la cola de la instalación (una tarea de `job`, cada minuto) y por `runQuery`, el único
 * camino que ejecuta: con el actor de la persona que encendió el precalentado, vuelta a leer en
 * cada corrida, y con los mismos límites que el camino directo, para que la llave sea la que
 * pedirá un lector. No hay un actor del sistema (ADR 0006): si esa persona ya no es miembro, o ya
 * no puede editar consultas, el dataset se salta y queda en el registro.
 *
 * Cada corrida revisa, y solo calcula si no hay nada vigente (`cache: "fill"`): un minuto sin
 * novedad no deja nada en el historial. Lo que sí calcula queda con `origin: "prewarm"`; también
 * así se detecta antes de que lo vea un lector un cambio de esquema de la fuente (ADR 0038).
 * Una falla (la fuente caída, un valor sin defecto) anota su ejecución fallida y espera 15
 * minutos antes de volver a intentar: un dataset roto no llena el historial.
 *
 * Un dataset con un parámetro obligatorio sin valor por defecto en su versión publicada no se
 * calcula (ADR 0116): no hay consulta, no hay ejecución fallida y se vuelve a mirar en diez
 * minutos, con lo que haya publicado entonces. La regla es la de `prewarm-rule.ts`, la misma que
 * rechaza encenderlo; aquí cubre lo que ya estaba encendido y lo que deja de cumplir al publicar
 * otra versión. Queda encendido y sin hacer nada: al publicar una versión con valores por
 * defecto vuelve solo.
 */
import { type Actor, can, type Logger } from "@mixto/core";
import { type Database, dataset, findActor } from "@mixto/db";
import type { AppJob, JobDefinition } from "@mixto/platform";
import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { checkPrewarm } from "./prewarm-rule";
import { QueryPrewarmSkipped, type QueryRunDeps, runQuery } from "./query-run";

/** Cada cuánto corre la tarea. */
export const PREWARM_SCHEDULE = "every 1m";
export const PREWARM_KIND = "query.prewarm";
/** Cuántos datasets mira una corrida. Lo que quede, lo toma la siguiente. */
export const PREWARM_BATCH = 10;
/** Cuánto espera un dataset que falló, que no tiene política que guarde o cuya persona no puede. */
const FAILED_BACKOFF_MS = 15 * 60_000;
const NO_CACHE_BACKOFF_MS = 10 * 60_000;
const NOT_ALLOWED_BACKOFF_MS = 60 * 60_000;
/** Lo que espera un dataset al que le falta un valor por defecto (ADR 0116). */
const NEEDS_VALUES_BACKOFF_MS = 10 * 60_000;
/**
 * Cuántas versiones recuerda la tarea como ya avisadas (ADR 0116). Pasado el tope se olvidan
 * todas: a lo más se repite un aviso por versión, nunca crece la memoria sin fin.
 */
const ANNOUNCED_MAX = 10_000;
/** Lo que espera un dataset que se revisó sin novedad. */
const CHECK_EVERY_MS = 60_000;

export interface PrewarmResult {
  /** Datasets que se miraron. */
  checked: number;
  /** Los que se calcularon de nuevo. */
  warmed: number;
  /** Los que tenían algo vigente. */
  fresh: number;
  /** Los que no se calcularon: su política no guarda, o su persona ya no puede. */
  skipped: number;
  failed: number;
}

interface Claimed {
  id: string;
  workspaceId: string;
  userId: string;
}

/**
 * Toma los datasets que tocan, sin pisar a otra instancia (`for update skip locked`), y mueve su
 * próximo turno en la misma transacción: dos llamadas a la vez no toman el mismo.
 */
async function claim(db: Database, now: Date, batch: number): Promise<Claimed[]> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({
        id: dataset.id,
        workspaceId: dataset.workspaceId,
        userId: dataset.prewarmUserId,
      })
      .from(dataset)
      .where(
        and(
          isNotNull(dataset.prewarmUserId),
          isNotNull(dataset.publishedVersionId),
          or(
            isNull(dataset.prewarmNextAt),
            sql`${dataset.prewarmNextAt} <= ${now.toISOString()}::timestamptz`,
          ),
        ),
      )
      .orderBy(sql`${dataset.prewarmNextAt} nulls first`)
      .limit(batch)
      .for("update", { skipLocked: true });
    const claimed = due.flatMap((row) =>
      row.userId === null ? [] : [{ id: row.id, workspaceId: row.workspaceId, userId: row.userId }],
    );
    if (claimed.length > 0) {
      await tx
        .update(dataset)
        .set({ prewarmNextAt: new Date(now.getTime() + CHECK_EVERY_MS) })
        .where(
          inArray(
            dataset.id,
            claimed.map((row) => row.id),
          ),
        );
    }
    return claimed;
  });
}

async function wait(db: Database, datasetId: string, until: Date): Promise<void> {
  await db.update(dataset).set({ prewarmNextAt: until }).where(eq(dataset.id, datasetId));
}

export async function runPrewarm(
  deps: QueryRunDeps,
  options: {
    now: Date;
    signal?: AbortSignal;
    batch?: number;
    logger?: Logger;
    /**
     * Las versiones publicadas por las que ya se avisó que faltan valores (`dataset:versión`).
     * El aviso sale una vez por versión publicada y no en cada vuelta; sin esto sale siempre.
     */
    announced?: Set<string>;
  },
): Promise<PrewarmResult> {
  const log = options.logger ?? deps.logger;
  const result: PrewarmResult = { checked: 0, warmed: 0, fresh: 0, skipped: 0, failed: 0 };
  const rows = await claim(deps.db, options.now, options.batch ?? PREWARM_BATCH);
  for (const row of rows) {
    if (options.signal?.aborted) break;
    result.checked += 1;
    const later = (ms: number) => new Date(options.now.getTime() + ms);
    let actor: Actor | null;
    try {
      actor = await findActor(deps.db, { userId: row.userId, workspaceId: row.workspaceId });
    } catch (error) {
      log.warn("query.prewarm.failed", { datasetId: row.id, error });
      result.failed += 1;
      continue;
    }
    if (
      actor === null ||
      !can(actor, "query.edit", { type: "query", workspaceId: row.workspaceId })
    ) {
      log.warn("query.prewarm.skipped", { datasetId: row.id, reason: "not_allowed" });
      result.skipped += 1;
      await wait(deps.db, row.id, later(NOT_ALLOWED_BACKOFF_MS));
      continue;
    }
    try {
      const check = await checkPrewarm(deps.db, {
        workspaceId: row.workspaceId,
        datasetId: row.id,
      });
      if (check.missing.length > 0) {
        result.skipped += 1;
        const announced = options.announced;
        const mark = `${row.id}:${check.versionId}`;
        if (announced === undefined || !announced.has(mark)) {
          if (announced !== undefined) {
            if (announced.size >= ANNOUNCED_MAX) announced.clear();
            announced.add(mark);
          }
          log.warn("query.prewarm.skipped", {
            datasetId: row.id,
            reason: "needs_values",
            parameters: check.missing,
          });
        }
        await wait(deps.db, row.id, later(NEEDS_VALUES_BACKOFF_MS));
        continue;
      }
      await runQuery(deps, actor, row.workspaceId, {
        target: { kind: "dataset", datasetId: row.id, source: "published" },
        params: undefined,
        origin: "prewarm",
        cache: "fill",
        signal: options.signal,
      });
      result.warmed += 1;
      log.info("query.prewarm.warmed", { datasetId: row.id });
    } catch (error) {
      if (error instanceof QueryPrewarmSkipped) {
        if (error.reason === "fresh") {
          result.fresh += 1;
        } else {
          result.skipped += 1;
          await wait(deps.db, row.id, later(NO_CACHE_BACKOFF_MS));
        }
        continue;
      }
      // La ejecución fallida ya quedó en el historial (`runQuery`). Aquí solo se espera más.
      result.failed += 1;
      log.warn("query.prewarm.failed", { datasetId: row.id, error });
      await wait(deps.db, row.id, later(FAILED_BACKOFF_MS)).catch(() => {});
    }
  }
  return result;
}

/** La tarea de la cola. `deps` se pide en cada corrida: la configuración se lee de nuevo. */
export function prewarmJob(getDeps: () => QueryRunDeps): AppJob {
  // Lo que ya se avisó vive en el proceso: tras un reinicio el aviso sale otra vez, una por versión.
  const announced = new Set<string>();
  const definition: JobDefinition = {
    kind: PREWARM_KIND,
    maxDurationMs: 4 * 60_000,
    async run({ now, signal, logger }) {
      const result = await runPrewarm(getDeps(), { now, signal, logger, announced });
      logger.info("query.prewarm.done", { ...result });
    },
  };
  return { schedule: PREWARM_SCHEDULE, definition };
}
