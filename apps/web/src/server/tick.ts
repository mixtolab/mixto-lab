/**
 * Punto de entrada de las tareas programadas. El programador de la instalación (el cron del
 * sistema, el de la plataforma o uno externo) llama a `POST /api/internal/tick` con el secreto
 * de la instalación, tan seguido como pueda; cada llamada corre las tareas vencidas.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { Logger, SecretBox } from "@mixto/core";
import type { Database } from "@mixto/db";
import type { Cache, FileStore } from "@mixto/platform";
import { type AppJob, type TickResult, tick } from "@mixto/platform";
import { sweepDeletingConnections } from "./connections";
import { sweepStaleUploads } from "./files";
import { sweepImageCopies } from "./page-images";
import { prewarmJob } from "./prewarm";
import { type QueryJobDeps, type QueryJobsResult, runQueryJobs } from "./query-jobs";
import { sweepSavedCopies } from "./saved-datasets";
import { convertSharedStore, reappearedFailure, STORE_CONVERSION_KIND } from "./store-conversion";

const BEARER = /^Bearer (.+)$/;

/**
 * Dice si la cabecera `authorization` trae el secreto de las tareas. Compara huellas de igual
 * largo en tiempo constante, para no dar pistas del secreto por lo que tarda la respuesta.
 */
export function isTickAuthorized(header: string | null, secret: string): boolean {
  const given = header === null ? undefined : BEARER.exec(header)?.[1];
  if (given === undefined) return false;
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(given), digest(secret));
}

/** Lo que responde una llamada de tareas: las de la instalación y, aparte, las consultas largas. */
export type TickResponse = TickResult & { queryJobs?: QueryJobsResult };

export type TickOutcome = { status: 401 } | { status: 200; result: TickResponse };

export interface TickDeps {
  db: Database;
  cache: Cache;
  /** Para que la limpieza borre restos de escrituras cortadas, si el almacén los deja. */
  files?: FileStore;
  /** Para dejar lista la comprobación de la llave maestra. */
  secretBox?: SecretBox;
  secret: string;
  logger: Logger;
  /** Hora de la llamada. Sin ella se usa la de la base; las pruebas la fijan. */
  now?: Date;
  /**
   * Las consultas largas que esperan en la cola (tarea 11 de F1). Cada llamada toma las que
   * toquen junto con las tareas de la instalación, sin que unas esperen a las otras.
   */
  queryJobs?: () => QueryJobDeps;
  /** Días que se guarda el historial de ejecuciones (`QUERY_RUN_RETENTION_DAYS`, ADR 0043). */
  queryRunRetentionDays?: number;
}

export const UPLOAD_SWEEP_KIND = "file_upload.sweep";
export const CONNECTION_DELETE_KIND = "connection.delete_pending";
export const IMAGE_COPY_SWEEP_KIND = "image_copy.sweep";
export const SAVED_COPY_SWEEP_KIND = "saved_copy.sweep";

/**
 * Las tareas de la app que corren por la misma cola que las de la instalación (ADR 0043): el
 * precalentado, cada minuto; la limpieza de subidas vencidas, cada hora; el fin del borrado de
 * las conexiones que quedaron "en borrado", cada cinco minutos (ADR 0056); y el paso del almacén
 * de archivos al formato por conexión, cada hora (ADR 0064); y la limpieza de las copias de
 * imágenes vencidas, cada hora (ADR 0212); y la de las copias de datasets que ya nadie usa, cada
 * cinco minutos (ADR 0269). Se arman con lo que necesitan las consultas largas, que
 * ya trae la base, el almacén de archivos y el motor, y con la caché de la instalación, donde vive
 * la entrada de cada copia.
 */
export function appJobsOf(queryJobs: () => QueryJobDeps, cache: Cache): AppJob[] {
  return [
    prewarmJob(queryJobs),
    {
      schedule: "every 5m",
      definition: {
        kind: CONNECTION_DELETE_KIND,
        maxDurationMs: 5 * 60_000,
        async run({ now, signal, logger }) {
          const deps = queryJobs();
          const swept = await sweepDeletingConnections(
            {
              db: deps.db,
              registry: deps.registry,
              files: deps.files,
              logger: deps.logger,
              ...(deps.store ? { store: deps.store } : {}),
            },
            { now, signal },
          );
          if (swept.finished > 0 || swept.failed > 0) {
            logger.info("connection.delete_swept", { ...swept });
          }
        },
      },
    },
    {
      schedule: "every 1h",
      definition: {
        kind: STORE_CONVERSION_KIND,
        maxDurationMs: 10 * 60_000,
        async run({ signal, logger }) {
          const deps = queryJobs();
          // Solo un almacén que tuvo el formato anterior tiene algo que pasar.
          const legacy = deps.store?.legacy;
          if (legacy === undefined) return;
          const converted = await convertSharedStore(
            { db: deps.db, legacy, registry: deps.registry, logger: deps.logger },
            { signal },
          );
          if (converted.workspaces > 0) {
            logger.info("materialization.convert_swept", { ...converted });
          }
          // El código anterior volvió a aparecer: la corrida queda fallida, con el motivo.
          const failure = reappearedFailure(converted);
          if (failure !== undefined) throw failure;
        },
      },
    },
    {
      schedule: "every 1h",
      definition: {
        kind: UPLOAD_SWEEP_KIND,
        maxDurationMs: 5 * 60_000,
        async run({ now, signal, logger }) {
          const deps = queryJobs();
          const swept = await sweepStaleUploads(
            {
              db: deps.db,
              files: deps.files,
              logger: deps.logger,
              now: () => now,
            },
            undefined,
            { signal },
          );
          logger.info("file_upload.swept", { ...swept });
        },
      },
    },
    {
      schedule: "every 1h",
      definition: {
        kind: IMAGE_COPY_SWEEP_KIND,
        maxDurationMs: 5 * 60_000,
        async run({ signal, logger }) {
          const swept = await sweepImageCopies({ cache, files: queryJobs().files }, signal);
          if (swept.deleted > 0) logger.info("image_copy.swept", { ...swept });
        },
      },
    },
    {
      schedule: "every 5m",
      definition: {
        kind: SAVED_COPY_SWEEP_KIND,
        maxDurationMs: 5 * 60_000,
        async run({ signal, logger }) {
          const { db, store } = queryJobs();
          if (store === undefined) return;
          const swept = await sweepSavedCopies({ db, store, logger }, { signal });
          if (swept.removed > 0 || swept.failed > 0) logger.info("saved_copy.swept", { ...swept });
        },
      },
    },
  ];
}

export async function handleTick(
  authorization: string | null,
  deps: TickDeps,
): Promise<TickOutcome> {
  if (!isTickAuthorized(authorization, deps.secret)) {
    deps.logger.warn("jobs.tick_unauthorized");
    return { status: 401 };
  }
  const [result, queryJobs] = await Promise.all([
    tick(deps.db, {
      cache: deps.cache,
      logger: deps.logger,
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.files ? { files: deps.files } : {}),
      ...(deps.secretBox ? { secretBox: deps.secretBox } : {}),
      ...(deps.queryRunRetentionDays === undefined
        ? {}
        : { queryRunsMs: deps.queryRunRetentionDays * 24 * 60 * 60_000 }),
      ...(deps.queryJobs ? { appJobs: appJobsOf(deps.queryJobs, deps.cache) } : {}),
    }),
    // Una falla de las consultas largas no le quita su respuesta a las tareas de la instalación.
    deps.queryJobs
      ? runQueryJobs(deps.queryJobs()).catch((error: unknown) => {
          deps.logger.error("query.job.tick_failed", { error });
          return undefined;
        })
      : Promise.resolve(undefined),
  ]);
  deps.logger.info("jobs.tick", { ...result, ...(queryJobs ? { queryJobs } : {}) });
  return { status: 200, result: { ...result, ...(queryJobs ? { queryJobs } : {}) } };
}
