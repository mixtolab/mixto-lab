/**
 * Consultas largas por la cola (tarea 11 de F1, ADR 0034).
 *
 * Una consulta que no cabe dentro de una petición se pide aparte: la petición la revisa (permiso,
 * parámetros, solo lectura), la deja en `query_job` y responde de inmediato con su número. Quien
 * la corre es la cola, que en esta app es el punto de entrada de tareas (`/api/internal/tick`,
 * ADR 0012): cada llamada toma lo que esté pendiente y lo trabaja. En modo servidor, además, el
 * propio proceso la toma apenas se pide (`kickQueryJobs`), sin esperar a la llamada siguiente.
 *
 * Qué hace la cola según la fuente:
 * - **Fuente que sabe lanzar trabajos** (`async_jobs`, ADR 0022): una llamada la lanza y guarda su
 *   comprobante; cada llamada siguiente pregunta si terminó, y la que la ve terminada recoge el
 *   resultado. Ninguna llamada dura más que unos segundos: sirve en serverless con cualquier
 *   tiempo máximo por función. En modo servidor se queda esperando en el mismo proceso.
 * - **Fuente que no sabe** (Postgres, por ejemplo): la llamada que la toma la ejecuta entera. La
 *   consulta no puede durar más que esa llamada: el tiempo máximo por función de la plataforma
 *   manda (ADR 0017), y una que lo pase queda fallida como interrumpida.
 *
 * El estado vive en la base: lo que se comparte entre instancias son filas con vencimiento, y
 * cancelar es una marca que quien corre la consulta mira. Nada depende de la memoria de un
 * proceso. Los valores de los parámetros van sellados mientras la consulta espera o corre, y se
 * borran al terminar. El resultado queda en el almacén de archivos hasta que vence, y solo lo ve
 * quien lo pidió.
 */
import type { ConnectorSession, JobTicket } from "@mixto/connectors";
import {
  type Actor,
  AppError,
  can,
  datasetColumnSchema,
  ERROR_CODES,
  type ErrorCode,
  isAppError,
  isUuid,
  type PublicError,
  queryParameterSchema,
  toPublicError,
  uuidv7,
} from "@mixto/core";
import {
  connection,
  type DatabaseExecutor,
  findActor,
  type QueryJobStatus,
  type QueryOrigin,
  queryJob,
  queryRun,
  querySlot,
} from "@mixto/db";
import type { FileStore } from "@mixto/platform";
import {
  BATCH_ROWS,
  cancelledError,
  type LowerLimits,
  limitError,
  narrowLimits,
  type QueryLimits,
  withinTime,
} from "@mixto/query";
import { and, eq, inArray, isNotNull, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import {
  type AccessStamp,
  checkRunRequest,
  type DrivenSession,
  type DriverInput,
  isBackgroundRun,
  type QueryDriver,
  QueryRefreshSkipped,
  type QueryRunDeps,
  type QueryRunRequest,
  type QueryRunResponse,
  type QueryRunTarget,
  QuerySuspended,
  runQuery,
  SLOT_MARGIN_MS,
  sameAccessToday,
  stopSourceJob,
} from "./query-run";
import type { RefreshInput, RefreshState } from "./query-run-cache";
import {
  countedActive,
  familyFilter,
  refreshSignal,
  requestSignal,
  type SignalInput,
  takeOrder,
  writeSignal,
} from "./query-signal";
import {
  acquireSlot,
  inPersonLock,
  isDeadlock,
  isLockTimeout,
  lockPerson,
  SLOT_ISOLATION,
  type SlotBlock,
  slotById,
  slotExists,
  slotPolicyFor,
} from "./query-slots";

// ── Lo que se guarda ───────────────────────────────────────────────────────────────────

/**
 * La forma de la consulta guardada. Una instancia que no la conoce no la toma.
 *
 * - 1: la de la tarea 11.
 * - 2: el dataset dice de dónde salió el texto (`source`: la versión publicada corre con la
 *   política del dataset; el borrador es SQL libre) y, si es la publicada, qué columnas guardó
 *   esa versión. Lo pide el contrato de acceso a datos (ADR 0032).
 * - 3: lleva lo que quien pidió aceptó leer (`confirmRead`), para una conexión con umbral de
 *   aviso (ADR 0090). El umbral se mira al correr, con la estimación de ese momento.
 * - 4: puede ser el refresco de lo vencido de una llave de la caché (`refresh`, ADR 0111): corre
 *   por `cache: "refresh"`, guarda en la caché y no deja resultado de consulta larga. Una solicitud
 *   de la forma 3 se lee como "no es un refresco".
 * - 5: puede llevar la página publicada por la que se pidió (`page`, ADR 0183): el refresco de lo
 *   vencido que recibió quien solo ve una página se autoriza por ella, al pedirse y otra vez al
 *   correr. Una solicitud de la forma 4 se lee sin página, lo más cerrado: pide `query.edit`.
 */
export const QUERY_JOB_REQUEST_VERSION = 5;
/**
 * La forma del resultado guardado.
 *
 * - 1: la de la tarea 11.
 * - 2: una columna sensible que llega vacía lleva `masked`, y el resultado lleva con qué decisión
 *   de acceso se armó (`access`), para no entregarlo si la regla cambió (ADR 0032).
 */
export const QUERY_JOB_RESULT_VERSION = 3;

const limitSchema = z.number().int().min(1).optional();

const storedLimitsSchema = z
  .strictObject({
    maxRows: limitSchema,
    timeoutMs: limitSchema,
    maxResultBytes: limitSchema,
    maxBytesRead: limitSchema,
  })
  .optional();

const storedRequestV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  target: z.strictObject({
    connectionId: z.string(),
    text: z.string(),
    parameters: z.array(queryParameterSchema),
    dataset: z.strictObject({ id: z.string(), version: z.number().int().nullable() }).nullable(),
  }),
  params: z.unknown().optional(),
  limits: storedLimitsSchema,
});

/** Lo que comparten las formas 2 y 3. */
const storedRequestFields = {
  target: z.strictObject({
    connectionId: z.string(),
    text: z.string(),
    parameters: z.array(queryParameterSchema),
    dataset: z
      .strictObject({
        id: z.string(),
        version: z.number().int().nullable(),
        source: z.enum(["draft", "published"]),
        published: z
          .strictObject({ versionId: z.string(), columns: z.array(datasetColumnSchema) })
          .nullable(),
      })
      .nullable(),
  }),
  params: z.unknown().optional(),
  limits: storedLimitsSchema,
};

const storedRequestV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  ...storedRequestFields,
});

/** Lo que quien pidió aceptó leer: los bytes que vio, o `null` si aceptó sin número. */
const confirmReadSchema = z.strictObject({ bytesRead: z.number().min(0).nullable() }).optional();

const storedRequestV3Schema = z.strictObject({
  schemaVersion: z.literal(3),
  ...storedRequestFields,
  confirmRead: confirmReadSchema,
});

const refreshSchema = z
  .strictObject({
    /** La llave de la caché que se refresca (también está en la columna `refresh_key`). */
    key: z.string().regex(/^[0-9a-f]{64}$/),
    /** Los límites con que corrió quien recibió lo vencido: los de esa llave. */
    keyLimits: z.strictObject({
      maxRows: z.number().int().min(1),
      timeoutMs: z.number().int().min(1),
      maxResultBytes: z.number().int().min(1),
      maxBytesRead: z.number().min(1),
    }),
  })
  .optional();

const storedRequestV4Schema = z.strictObject({
  schemaVersion: z.literal(4),
  ...storedRequestFields,
  confirmRead: confirmReadSchema,
  refresh: refreshSchema,
});

const storedRequestSchema = z.strictObject({
  schemaVersion: z.literal(QUERY_JOB_REQUEST_VERSION),
  ...storedRequestFields,
  confirmRead: confirmReadSchema,
  refresh: refreshSchema,
  /** La página publicada por la que se pidió (ADR 0183). */
  page: z.strictObject({ pageId: z.string() }).optional(),
});
type StoredRequest = z.output<typeof storedRequestSchema>;

/**
 * Lee la consulta guardada, de cualquier forma conocida, y la deja en la de hoy. La forma 1 no
 * decía si el texto era el de la versión publicada: se lee como SQL libre, lo más cerrado (pide
 * ver toda la conexión). Ninguna instalación con el contrato de acceso escribió la forma 1.
 *
 * Las formas 1 y 2 no decían qué aceptó leer quien pidió: se leen sin confirmación, lo más
 * cerrado. Si la conexión tiene hoy umbral de aviso y la estimación lo alcanza, esa consulta no
 * se ejecuta: termina con `read_confirmation_required` y se vuelve a pedir.
 */
export function readStoredRequest(value: unknown): StoredRequest {
  const v4 = storedRequestV4Schema.safeParse(value);
  if (v4.success) return { ...v4.data, schemaVersion: QUERY_JOB_REQUEST_VERSION };
  const v3 = storedRequestV3Schema.safeParse(value);
  if (v3.success) return { ...v3.data, schemaVersion: QUERY_JOB_REQUEST_VERSION };
  const v2 = storedRequestV2Schema.safeParse(value);
  if (v2.success) return { ...v2.data, schemaVersion: QUERY_JOB_REQUEST_VERSION };
  const v1 = storedRequestV1Schema.safeParse(value);
  if (!v1.success) return storedRequestSchema.parse(value);
  const { dataset, ...target } = v1.data.target;
  return {
    ...v1.data,
    schemaVersion: QUERY_JOB_REQUEST_VERSION,
    target: {
      ...target,
      dataset: dataset === null ? null : { ...dataset, source: "draft", published: null },
    },
  };
}

const storedResponseFields = {
  runId: z.string(),
  rows: z.array(z.array(z.unknown())),
  truncated: z.boolean(),
  truncatedBy: z.enum(["rows", "result_size"]).nullable(),
  origin: z.enum(["source", "cache"]),
  ageSeconds: z.number().nullable(),
  durationMs: z.number(),
};

const storedResultV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  response: z.strictObject({
    ...storedResponseFields,
    columns: z.array(z.strictObject({ name: z.string(), type: z.string() })),
  }),
});

const accessStampSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("dataset"), datasetId: z.string(), key: z.string().nullable() }),
  z.strictObject({ kind: z.literal("connection"), connectionId: z.string() }),
]);

const storedColumns = z.array(
  z.strictObject({ name: z.string(), type: z.string(), masked: z.literal(true).optional() }),
);

const storedResultV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  access: accessStampSchema,
  response: z.strictObject({ ...storedResponseFields, columns: storedColumns }),
});

const storedResultSchema = z.strictObject({
  schemaVersion: z.literal(QUERY_JOB_RESULT_VERSION),
  access: accessStampSchema,
  response: z.strictObject({
    ...storedResponseFields,
    columns: storedColumns,
    /** De cuándo es la copia guardada de la que salió, si salió de una (ADR 0269). */
    saved: z
      .strictObject({
        readAt: z.iso.datetime(),
        expectedSeconds: z.number().nullable(),
        late: z.boolean(),
      })
      .nullable(),
  }),
});
type StoredResult = z.output<typeof storedResultSchema>;

/**
 * Lee el resultado guardado, de cualquier forma conocida, y lo deja en la de hoy. La forma 1 no
 * dice con qué decisión de acceso se armó: se trata como SQL libre sobre su conexión, y se
 * entrega solo a quien hoy ve toda la conexión (sin políticas en ella, a cualquiera, como antes).
 * Las formas 1 y 2 son de antes de los datasets guardados: todo salía de su fuente.
 */
export function readStoredResult(value: unknown, connectionId: string): StoredResult {
  const v2 = storedResultV2Schema.safeParse(value);
  if (v2.success) {
    return {
      schemaVersion: QUERY_JOB_RESULT_VERSION,
      access: v2.data.access,
      response: { ...v2.data.response, saved: null },
    };
  }
  const v1 = storedResultV1Schema.safeParse(value);
  if (!v1.success) return storedResultSchema.parse(value);
  return {
    schemaVersion: QUERY_JOB_RESULT_VERSION,
    access: { kind: "connection", connectionId },
    response: { ...v1.data.response, saved: null },
  };
}

/** Con qué se sella lo que se ejecuta: el espacio y la consulta. Una copia sellada para otra no abre. */
export const sealContext = (workspaceId: string, jobId: string) =>
  `query-job/${workspaceId}/${jobId}`;
const resultKey = (workspaceId: string, jobId: string) => `query-jobs/${workspaceId}/${jobId}.json`;

// ── Dependencias y tiempos ─────────────────────────────────────────────────────────────

export interface QueryJobDeps extends QueryRunDeps {
  /** Donde queda el resultado. */
  files: FileStore;
  /** El tiempo máximo de una consulta larga, en milisegundos. */
  jobTimeoutMs: number;
  /** Cuánto se guarda el resultado, y el rastro de la consulta, en milisegundos. */
  resultTtlMs: number;
  /**
   * El proceso se queda vivo entre llamadas (modo servidor): puede esperar en memoria a que una
   * fuente termine un trabajo y tomar lo pedido apenas llega. En serverless no.
   */
  resident: boolean;
  /** Cada cuánto pregunta a la fuente si terminó, mientras espera en el proceso. */
  checkPollMs?: number;
  /**
   * Cuánto se espera a que una fuente detenga un trabajo antes de seguir sin ella. Sin este
   * valor, `STOP_GRACE_MS`. Solo lo baja una prueba.
   */
  stopGraceMs?: number;
  /**
   * Cuántas consultas largas de primer plano puede tener una persona pendientes o corriendo (ADR
   * 0114). No cuentan los refrescos de lo vencido ni el precalentado: quien mira muchos datasets
   * vencidos no se queda sin poder pedir la suya. Sin este valor, sin tope.
   */
  maxJobsPerPerson?: number;
}

/** Cada cuánto mira quien corre una consulta si pidieron cancelarla. */
export const CANCEL_POLL_MS = 1000;
/** Cada cuánto pregunta una llamada que se queda esperando si la fuente terminó su trabajo. */
export const CHECK_POLL_MS = 2000;
/** Cuándo vuelve a preguntar una llamada que no se queda esperando. */
export const RECHECK_AFTER_MS = 5000;
/** Cuándo se vuelve a intentar una consulta que no encontró lugar en su conexión. */
export const NO_SLOT_RETRY_MS = 3000;
/** Lo que el lugar en la conexión vive de más, además del tiempo de la consulta. */
export const LEASE_GRACE_MS = 30_000;
/**
 * Cuánto vive la toma de una consulta si nadie la renueva (revisión). Quien la corre la renueva
 * mientras vive: una llamada que se cortó se nota en a lo más un minuto, no al final del tiempo
 * de la consulta.
 */
export const HEARTBEAT_LEASE_MS = 60_000;
/** Se renueva la toma cuando le queda menos que esto: más o menos cada diez segundos. */
export const LEASE_RENEW_BELOW_MS = 50_000;
/** Lo que se le da a una fuente para detener un trabajo que pasó su tiempo. */
export const STOP_GRACE_MS = 10_000;
/** Consultas que corren enteras dentro de una llamada de tareas, como máximo. */
export const WHOLE_RUNS_PER_TICK = 1;
/** Trabajos por llamada, entera o corta, como máximo. */
export const JOBS_PER_TICK = 10;

const interval = (ms: number) =>
  sql`(${Math.max(0, Math.round(ms))}::bigint * interval '1 millisecond')`;

// ── Lo que ve quien pregunta ───────────────────────────────────────────────────────────

export interface QueryJobView {
  jobId: string;
  status: QueryJobStatus;
  /** Alguien pidió cancelarla y todavía no terminó de detenerse. */
  cancelRequested: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Hasta cuándo se guarda el resultado. */
  expiresAt: string | null;
  error: PublicError | null;
  result: QueryRunResponse | null;
}

type JobRow = typeof queryJob.$inferSelect;

const iso = (date: Date | null) => (date === null ? null : date.toISOString());

function viewOf(row: JobRow, result: QueryRunResponse | null): QueryJobView {
  const closed = row.status !== "queued" && row.status !== "running";
  return {
    jobId: row.id,
    status: row.status,
    cancelRequested: !closed && row.cancelRequestedAt !== null,
    createdAt: row.createdAt.toISOString(),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    expiresAt: iso(row.expiresAt),
    error: parseError(row.error),
    result,
  };
}

function parseError(value: unknown): PublicError | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const { code, message, details } = value as Record<string, unknown>;
  if (typeof code !== "string" || !(code in ERROR_CODES) || typeof message !== "string") {
    return null;
  }
  return {
    code: code as ErrorCode,
    message,
    ...(details !== null && typeof details === "object"
      ? { details: details as Record<string, unknown> }
      : {}),
  };
}

// ── Pedir, mirar, cancelar ─────────────────────────────────────────────────────────────

export interface QueryJobRequest {
  target: Exclude<QueryRunTarget, { kind: "stored" }>;
  /** Los valores, sin revisar. */
  params: unknown;
  /** Lo que quien pide quiere bajar de los límites. Nunca los sube. */
  limits?: LowerLimits | undefined;
  origin: QueryOrigin;
  /** Lo que quien pide aceptó leer, si la conexión tiene umbral de aviso (ADR 0090). */
  confirmRead?: { bytesRead: number | null } | undefined;
  /**
   * La página publicada por la que se pide (`QueryRunRequest.page`, ADR 0183). Solo la pone el
   * refresco de lo vencido de quien solo ve: la ruta de consultas largas no la acepta.
   */
  page?: { pageId: string } | undefined;
}

/**
 * Pide una consulta larga. Revisa lo mismo que una ejecución (permiso, parámetros, filtro de
 * solo lectura): un pedido que no vale responde su error aquí, no cuando le toque a la cola.
 */
export async function submitQueryJob(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryJobRequest,
): Promise<QueryJobView> {
  const queued = await enqueue(deps, actor, workspaceId, request);
  if (queued.kind !== "queued") throw new AppError("internal", "The job was not saved");
  return viewOf(queued.row, null);
}

/**
 * Cuánto espera el refresco de lo vencido cada candado de su pedido (el de la persona, el de su
 * conexión y el de la señal, ADR 0118), como máximo. Si uno no se suelta en ese tramo (otro reparte
 * lugares, cambia la conexión o escribe la señal), el refresco no se encola: `enqueue` responde
 * `busy`, la caché responde `unavailable`, lo vencido se sigue entregando y el siguiente lector lo
 * vuelve a pedir. Nunca espera más que esto ni deja nada a medias.
 */
export const REFRESH_LOCK_WAIT_MS = 250;

/**
 * Cuántos refrescos de lo vencido puede tener una conexión en cola o corriendo a la vez (ADR 0111,
 * "Cambios de la revisión"): los mismos que pueden esperar su turno en la cola corta de la conexión
 * (`QUERY_QUEUE_MAX`). Al menos uno: con cero la opción entregaría lo vencido sin refrescarlo nunca.
 */
export function refreshQueueMax(deps: Pick<QueryJobDeps, "concurrency">): number {
  return Math.max(1, deps.concurrency.maxWaiting);
}

export type Enqueued =
  | { kind: "queued"; row: JobRow }
  /** Ya hay un refresco de esta llave en cola o corriendo (lo dijo el índice único). */
  | { kind: "duplicate" }
  /** La conexión ya tiene todos los refrescos pendientes que admite. */
  | { kind: "full" }
  /**
   * Un refresco que no consiguió a tiempo (`REFRESH_LOCK_WAIT_MS`) el candado de la persona, de la
   * conexión o de la señal: no se dejó nada. Se dice así y no como otro error (ADR 0118).
   */
  | { kind: "busy" };

/**
 * Deja la consulta en la cola. Con `refresh` (ADR 0111) es el refresco de una llave de la caché:
 * lleva su llave en la fila, y si ya hay un refresco de esa llave en cola o corriendo, el índice
 * único `query_job_refresh_pending_idx` lo rechaza y no se deja nada (`duplicate`). Es la base la
 * que decide, también entre instancias y dos peticiones a la vez: no hay un marcador aparte.
 *
 * Los refrescos pendientes de una conexión tienen tope (`refreshQueueMax`). Contar e insertar van
 * en una sola transacción, bajo el candado de la fila de la conexión (el mismo `for no key update`
 * que usa el reparto de lugares, ADR 0034): dos peticiones a la vez, en dos instancias, se ponen
 * en fila y la segunda cuenta lo que dejó la primera. Así el tope no se pasa nunca, tampoco en el
 * borde. Con el tope cumplido no se deja nada (`full`).
 */
export async function enqueue(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryJobRequest,
  refresh?: { key: string; keyLimits: QueryLimits },
): Promise<Enqueued> {
  const { stored } = await checkRunRequest(deps, actor, workspaceId, request);
  // Los límites pedidos se revisan ahora, contra el techo de las consultas largas.
  narrowLimits({ ...deps.limits, timeoutMs: deps.jobTimeoutMs }, request.limits);
  const id = uuidv7();
  const { dataset } = stored;
  const body: StoredRequest = {
    schemaVersion: QUERY_JOB_REQUEST_VERSION,
    target: {
      ...stored,
      parameters: [...stored.parameters],
      dataset:
        dataset === null
          ? null
          : {
              ...dataset,
              published:
                dataset.published === null
                  ? null
                  : { ...dataset.published, columns: [...dataset.published.columns] },
            },
    },
    params: request.params,
    ...(request.limits === undefined ? {} : { limits: request.limits }),
    ...(request.confirmRead === undefined ? {} : { confirmRead: request.confirmRead }),
    ...(refresh === undefined ? {} : { refresh }),
    ...(request.page === undefined ? {} : { page: { pageId: request.page.pageId } }),
  };
  const sealed = await deps.box.seal(JSON.stringify(body), sealContext(workspaceId, id));
  const values = {
    id,
    workspaceId,
    userId: actor.userId,
    origin: request.origin,
    connectionId: stored.connectionId,
    request: sealed,
    requestVersion: QUERY_JOB_REQUEST_VERSION,
  };
  let queued: Enqueued;
  if (refresh === undefined) {
    const max = deps.maxJobsPerPerson;
    const insert = async (db: DatabaseExecutor): Promise<Enqueued> => {
      const [row] = await db.insert(queryJob).values(values).returning();
      if (row === undefined) throw new AppError("internal", "The job was not saved");
      return { kind: "queued", row };
    };
    queued =
      max === undefined
        ? await deps.db.transaction(async (tx) => {
            await lockPerson(tx, actor.userId);
            return insert(tx);
          }, SLOT_ISOLATION)
        : // Contar e insertar van en una transacción con el candado de la persona (el mismo del
          // reparto de lugares): dos pedidos a la vez, en dos instancias, se ponen en fila y el
          // segundo cuenta lo que dejó el primero. El tope no se pasa nunca, tampoco en el borde.
          await inPersonLock(deps.db, actor.userId, async (tx) => {
            const [open] = await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(queryJob)
              .where(
                and(
                  eq(queryJob.userId, actor.userId),
                  inArray(queryJob.status, ["queued", "running"]),
                  isNull(queryJob.refreshKey),
                  sql`${queryJob.origin} <> 'prewarm'`,
                ),
              );
            if ((open?.count ?? 0) >= max) {
              throw new AppError("rate_limited", "You have too many long queries in progress", {
                details: { reason: "person_jobs_limit", maxJobsPerPerson: max },
              });
            }
            return insert(tx);
          });
    // La señal de su familia, después de confirmar la consulta y fuera del candado de la persona
    // (ADR 0118, segunda ronda, "El pedido y la señal"): si esta consulta va delante de la que la
    // señal tenía (una de primer plano delante de un refresco, ADR 0111), la otra deja de retener
    // aquí. La fila de la señal es una por familia en toda la instalación: esperarla con la persona
    // tomada dejaba a sus otros pedidos detrás de la señal, y un pedido con cupo salía `person_busy`.
    // Si no se escribe, la consulta ya está guardada y no se pierde nada: cada escritura arma la
    // lista entera desde la cola, y la incluye la siguiente (la llamada que despierta este pedido
    // o, en serverless, la próxima llamada de tareas).
    // Cualquier error de esa escritura se anota y el pedido responde con su consulta: ya está
    // confirmada, y responder un error haría creer que no. La anotación lleva la clase del error, y
    // uno que no es un plazo vencido va como error, no como aviso: un error de programación no queda
    // escondido detrás de un candado esperado de más.
    try {
      await requestSignal(deps.db, await signalInputFor(deps, deps.db, stored.connectionId));
    } catch (error) {
      if (isLockTimeout(error)) {
        deps.logger.warn("query.job.signal_not_written", {
          jobId: id,
          errorClass: "lock_timeout",
          error,
        });
      } else {
        deps.logger.error("query.job.signal_not_written", {
          jobId: id,
          errorClass: "unexpected",
          error,
        });
      }
    }
  } else {
    const max = refreshQueueMax(deps);
    try {
      queued = await deps.db.transaction(async (tx): Promise<Enqueued> => {
        // Primera sentencia: vale para todo lo que sigue en la transacción (como en `query-slots`).
        await tx.execute(
          sql`select set_config('lock_timeout', ${`${REFRESH_LOCK_WAIT_MS}ms`}, true)`,
        );
        // Primero la persona y después la conexión, como el reparto (ADR 0118): con la conexión tomada,
        // la señal que se escribe abajo puede darle su lugar a este refresco si le toca.
        await lockPerson(tx, actor.userId);
        const [owner] = await tx
          .select({ id: connection.id })
          .from(connection)
          .where(eq(connection.id, stored.connectionId))
          .for("no key update");
        if (!owner) throw new AppError("not_found", "Connection not found");
        // Con el candado tomado: lo que cuenta esta sentencia ya incluye lo que dejó quien lo tuvo antes.
        const [pending] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(queryJob)
          .where(
            and(
              eq(queryJob.connectionId, stored.connectionId),
              isNotNull(queryJob.refreshKey),
              inArray(queryJob.status, ["queued", "running"]),
            ),
          );
        if ((pending?.count ?? 0) >= max) return { kind: "full" };
        const [row] = await tx
          .insert(queryJob)
          .values({ ...values, refreshKey: refresh.key })
          .onConflictDoNothing()
          .returning();
        if (row === undefined) return { kind: "duplicate" };
        // La señal, el último candado, justo antes de confirmar.
        await writeSignal(tx, {
          ...(await signalInputFor(deps, tx, stored.connectionId)),
          held: new Set([stored.connectionId]),
          lockConnection: false,
          renew: false,
        });
        return { kind: "queued", row };
      }, SLOT_ISOLATION);
    } catch (error) {
      // La transacción entera se deshizo: ni la consulta ni la señal quedaron a medias. Un candado
      // que no se soltó a tiempo o un interbloqueo (ADR 0118, "El orden de los candados") responden
      // `busy`, nunca un error crudo.
      if (isLockTimeout(error) || isDeadlock(error)) return { kind: "busy" };
      throw error;
    }
    if (queued.kind !== "queued") return queued;
  }
  deps.logger.info("query.job.queued", {
    jobId: id,
    workspaceId,
    origin: request.origin,
    refresh: refresh !== undefined,
  });
  kickQueryJobs(deps);
  return queued;
}

/**
 * Cuánto se espera, después de que terminó un refresco de una llave, antes de lanzar otro de la
 * misma (ADR 0111): a lo más uno por minuto por llave, sea cual sea cómo terminó. Es un límite de
 * frecuencia, no de seguridad: sin él, una fuente caída recibiría un intento por cada lector. Si
 * se equivoca, se refresca un poco antes o un poco después: nunca se pierde ni se daña nada.
 */
export const REFRESH_COOLDOWN_MS = 60_000;

/**
 * Pide el refresco de lo vencido de una llave (ADR 0111): una consulta larga a nombre de quien
 * recibió lo vencido, con sus mismos valores y límites. Nunca lanza.
 *
 * - `started`: quedó en la cola.
 * - `pending`: ya había un refresco de esta llave en cola o corriendo (lo dijo el índice único).
 * - `unavailable`: terminó otro hace menos de `REFRESH_COOLDOWN_MS`, la conexión ya tiene todos
 *   los refrescos pendientes que admite (`refreshQueueMax`), o no se pudo pedir.
 */
export async function submitRefreshJob(
  deps: QueryJobDeps,
  input: RefreshInput,
): Promise<RefreshState> {
  try {
    // Antes de revisar y sellar nada: ¿ya hay uno en cola o corriendo, o terminó hace poco? Solo
    // es una mirada para no gastar trabajo en cada lector; el que decide si queda uno solo es el
    // índice único, al insertar (`enqueue`).
    const near = await deps.db
      .select({ status: queryJob.status })
      .from(queryJob)
      .where(
        and(
          eq(queryJob.workspaceId, input.workspaceId),
          eq(queryJob.refreshKey, input.key),
          or(
            inArray(queryJob.status, ["queued", "running"]),
            sql`${queryJob.finishedAt} > now() - ${interval(REFRESH_COOLDOWN_MS)}`,
          ),
        ),
      )
      .limit(5);
    if (near.some((job) => job.status === "queued" || job.status === "running")) return "pending";
    if (near.length > 0) return "unavailable";
    const queued = await enqueue(
      deps,
      input.actor,
      input.workspaceId,
      {
        target: { kind: "dataset", datasetId: input.datasetId, source: "published" },
        params: input.params,
        limits: input.limits,
        origin: input.origin,
        ...(input.page === undefined ? {} : { page: input.page }),
      },
      { key: input.key, keyLimits: input.limits },
    );
    if (queued.kind === "full") {
      deps.logger.info("query.refresh.queue_full", { datasetId: input.datasetId });
      return "unavailable";
    }
    if (queued.kind === "busy") {
      deps.logger.info("query.refresh.busy", { datasetId: input.datasetId });
      return "unavailable";
    }
    return queued.kind === "duplicate" ? "pending" : "started";
  } catch (error) {
    deps.logger.warn("query.refresh.submit_failed", { datasetId: input.datasetId, error });
    return "unavailable";
  }
}

async function findOwn(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
  jobId: string,
): Promise<JobRow> {
  if (!isUuid(jobId)) throw notFound();
  const [row] = await deps.db
    .select()
    .from(queryJob)
    .where(
      and(
        eq(queryJob.id, jobId),
        eq(queryJob.workspaceId, workspaceId),
        // Los resultados dependen de quién pidió (variables de contexto): solo los ve esa persona.
        eq(queryJob.userId, actor.userId),
        or(isNull(queryJob.expiresAt), sql`${queryJob.expiresAt} > now()`),
      ),
    );
  if (!row) throw notFound();
  return row;
}

const notFound = () => new AppError("not_found", "Query job not found");

/**
 * La persona con sus permisos de ahora, si todavía puede ejecutar consultas. Si no, sus consultas
 * largas no existen para ella.
 */
async function assertStillQueries(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
): Promise<Actor> {
  const current = await findActor(deps.db, { userId: actor.userId, workspaceId });
  if (current === null || !can(current, "query.edit", { type: "query", workspaceId })) {
    throw notFound();
  }
  return current;
}

/** El estado de una consulta larga y, si terminó bien, su resultado. Solo para quien la pidió. */
export async function getQueryJob(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
  jobId: string,
): Promise<QueryJobView> {
  // El resultado se vuelve a autorizar al pedirlo (revisión): quien ya no puede ejecutar
  // consultas no sigue viendo lo que pidió antes. Para esa persona es como si no existiera.
  const current = await assertStillQueries(deps, actor, workspaceId);
  await failAbandoned(deps);
  const row = await findOwn(deps, actor, workspaceId, jobId);
  if (row.status !== "succeeded") return viewOf(row, null);
  const file = await deps.files.get(resultKey(workspaceId, row.id));
  if (file === undefined) throw notFound();
  let stored: StoredResult;
  try {
    stored = readStoredResult(JSON.parse(new TextDecoder().decode(file)), row.connectionId);
  } catch {
    throw new AppError("internal", "The stored result cannot be read", {
      details: { reason: "unreadable_result" },
    });
  }
  // El resultado se armó con la decisión de acceso de ese momento. Si la regla cambió desde
  // entonces, la persona no recibe lo guardado: tiene que volver a ejecutar (ADR 0032, "Para las
  // tareas que siguen", tarea 11: quien recoge el resultado pasa por la misma decisión).
  if (!(await sameAccessToday(deps, current, workspaceId, stored.access))) {
    throw new AppError("conflict", "The access rules changed since this query ran", {
      details: { reason: "access_changed" },
    });
  }
  // Las columnas y las filas ya se revisaron al guardarlas: aquí solo se les da la forma.
  const { saved, ...response } = stored.response;
  return viewOf(row, {
    ...(response as Omit<QueryRunResponse, "expiresAt" | "stale" | "refresh" | "saved">),
    saved: saved === null ? null : { ...saved, readAt: new Date(saved.readAt) },
    expiresAt: null,
    // Una consulta larga nunca entrega lo vencido: lo suyo es siempre lo que acaba de leer, o lo vigente.
    stale: false,
    refresh: null,
  });
}

/**
 * Pide cancelar una consulta larga. Si todavía no empezó, queda cancelada al instante. Si corre,
 * se marca: quien la corre mira la marca (cada segundo) y la corta en la fuente. Cancelar una
 * que ya terminó no hace nada.
 *
 * Pide lo mismo que verla: quien ya no puede ejecutar consultas no la encuentra. Si pierde
 * el permiso con una en la cola, falla sin tocar la fuente al autorizarse de nuevo; una que ya está
 * corriendo sigue hasta terminar o hasta su tiempo máximo (ADR 0034).
 */
export async function cancelQueryJob(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
  jobId: string,
): Promise<QueryJobView> {
  await assertStillQueries(deps, actor, workspaceId);
  const row = await findOwn(deps, actor, workspaceId, jobId);
  if (row.status !== "queued" && row.status !== "running") return viewOf(row, null);
  // Sin empezar y sin nadie que la tenga: se cierra aquí mismo. Si la señal la tenía, la lista se corta
  // sola en ella (ya no está pendiente) hasta que quien corre la vuelva a escribir (ADR 0118).
  // En `read committed`, como todas las transacciones de la cola (ADR 0118, "El orden de los
  // candados"): no el nivel que la base traiga por omisión.
  const closed = await deps.db.transaction(async (tx) => {
    const [done] = await closeAndRelease(
      tx,
      () =>
        tx
          .update(queryJob)
          .set(closedFields(deps, "cancelled"))
          .where(
            and(
              eq(queryJob.id, row.id),
              eq(queryJob.status, "queued"),
              or(isNull(queryJob.leaseUntil), sql`${queryJob.leaseUntil} < now()`),
            ),
          )
          .returning(),
      // Una consulta en cola no tiene lugar; si quedó una fila con su número, se va con ella.
      (rows) => (rows.length > 0 ? [row.id] : []),
    );
    return done;
  }, SLOT_ISOLATION);
  if (closed) {
    wakeConnection(deps);
    deps.logger.info("query.job.cancelled", { jobId: row.id, state: "queued" });
    return viewOf(closed, null);
  }
  // Corriendo, o tomada hace un instante: se marca y se le avisa a quien la tenga. `run_after`
  // adelantado hace que una fuente de trabajos largos lo vea en la llamada que viene.
  const [marked] = await deps.db
    .update(queryJob)
    .set({
      cancelRequestedAt: sql`coalesce(${queryJob.cancelRequestedAt}, now())`,
      runAfter: sql`now()`,
    })
    .where(and(eq(queryJob.id, row.id), inArray(queryJob.status, ["queued", "running"])))
    .returning();
  deps.logger.info("query.job.cancel_requested", { jobId: row.id });
  kickQueryJobs(deps);
  const [after] = marked
    ? [marked]
    : await deps.db.select().from(queryJob).where(eq(queryJob.id, row.id));
  if (!after) throw notFound();
  return viewOf(after, null);
}

// ── Cerrar ─────────────────────────────────────────────────────────────────────────────

/** Lo que queda en la fila cuando la consulta termina, de cualquier manera. */
function closedFields(deps: QueryJobDeps, status: "succeeded" | "failed" | "cancelled") {
  return {
    status,
    request: null,
    ticket: null,
    leaseUntil: null,
    slotId: null,
    finishedAt: sql`now()`,
    expiresAt: sql`now() + ${interval(deps.resultTtlMs)}`,
  };
}

/**
 * Cierra una consulta y suelta su lugar, en una transacción y en este orden: la consulta primero y
 * su lugar después (ADR 0118). El paso que toma el lugar de una consulta larga anota la
 * consulta antes de tocar la fila del lugar; con el orden al revés, un cierre y un paso a la vez se
 * esperarían el uno al otro. Lo usan `finish` y la cancelación.
 */
async function closeAndRelease<T>(
  tx: DatabaseExecutor,
  close: () => Promise<T>,
  slotIdsOf: (closed: T) => readonly (string | null)[],
): Promise<T> {
  const closed = await close();
  await releaseSlots(tx, slotIdsOf(closed));
  return closed;
}

/**
 * Se soltó un lugar o se cerró una consulta: en modo servidor se despierta a la corredora (ADR 0118).
 * Va después de confirmar la transacción que soltó. La señal no se escribe aquí: una consulta que ya
 * no está pendiente corta la lista sola (nadie retiene detrás de ella), y quien corre la vuelve a
 * escribir. Nunca falla.
 */
function wakeConnection(deps: QueryJobDeps): void {
  kickQueryJobs(deps);
}

/**
 * Suelta lugares. Se le pasa la transacción que cierra la consulta: cerrar y soltar son una sola
 * escritura. Si el proceso muere entre las dos, quedaría la consulta cerrada y el lugar
 * sin dueño hasta que venciera, quitándole un lugar a la conexión.
 */
async function releaseSlots(db: DatabaseExecutor, slotIds: readonly (string | null)[]) {
  const ids = slotIds.filter((id): id is string => id !== null);
  if (ids.length > 0) await db.delete(querySlot).where(inArray(querySlot.id, ids));
}

/**
 * Cierra la consulta. Solo si sigue corriendo: una que otra llamada ya dio por interrumpida no
 * se reescribe como exitosa. Si se perdió la carrera, el resultado que quedó guardado se borra.
 */
async function finish(
  deps: QueryJobDeps,
  job: Claimed,
  status: "succeeded" | "failed" | "cancelled",
  extra: { error?: PublicError; resultKey?: string } = {},
): Promise<void> {
  // El lugar se suelta aunque otra llamada haya cerrado la consulta: es el de esta llamada. Las dos
  // escrituras van en una transacción: o quedan las dos, o ninguna (y la consulta sigue abierta
  // con su lugar anotado, que es lo que la limpieza de las interrumpidas sabe recoger).
  const closed = await deps.db.transaction(
    (tx) =>
      // Su lugar lleva el número de la consulta (ADR 0118); `slotId` es el mismo.
      closeAndRelease(
        tx,
        () =>
          tx
            .update(queryJob)
            .set({ ...closedFields(deps, status), ...extra })
            .where(and(eq(queryJob.id, job.id), eq(queryJob.status, "running")))
            .returning({ id: queryJob.id }),
        () => [job.slotId, job.id],
      ),
    SLOT_ISOLATION,
  );
  wakeConnection(deps);
  if (closed.length === 0) {
    deps.logger.warn("query.job.closed_elsewhere", { jobId: job.id, wanted: status });
    if (extra.resultKey !== undefined) {
      // Otra llamada que recogió el mismo trabajo pudo cerrarla con este mismo archivo: ese es
      // su resultado y no se borra (revisión). Solo se borra lo que quedó sin dueño.
      const [now] = await deps.db
        .select({ resultKey: queryJob.resultKey })
        .from(queryJob)
        .where(eq(queryJob.id, job.id));
      if (now?.resultKey !== extra.resultKey) {
        await deps.files.delete(extra.resultKey).catch(() => {});
      }
    }
  }
}

/** Lo que el historial necesita de una consulta pedida que se cerró sin haber corrido bien. */
interface ClosedRun {
  id: string;
  workspaceId: string;
  userId: string;
  origin: QueryOrigin;
  connectionId: string;
  startedAt: Date | null;
  createdAt: Date;
}

/**
 * Deja en el historial una consulta que pasó la autorización y se cerró sin ejecutarse del todo
 * (ADR 0031, paso 9: una fila por cada ejecución autorizada). Sin los valores ni el dataset: la
 * consulta guardada ya no los tiene.
 */
async function recordClosed(deps: QueryJobDeps, run: ClosedRun, error: PublicError) {
  const since = (run.startedAt ?? run.createdAt).getTime();
  try {
    await deps.db
      .insert(queryRun)
      .values({
        id: run.id,
        workspaceId: run.workspaceId,
        userId: run.userId,
        origin: run.origin,
        connectionId: run.connectionId,
        status: "failed",
        fromCache: false,
        durationMs: Math.max(0, Math.round(Date.now() - since)),
        errorCode: error.code,
        error: error.details ?? null,
      })
      .onConflictDoNothing();
  } catch (insertError) {
    deps.logger.error("query.job.record_failed", { jobId: run.id, error: insertError });
  }
}

/**
 * Las consultas que corrían enteras en una llamada que se cortó: no se vuelven a lanzar. Quien
 * las corría renovaba su toma; si dejó de hacerlo, se cortó.
 *
 * Su lugar en la conexión no se suelta de inmediato: la fuente puede seguir con la consulta hasta
 * su tiempo máximo (en Postgres, `statement_timeout`), aunque nadie espere el resultado. Queda
 * ocupado hasta ese momento y se va solo (revisión).
 */
async function failAbandoned(deps: QueryJobDeps): Promise<number> {
  const lost = and(
    eq(queryJob.status, "running"),
    isNull(queryJob.ticket),
    sql`${queryJob.leaseUntil} < now()`,
  );
  const lostRows = (db: DatabaseExecutor) =>
    db
      .select({
        id: queryJob.id,
        workspaceId: queryJob.workspaceId,
        userId: queryJob.userId,
        origin: queryJob.origin,
        connectionId: queryJob.connectionId,
        startedAt: queryJob.startedAt,
        createdAt: queryJob.createdAt,
        slotId: queryJob.slotId,
        deadlineAt: queryJob.deadlineAt,
      })
      .from(queryJob)
      .where(lost);
  // La pregunta barata, fuera de una transacción: casi siempre no hay ninguna.
  if ((await lostRows(deps.db)).length === 0) return 0;
  const error: PublicError = {
    code: "conflict",
    message: "The query was interrupted before it finished",
    details: { reason: "abandoned" },
  };
  // Cerrar y soltar (o acortar) el lugar, en una transacción. Las filas se leen otra vez
  // adentro y con su candado: el lugar que se suelta es el que tienen anotado al cerrar, no el que
  // tenían al preguntar.
  //
  // Salta las que otro tiene tomadas (ADR 0118, "El orden de los candados"): toma varias filas, y dos
  // llamadas a la vez (dos instancias) podían tomarlas en órdenes distintos y esperarse la una a la
  // otra. Una perdida que otro tiene (quien la cierra, o otra llamada que la da por perdida) se mira
  // en la llamada siguiente. En `read committed`, como todas las transacciones de la cola.
  const { before, rows } = await deps.db.transaction(async (tx) => {
    const locked = await lostRows(tx).for("update", { of: queryJob, skipLocked: true });
    const done = await tx
      .update(queryJob)
      .set({ ...closedFields(deps, "failed"), error })
      .where(
        and(
          lost,
          inArray(
            queryJob.id,
            locked.map((row) => row.id),
          ),
        ),
      )
      .returning({ id: queryJob.id });
    const closedNow = new Set(done.map((row) => row.id));
    for (const row of locked) {
      if (!closedNow.has(row.id) || row.slotId === null) continue;
      if (row.deadlineAt === null) {
        // No llegó a tener tiempo fijado: la fuente no alcanzó a recibirla.
        await releaseSlots(tx, [row.slotId]);
      } else {
        await tx
          .update(querySlot)
          .set({
            expiresAt: sql`least(${querySlot.expiresAt}, ${row.deadlineAt.toISOString()}::timestamptz + ${interval(SLOT_MARGIN_MS)})`,
          })
          .where(eq(querySlot.id, row.slotId));
      }
    }
    return { before: locked, rows: done };
  }, SLOT_ISOLATION);
  const closed = new Set(rows.map((row) => row.id));
  for (const row of before) if (closed.has(row.id)) await recordClosed(deps, row, error);
  if (closed.size > 0) wakeConnection(deps);
  if (rows.length > 0) deps.logger.warn("query.job.abandoned", { jobs: rows.map((row) => row.id) });
  return rows.length;
}

// ── La cola ────────────────────────────────────────────────────────────────────────────

interface Claimed {
  id: string;
  workspaceId: string;
  userId: string;
  connectionId: string;
  connectorId: string;
  origin: QueryOrigin;
  request: string | null;
  ticket: JobTicket | null;
  slotId: string | null;
  createdAt: Date;
  startedAt: Date | null;
  deadlineAt: Date | null;
  cancelRequested: boolean;
  /** Es el refresco de lo vencido de una llave de la caché (de segundo plano). */
  refresh: boolean;
  queryMaxConcurrent: number | null;
  /** La hora de la base al tomarla. */
  now: Date;
  /** Se queda esperando en el mismo proceso, o suelta la llamada entre una pregunta y otra. */
  whole: boolean;
}

export interface QueryJobsResult {
  claimed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  /** Seguirán en otra llamada: la fuente aún trabaja, o la conexión no tenía lugar. */
  waiting: number;
  abandoned: number;
  expired: number;
}

export interface RunQueryJobsOptions {
  /** Cuántas consultas enteras toma esta llamada, como máximo. */
  maxWhole?: number;
  /** Cuántos intentos hace esta llamada, como máximo (cuenta los que no encuentran lugar). */
  maxTotal?: number;
}

function isAsync(deps: QueryJobDeps, connectorId: string): boolean {
  return deps.registry.get(connectorId)?.manifest.capabilities.includes("async_jobs") ?? false;
}

/** Los conectores instalados que lanzan trabajos en la fuente (`async_jobs`). */
function asyncConnectorIds(deps: QueryJobDeps): string[] {
  return deps.registry
    .list()
    .filter((manifest) => manifest.capabilities.includes("async_jobs"))
    .map((manifest) => manifest.id);
}

/** Lo que necesita quien escribe la señal de la familia de una conexión (ADR 0118, segunda ronda). */
async function signalInputFor(
  deps: QueryJobDeps,
  exec: DatabaseExecutor,
  connectionId: string,
): Promise<SignalInput> {
  const [owner] = await exec
    .select({ connectorId: connection.connectorId })
    .from(connection)
    .where(eq(connection.id, connectionId));
  return signalInput(
    deps,
    owner !== undefined && isAsync(deps, owner.connectorId) ? "async" : "whole",
  );
}

function signalInput(deps: QueryJobDeps, family: "whole" | "async"): SignalInput {
  return {
    family,
    install: deps.concurrency,
    asyncConnectorIds: asyncConnectorIds(deps),
    requestVersion: QUERY_JOB_REQUEST_VERSION,
  };
}

/**
 * Toma lo que esté pendiente: dos instancias a la vez no toman la misma. Las consultas que corren
 * enteras y las de fuentes que lanzan trabajos se buscan aparte (revisión): muchas enteras en
 * espera no dejan sin turno a las otras, que solo piden unos segundos por llamada. En cada
 * familia, las consultas que pidió una persona van antes que los refrescos de lo vencido.
 */
async function claim(
  deps: QueryJobDeps,
  want: {
    family: "whole" | "async";
    /** Solo lo que pidió una persona, solo los refrescos de lo vencido, o ambos. */
    kind: "foreground" | "background" | "any";
    limit: number;
    /**
     * Las activas de la señal, con la última toma que se les vio al elegirlas: se toman primero,
     * aunque su próximo intento todavía no haya llegado (su lugar la está esperando), pero solo
     * mientras nadie las haya vuelto a tomar desde entonces (`Elected`).
     */
    elected?: Elected;
  },
): Promise<Claimed[]> {
  const asyncIds = asyncConnectorIds(deps);
  if (want.limit <= 0 || (want.family === "async" && asyncIds.length === 0)) return [];
  // En `read committed`, como todas las transacciones de la cola (ADR 0118, "El orden de los
  // candados"): cada sentencia ve lo que confirmaron las demás, y `skip locked` salta lo tomado.
  return deps.db.transaction(async (tx) => {
    const clock = await tx.execute<{ now: Date | string }>(sql`select now() as now`);
    const at = clock.rows[0]?.now;
    const now = at instanceof Date ? at : new Date(String(at));
    const pending = async (family: "whole" | "async", limit: number) => {
      const preferred = electedSql(want.elected);
      const claimable = and(
        or(
          eq(queryJob.status, "queued"),
          // Una fuente que lanzó su trabajo: se sigue en cada llamada.
          and(eq(queryJob.status, "running"), isNotNull(queryJob.ticket)),
        ),
        preferred === undefined
          ? sql`${queryJob.runAfter} <= now()`
          : or(sql`${queryJob.runAfter} <= now()`, preferred),
        or(isNull(queryJob.leaseUntil), sql`${queryJob.leaseUntil} < now()`),
        sql`${queryJob.requestVersion} <= ${QUERY_JOB_REQUEST_VERSION}`,
        familyFilter(connection.connectorId, family, asyncIds),
        want.kind === "foreground"
          ? isNull(queryJob.refreshKey)
          : want.kind === "background"
            ? isNotNull(queryJob.refreshKey)
            : undefined,
      );
      // El orden de la toma (`takeOrder`, el mismo con que se escribe la señal): por turnos entre
      // personas (ADR 0114), y lo que pidió una persona antes que los refrescos de lo vencido (ADR
      // 0111, "Cambios de la revisión"). "Hace más que no se le toma una" se mide con la última toma
      // (`claimed_at`), haya encontrado lugar o no: con la primera, una consulta que vuelve a la cola
      // sin lugar conservaba su puesto para siempre (revisión).
      // `for update` no admite una ventana en la misma consulta: se eligen primero los candidatos,
      // con holgura por si otra instancia ya tomó alguno, y después se toman con candado.
      const candidates = await tx
        .select({ id: queryJob.id })
        .from(queryJob)
        .innerJoin(connection, eq(connection.id, queryJob.connectionId))
        .where(claimable)
        .orderBy(
          // Primero la activa de la señal (ADR 0118): es la única que retiene un lugar, y ese lugar la
          // espera a ella. Sin esto, con más consultas sin lugar que intentos por llamada, la que sí
          // tiene lugar quedaba detrás de las que no, y el lugar se quedaba vacío.
          ...(preferred === undefined ? [] : [sql`(${preferred}) desc`]),
          ...takeOrder(tx, family, asyncIds),
        )
        .limit(Math.max(limit * 4, limit + 20));
      const rank = new Map(candidates.map((candidate, index) => [candidate.id, index]));
      const ranked = [...rank.keys()];
      // Solo se le pone candado a lo que se va a tomar: de a tandas, en el orden de los turnos, de
      // tantas como falten. Con candado sobre todos los candidatos, otra llamada a la vez (otra
      // instancia, o la que parte al pedirse una consulta) los saltaba todos y no tomaba nada,
      // aunque hubiera trabajo de sobra (revisión). Lo que otra llamada ya tiene se salta, y se
      // sigue con los candidatos que vienen.
      const locked: {
        job: typeof queryJob.$inferSelect;
        connectorId: string;
        queryMaxConcurrent: number | null;
      }[] = [];
      for (let from = 0; from < ranked.length && locked.length < limit; ) {
        const batch = ranked.slice(from, from + (limit - locked.length));
        from += batch.length;
        const rows = await tx
          .select({
            job: queryJob,
            connectorId: connection.connectorId,
            queryMaxConcurrent: connection.queryMaxConcurrent,
          })
          .from(queryJob)
          .innerJoin(connection, eq(connection.id, queryJob.connectionId))
          .where(and(inArray(queryJob.id, batch), claimable))
          .for("update", { of: queryJob, skipLocked: true });
        locked.push(...rows.sort((a, b) => (rank.get(a.job.id) ?? 0) - (rank.get(b.job.id) ?? 0)));
      }
      return locked;
    };
    const rows = await pending(want.family, want.limit);

    const taken: Claimed[] = [];
    for (const { job, connectorId, queryMaxConcurrent } of rows) {
      // Una toma corta, que quien la corre renueva mientras vive (revisión).
      await tx
        .update(queryJob)
        .set({
          status: "running",
          leaseUntil: sql`now() + ${interval(HEARTBEAT_LEASE_MS)}`,
          startedAt: sql`coalesce(${queryJob.startedAt}, now())`,
          // La última toma, encuentre lugar o no: es lo que ordena los turnos entre personas. Siempre
          // mayor que la anterior de la misma consulta, aunque dos transacciones empiecen en el mismo
          // microsegundo o el reloj de la base retroceda: así una toma nueva nunca deja el mismo valor,
          // y la condición de la elegida (`electedSql`) es exacta. La fila ya tiene candado.
          claimedAt: sql`greatest(now(), ${queryJob.claimedAt} + interval '1 microsecond')`,
        })
        .where(eq(queryJob.id, job.id));
      taken.push({
        id: job.id,
        workspaceId: job.workspaceId,
        userId: job.userId,
        connectionId: job.connectionId,
        connectorId,
        origin: job.origin,
        request: job.request,
        ticket: job.ticket === null ? null : (job.ticket as JobTicket),
        slotId: job.slotId,
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        deadlineAt: job.deadlineAt,
        cancelRequested: job.cancelRequestedAt !== null,
        refresh: job.refreshKey !== null,
        queryMaxConcurrent,
        now,
        whole: !isAsync(deps, connectorId),
      });
    }
    return taken;
  }, SLOT_ISOLATION);
}

/**
 * Las activas que eligió una llamada al escribir la señal: su número y su última toma (`claimed_at` en
 * microsegundos, como texto exacto; `null` si nunca se tomó) tal como la vio al elegirla.
 */
type Elected = ReadonlyMap<string, string | null>;

/**
 * La condición de una elegida que nadie volvió a tomar desde que se la eligió: su `claimed_at` sigue
 * siendo el que se le vio. Cada toma lo deja estrictamente mayor que el anterior (`claim`), así que la
 * igualdad no depende de que dos tomas caigan en microsegundos distintos. Si esta misma llamada la
 * intentó y volvió a la cola sin lugar, o si otra instancia la tomó entretanto, ya no se la prefiere:
 * va por su turno y su `run_after`, como todas. Sin elegidas, `undefined`.
 */
function electedSql(elected: Elected | undefined): SQL | undefined {
  if (elected === undefined || elected.size === 0) return undefined;
  return or(
    ...[...elected].map(([id, claimedMicros]) =>
      and(
        eq(queryJob.id, id),
        claimedMicros === null
          ? isNull(queryJob.claimedAt)
          : sql`(extract(epoch from ${queryJob.claimedAt}) * 1000000)::bigint = ${claimedMicros}::bigint`,
      ),
    ),
  );
}

/** Lo que dura cada pedido de la cola, para el registro y para la llamada de tareas. */
type Outcome = "succeeded" | "failed" | "cancelled" | "waiting";

/** Borra lo vencido: filas, y sus resultados del almacén. */
async function removeExpired(deps: QueryJobDeps): Promise<number> {
  const rows = await deps.db
    .delete(queryJob)
    .where(and(isNotNull(queryJob.expiresAt), lt(queryJob.expiresAt, sql`now()`)))
    .returning({ resultKey: queryJob.resultKey });
  for (const row of rows) {
    if (row.resultKey !== null) await deps.files.delete(row.resultKey).catch(() => {});
  }
  return rows.length;
}

let lastOrphanSweep = 0;
const ORPHAN_SWEEP_EVERY_MS = 10 * 60_000;

/**
 * Archivos de resultados cuya fila ya no existe (se borró la conexión, y con ella sus consultas).
 * Se revisa cada diez minutos como mucho.
 */
async function removeOrphans(deps: QueryJobDeps): Promise<void> {
  if (Date.now() - lastOrphanSweep < ORPHAN_SWEEP_EVERY_MS) return;
  lastOrphanSweep = Date.now();
  const files = await deps.files.list("query-jobs/");
  const byId = new Map(
    files.flatMap((file) => {
      const id = /([0-9a-f-]{36})\.json$/.exec(file.key)?.[1];
      return id === undefined ? [] : [[id, file.key] as const];
    }),
  );
  if (byId.size === 0) return;
  const alive = await deps.db
    .select({ id: queryJob.id })
    .from(queryJob)
    .where(inArray(queryJob.id, [...byId.keys()]));
  const aliveIds = new Set(alive.map((row) => row.id));
  for (const [id, key] of byId) if (!aliveIds.has(id)) await deps.files.delete(key).catch(() => {});
}

/**
 * Lo que hace cada llamada de tareas con las consultas largas.
 *
 * Cambia "una consulta entera por llamada" del ADR 0034 (ADR 0118): una llamada corre a lo más
 * `maxWhole` consultas enteras (una, de fábrica), pero un intento que no encuentra lugar en su
 * conexión no cuenta como esa corrida: la llamada sigue con el candidato siguiente, en el orden de los
 * turnos, hasta que una corra, no haya más, o los intentos lleguen a `maxTotal` (`JOBS_PER_TICK`,
 * contando también las fuentes con trabajos). Un intento nunca espera un lugar dentro de la llamada.
 *
 * - Al empezar, escribe y renueva la señal de cada familia (ADR 0118, segunda ronda) y se intenta
 *   primero a la activa: es la única que retiene un lugar, y ese lugar la espera a ella.
 * - Los refrescos tienen su intento propio: primero lo que pidió una persona, con a lo más un intento
 *   menos que el tope; si ninguna de primer plano corrió, sigue el tramo de refrescos con lo que queda
 *   (siempre uno, como mínimo). Si una de primer plano corrió, los refrescos esperan a la siguiente
 *   llamada (ADR 0111).
 * - En cuanto decidió sus intentos (cada uno tomó su lugar o se quedó sin él), y antes de esperar a
 *   que corran, vuelve a escribir la señal para la próxima oportunidad. En modo servidor, si quedó
 *   una activa y algo corrió, despierta a otra corredora para que la tome.
 */
export async function runQueryJobs(
  deps: QueryJobDeps,
  options: RunQueryJobsOptions = {},
): Promise<QueryJobsResult> {
  const result: QueryJobsResult = {
    claimed: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    waiting: 0,
    abandoned: await failAbandoned(deps),
    expired: 0,
  };
  const maxWhole = options.maxWhole ?? WHOLE_RUNS_PER_TICK;
  const maxTotal = options.maxTotal ?? JOBS_PER_TICK;
  const families: ("whole" | "async")[] =
    asyncConnectorIds(deps).length > 0 ? ["whole", "async"] : ["whole"];
  /**
   * Escribe y renueva la señal de las familias; devuelve sus activas. Nunca lanza. `attempted`: las que
   * esta llamada intentó y no encontraron lugar en su conexión.
   */
  const signal = async (attempted?: ReadonlySet<string>): Promise<Elected> => {
    const active = new Map<string, string | null>();
    for (const family of families) {
      try {
        const written = await refreshSignal(deps.db, { ...signalInput(deps, family), attempted });
        // Solo la que retiene para quien lee: con la última sin `last_granted`, nadie le guarda lugar,
        // y preferirla la pasaría delante de los turnos sin la razón de la excepción a P4 (ADR 0118).
        const counted = countedActive(written);
        if (counted !== null) active.set(counted.id, counted.claimedMicros);
      } catch (error) {
        // Sin señal nueva, la anterior vence sola: nada retiene más de su vigencia.
        deps.logger.warn("query.job.signal_not_written", { family, error });
      }
    }
    return active;
  };
  const elected = await signal();
  const done: Promise<Outcome>[] = [];
  /** Las que esta llamada intentó y no encontraron lugar en su conexión. */
  const connectionFull = new Set<string>();
  /** Corre una consulta: dice enseguida si tomó lugar (o se cerró), sin esperar a que termine. */
  const run = (job: Claimed): Promise<boolean> => {
    result.claimed += 1;
    let slotted: () => void = () => {};
    const hasSlot = new Promise<boolean>((resolve) => {
      slotted = () => resolve(true);
    });
    const outcome = work(deps, job, slotted, (block) => {
      if (block === "connection") connectionFull.add(job.id);
    })
      .catch((error: unknown): Outcome => {
        // Algo inesperado (la base, el almacén): la toma vence sola y se resuelve como cualquier
        // llamada cortada. No se pierde en silencio.
        deps.logger.error("query.job.work_failed", { jobId: job.id, error });
        return "waiting";
      })
      .then((value) => {
        result[value] += 1;
        return value;
      });
    done.push(outcome);
    // Corrió si tomó su lugar o si se cerró sin él (cancelada, ilegible): las dos cosas gastan la
    // corrida de la llamada, como antes. Sin lugar no es correr.
    return Promise.race([hasSlot, outcome.then((value) => value !== "waiting")]);
  };
  const wholeLimit = Math.min(maxWhole, maxTotal);
  // Las fuentes que lanzan trabajos piden unos segundos por llamada: van aparte, y a la vez.
  const asyncRows = await claim(deps, {
    family: "async",
    kind: "any",
    // Un intento queda para las consultas enteras. Con un solo intento en total (la corredora que
    // parte al pedirse una consulta), las enteras van primero y las fuentes con trabajos, si no hubo
    // ninguna (abajo).
    limit: maxTotal - (wholeLimit > 0 ? 1 : 0),
    elected,
  });
  const attemptsLeft = maxTotal - asyncRows.length;
  /** Lo que corrió en la llamada, entre las dos familias. */
  let ranTotal = 0;
  const whole = async () => {
    if (wholeLimit <= 0) return;
    let attempts = 0;
    let ran = 0;
    // Mientras ninguna de primer plano haya corrido, un intento queda para los refrescos (si el tope
    // lo permite y las corridas enteras no lo piden todo). En cuanto una corre, la llamada ya usó
    // su corrida y los refrescos esperan: el intento reservado ya no hace falta.
    const reserved = () => (ran === 0 && attemptsLeft > wholeLimit && attemptsLeft >= 2 ? 1 : 0);
    // Un solo orden de candidatos: primero la activa de la señal (sea de primer plano o refresco: su
    // lugar la espera), después lo de primer plano y por último los refrescos.
    for (const [kind, reserve] of [
      ["any", reserved],
      ["background", () => 0],
    ] as const) {
      if (ran >= wholeLimit) break;
      while (ran < wholeLimit && attempts < attemptsLeft - reserve()) {
        // Se toman de a las que falten por correr, a la vez; las que no encuentran lugar se
        // reponen con las siguientes, sin pasar de los intentos que caben.
        const batch = await claim(deps, {
          family: "whole",
          kind,
          limit: Math.min(wholeLimit - ran, attemptsLeft - reserve() - attempts),
          elected,
        });
        if (batch.length === 0) break;
        attempts += batch.length;
        // Sin lugar no es correr: la llamada sigue con los candidatos siguientes.
        const decided = await Promise.all(batch.map(run));
        ran += decided.filter(Boolean).length;
      }
      // Si una corrió, la llamada ya usó su corrida entera.
      if (ran > 0) break;
    }
    ranTotal += ran;
    // Sin ninguna entera que intentar, el intento que quedaba va a las fuentes con trabajos.
    if (attempts === 0) {
      const spare = await claim(deps, {
        family: "async",
        kind: "any",
        limit: attemptsLeft,
        elected,
      });
      ranTotal += (await Promise.all(spare.map(run))).filter(Boolean).length;
    }
  };
  const decidedAsync = Promise.all(asyncRows.map(run)).then((decided) => {
    ranTotal += decided.filter(Boolean).length;
  });
  await Promise.all([decidedAsync, whole()]);
  // Decididos los intentos, y antes de esperar a que corran: la señal para la próxima oportunidad.
  const next = await signal(connectionFull);
  // En modo servidor, la próxima oportunidad es otra corredora: si algo corrió y quedó una activa,
  // se la despierta ahora (si no hay corredoras libres, queda el despertar pendiente).
  if (ranTotal > 0 && next.size > 0) kickQueryJobs(deps);
  await Promise.all(done);
  // Lo vencido se limpia después de trabajar, para no demorar lo que espera.
  result.expired = await removeExpired(deps).catch(() => 0);
  await removeOrphans(deps).catch(() => {});
  return result;
}

// ── En el proceso, sin esperar a la llamada de tareas ──────────────────────────────────

/** Cuántas llamadas propias corren a la vez en este proceso. */
let inFlight = 0;
const MAX_LOCAL_RUNS = 8;
/**
 * Alguien pidió despertar a la corredora con las `MAX_LOCAL_RUNS` ocupadas (ADR 0118, segunda ronda).
 * La primera que termina, después de descontarse, vuelve a llamar: el despertar no se pierde.
 */
let wakePending = false;
/** Quienes esperan a que el proceso no tenga llamadas propias corriendo (`localRunsIdle`). */
const idleWaiters = new Set<() => void>();

/**
 * Se cumple cuando el proceso no tiene ninguna llamada propia corriendo ni un despertar pendiente.
 * Sirve para apagar el proceso sin cortarlas, y a las pruebas para no dejarle trabajo a la siguiente.
 */
export function localRunsIdle(): Promise<void> {
  if (inFlight === 0 && !wakePending) return Promise.resolve();
  return new Promise<void>((resolve) => {
    idleWaiters.add(resolve);
  });
}

/**
 * En modo servidor el proceso sigue vivo después de responder: toma lo pedido de inmediato. En
 * serverless lo que corre después de responder se corta, así que lo toma la próxima llamada de
 * tareas. Nunca lanza.
 */
export function kickQueryJobs(deps: QueryJobDeps): void {
  if (!deps.resident) return;
  if (inFlight >= MAX_LOCAL_RUNS) {
    wakePending = true;
    return;
  }
  inFlight += 1;
  void runQueryJobs(deps, { maxWhole: 1, maxTotal: 1 })
    .catch((error: unknown) => deps.logger.error("query.job.kick_failed", { error }))
    .finally(() => {
      inFlight -= 1;
      if (wakePending) {
        wakePending = false;
        kickQueryJobs(deps);
      }
      if (inFlight === 0 && !wakePending) {
        for (const resolve of [...idleWaiters]) resolve();
        idleWaiters.clear();
      }
    });
}

// ── Trabajar una consulta ──────────────────────────────────────────────────────────────

function isCancelled(error: unknown): boolean {
  return isAppError(error) && error.details.reason === "cancelled";
}

/** El error del plazo de la consulta (`limitError("timeout", "time", …)`). */
function isTimeLimit(error: unknown): boolean {
  return isAppError(error) && error.code === "source_error" && error.details.limit === "time";
}

function isSuspended(error: unknown): boolean {
  return error instanceof Error && error.name === "QuerySuspended";
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

async function openRequest(deps: QueryJobDeps, job: Claimed): Promise<StoredRequest> {
  if (job.request === null) throw new AppError("internal", "The query job has no request");
  const text = await deps.box.open(job.request, sealContext(job.workspaceId, job.id));
  return readStoredRequest(JSON.parse(text));
}

/**
 * Trabaja una consulta tomada. `onSlot` se llama en cuanto tiene su lugar (antes de correrla): la
 * llamada escribe la señal de la próxima oportunidad sin esperar a que la consulta termine.
 * `onNoSlot` se llama si vuelve a la cola sin lugar, con la razón: si fue su conexión, la señal que
 * escribe la llamada deja concedido al refresco (ADR 0118, segunda ronda).
 */
async function work(
  deps: QueryJobDeps,
  job: Claimed,
  onSlot: () => void = () => {},
  onNoSlot: (block: SlotBlock) => void = () => {},
): Promise<Outcome> {
  const log = deps.logger.child({ jobId: job.id, workspaceId: job.workspaceId });
  /** Si en esta llamada la consulta llegó a quien conduce su fuente, que detiene lo suyo. */
  const driven = { reached: false };
  /**
   * La consulta se cierra y su trabajo sigue en la fuente sin que nadie lo vaya a recoger: quien
   * la pidió perdió el permiso o el acceso, o se borró el dataset, entre lanzar y recoger. Se
   * detiene, en vez de dejarlo correr hasta su propio tiempo (revisión de la integración).
   */
  const stopOrphan = async (): Promise<void> => {
    if (job.ticket === null || driven.reached) return;
    const stopped = await stopSourceJob(
      deps,
      { workspaceId: job.workspaceId, connectionId: job.connectionId, ticket: job.ticket },
      deps.stopGraceMs ?? STOP_GRACE_MS,
    );
    log.info("query.job.orphan_stopped", { stopped });
  };
  const fail = async (error: PublicError, record = false): Promise<Outcome> => {
    await finish(deps, job, "failed", { error });
    // Pasó la autorización al pedirse: si no llegó a ejecutarse bien, el historial lo cuenta.
    if (record) await recordClosed(deps, job, error);
    log.warn("query.job.failed", { error });
    await stopOrphan();
    return "failed";
  };

  // Cancelada antes de que la fuente supiera de ella: no hay nada que detener.
  if (job.cancelRequested && job.ticket === null) {
    await finish(deps, job, "cancelled");
    log.info("query.job.cancelled", { state: "before_start" });
    return "cancelled";
  }

  let request: StoredRequest;
  try {
    request = await openRequest(deps, job);
  } catch (error) {
    log.error("query.job.unreadable_request", { error });
    return fail(
      {
        code: "internal",
        message: "The stored request cannot be read",
        details: { reason: "unreadable_request" },
      },
      true,
    );
  }
  // El tiempo de toda la consulta: el techo de las largas, o menos si quien pidió lo bajó.
  const totalMs = Math.min(deps.jobTimeoutMs, request.limits?.timeoutMs ?? deps.jobTimeoutMs);

  // El lugar en la conexión. Una consulta que ya lanzó su trabajo en la fuente lo conserva, si su
  // fila sigue ahí: una que venció o se vació (la migración 0034 vacía los lugares) ya no es de
  // nadie, y seguir sin lugar pasaría el tope de la conexión (ADR 0114).
  let slot =
    job.slotId !== null && (await slotExists(deps.db, job.slotId))
      ? slotById(deps.db, job.slotId, () => kickQueryJobs(deps))
      : null;
  if (slot === null) {
    const policy = slotPolicyFor(deps.concurrency, job.queryMaxConcurrent);
    const why: { block: SlotBlock } = { block: "connection" };
    slot = await acquireSlot(deps.db, job.connectionId, policy, {
      userId: job.userId,
      // Lo que la consulta puede durar en la fuente, más un margen: ni más (revisión), ni menos.
      holdMs: totalMs + LEASE_GRACE_MS + SLOT_MARGIN_MS,
      wait: false,
      background: job.refresh || isBackgroundRun(job.origin),
      // Su turno es el de cuando se pidió (ADR 0114), y su lugar lleva su número. No se espera dentro
      // de la llamada: sin lugar, se va sin dejar nada escrito. Si es la activa de la señal, quien
      // espera en la cola directa ya le dejó el lugar (ADR 0118, segunda ronda).
      turn: { id: job.id, arrivedAt: job.createdAt },
      afterRelease: () => kickQueryJobs(deps),
      // Tomar el lugar y anotarlo en la consulta, en una sola transacción. Va antes de tocar
      // la fila del lugar: consulta → lugar, el orden con que `finish` cierra una consulta, así que
      // las dos no pueden esperarse la una a la otra.
      onTaken: async (tx, slotId) => {
        await tx.update(queryJob).set({ slotId }).where(eq(queryJob.id, job.id));
      },
      explain: (block) => {
        why.block = block;
      },
      logger: log,
    });
    if (slot === null) {
      // Sin lugar: sigue en la cola. No se espera dentro de la llamada.
      if (Date.now() - job.createdAt.getTime() > deps.jobTimeoutMs) {
        return fail(
          {
            code: "rate_limited",
            message:
              why.block === "person"
                ? "You stayed over your limit of running queries for too long"
                : "The connection stayed busy for too long",
            details: { reason: why.block === "person" ? "person_busy" : "connection_busy" },
          },
          true,
        );
      }
      await deps.db
        .update(queryJob)
        .set({
          status: "queued",
          leaseUntil: null,
          // Sin lugar: si apuntaba a uno que ya no existe, deja de apuntarle.
          slotId: null,
          runAfter: sql`now() + ${interval(NO_SLOT_RETRY_MS)}`,
        })
        .where(and(eq(queryJob.id, job.id), eq(queryJob.status, "running")));
      onNoSlot(why.block);
      return "waiting";
    }
  }
  // Desde aquí, cerrar la consulta suelta este lugar.
  job.slotId = slot.id;
  onSlot();

  // Cancelar: se mira la fila cada segundo, venga de donde venga el pedido. La misma vuelta
  // renueva la toma y corta la consulta si otra llamada la cerró.
  const controller = new AbortController();
  const asyncSource = isAsync(deps, job.connectorId);
  // Una fuente que ya lanzó su trabajo hay que detenerla desde adentro: ahí se ve la marca.
  if (job.cancelRequested && !(asyncSource && job.ticket !== null)) controller.abort();
  const watcher = watchJob(deps, job.id, controller);
  /** Si ya se le pasó la consulta al motor, que deja su propio rastro en el historial. */
  let handedOver = false;

  try {
    // Se fija cuándo se corta por tiempo la primera vez que tiene lugar, no mientras espera uno.
    const [timing] = await deps.db
      .update(queryJob)
      .set({
        slotId: slot.id,
        deadlineAt: sql`coalesce(${queryJob.deadlineAt}, now() + ${interval(totalMs)})`,
      })
      .where(eq(queryJob.id, job.id))
      .returning({
        remainingMs: sql<number>`floor(extract(epoch from (${queryJob.deadlineAt} - now())) * 1000)::bigint`,
      });
    const remainingMs = Math.max(0, Number(timing?.remainingMs ?? totalMs));
    const startedAt = job.startedAt ?? job.now;

    const actor = await findCurrentActor(deps, job);
    if (actor === null) {
      await watcher.stop();
      return await fail({ code: "forbidden", message: "Not allowed: query.edit" });
    }

    const priorMs = Math.max(0, Date.now() - startedAt.getTime());
    // Una fuente que ya lanzó su trabajo y pasó su tiempo necesita unos segundos para detenerlo.
    const limits: LowerLimits = {
      ...request.limits,
      timeoutMs: Math.max(
        job.ticket === null ? 1 : (deps.stopGraceMs ?? STOP_GRACE_MS),
        remainingMs,
      ),
    };
    /** Con qué decisión de acceso corrió: va con el resultado (ADR 0032, tarea 11). */
    const ran: { access?: AccessStamp } = {};
    const runRequest: QueryRunRequest = {
      // Lo que se revisó al pedirla. La decisión de acceso se vuelve a tomar al correr, con
      // quien pidió como es hoy, igual que por el camino directo.
      target: { kind: "stored", stored: request.target },
      params: request.params,
      limits,
      // El umbral de aviso de la conexión se mira al correr: sin lo que aceptó quien pidió, una
      // consulta cuya estimación lo alcanza no se ejecuta (ADR 0090).
      confirmRead: request.confirmRead,
      // La página por la que se pidió (ADR 0183): el motor vuelve a comprobar, con la página de
      // hoy, que su versión publicada declara el dataset.
      ...(request.page === undefined ? {} : { page: request.page }),
      origin: job.origin,
      signal: controller.signal,
      runId: job.id,
      slot,
      background: true,
      priorMs,
      onAccess: (stamp) => {
        ran.access = stamp;
      },
      // Una consulta que ya lanzó su trabajo en la fuente en otra llamada no pasa por la caché:
      // lo que recoja no se puede atar a la generación de invalidación de ahora, y un resultado
      // guardado no detendría el trabajo que sigue corriendo (ADR 0041).
      ...(job.ticket !== null
        ? { cache: "off" as const }
        : request.refresh === undefined
          ? {}
          : {
              // El refresco de lo vencido (ADR 0111): guarda bajo la llave de quien lo recibió.
              cache: "refresh" as const,
              cacheKeyLimits: request.refresh.keyLimits,
            }),
      ...(asyncSource
        ? { driver: asyncDriver(deps, job, controller.signal, { remainingMs, totalMs }, driven) }
        : {}),
    };
    const jobDeps: QueryRunDeps = {
      ...deps,
      limits: { ...deps.limits, timeoutMs: deps.jobTimeoutMs },
    };

    handedOver = true;
    const response = await runQuery(jobDeps, actor, job.workspaceId, runRequest);
    if (request.refresh !== undefined) {
      // Lo que importaba ya quedó en la caché: no hay resultado de consulta larga que guardar ni
      // nadie que lo recoja.
      await watcher.stop();
      await finish(deps, job, "succeeded");
      log.info("query.job.refreshed", { rows: response.rows.length });
      return "succeeded";
    }
    // Sin la decisión no se sabe a quién entregarlo después: no se guarda.
    const { access } = ran;
    if (access === undefined) {
      throw new AppError("internal", "The query ran without its access stamp");
    }
    const key = resultKey(job.workspaceId, job.id);
    // Lo que vale la caché (`expiresAt`) no es de este resultado: la consulta larga guarda el suyo
    // por `QUERY_JOB_RESULT_HOURS`. Sin ese campo el archivo conserva la forma de siempre.
    const { expiresAt: _cacheExpiry, stale: _stale, refresh: _refresh, ...kept } = response;
    const body = JSON.stringify({
      schemaVersion: QUERY_JOB_RESULT_VERSION,
      access,
      response: kept,
    });
    await deps.files.put(key, new TextEncoder().encode(body));
    await watcher.stop();
    await finish(deps, job, "succeeded", { resultKey: key });
    log.info("query.job.succeeded", { rows: response.rows.length });
    return "succeeded";
  } catch (error) {
    // Lo que sigue escribe el estado final: la vuelta de la fila ya no debe tocarlo.
    await watcher.stop();
    if (error instanceof QueryRefreshSkipped) {
      // Otro refresca esta llave, ya hay algo vigente o lo pedido ya no es de esa llave: no era
      // necesario. No es una falla ni deja rastro en el historial.
      await finish(deps, job, "succeeded");
      log.info("query.job.refresh_skipped", { reason: error.reason });
      return "succeeded";
    }
    if (isSuspended(error)) {
      // Sigue en la fuente: se vuelve a preguntar en la próxima llamada, con el mismo lugar.
      await deps.db
        .update(queryJob)
        .set({ leaseUntil: null, runAfter: sql`now() + ${interval(RECHECK_AFTER_MS)}` })
        .where(and(eq(queryJob.id, job.id), eq(queryJob.status, "running")));
      return "waiting";
    }
    if (isCancelled(error)) {
      await finish(deps, job, "cancelled");
      log.info("query.job.cancelled", { state: "running" });
      // Cancelada antes de llegar a quien conduce la fuente (al abrir la sesión, por ejemplo).
      await stopOrphan();
      return "cancelled";
    }
    if (!handedOver && !isAppError(error)) {
      // Algo inesperado entre tomar el lugar y ejecutar (la base, por ejemplo): se cierra y se
      // suelta el lugar en vez de dejarlo tomado hasta que venza (revisión).
      log.error("query.job.start_failed", { error });
      return fail(
        {
          code: "internal",
          message: "The query could not start",
          details: { reason: "start_failed" },
        },
        true,
      );
    }
    return fail(toPublicError(error));
  } finally {
    await watcher.stop();
  }
}

function findCurrentActor(deps: QueryJobDeps, job: Claimed): Promise<Actor | null> {
  return findActor(deps.db, { userId: job.userId, workspaceId: job.workspaceId });
}

interface JobWatcher {
  /** Deja de mirar, y espera a que termine la vuelta que esté en curso. */
  stop(): Promise<void>;
}

/**
 * Mira la fila cada segundo mientras la consulta corre (revisión):
 * - si pidieron cancelarla, o si otra llamada la cerró o ya no existe (se borró su conexión),
 *   activa la señal de quien la corre: la consulta se corta en la fuente en vez de seguir para
 *   nadie;
 * - si a la toma le queda poco, la renueva. Así una llamada viva nunca pierde su consulta, y una
 *   que se cortó se nota en a lo más `HEARTBEAT_LEASE_MS`.
 */
function watchJob(deps: QueryJobDeps, jobId: string, controller: AbortController): JobWatcher {
  let stopped = false;
  let current: Promise<void> | null = null;
  const look = async () => {
    const [row] = await deps.db
      .select({
        status: queryJob.status,
        cancelAt: queryJob.cancelRequestedAt,
        renew: sql<boolean>`${queryJob.leaseUntil} < now() + ${interval(LEASE_RENEW_BELOW_MS)}`,
      })
      .from(queryJob)
      .where(eq(queryJob.id, jobId));
    if (stopped) return;
    // Otra llamada la cerró, o ya no existe: se corta.
    if (row?.status !== "running") {
      if (!controller.signal.aborted) controller.abort();
      return;
    }
    // Pidieron cancelarla: se corta, y se sigue renovando mientras se detiene en la fuente.
    if (row.cancelAt !== null && !controller.signal.aborted) controller.abort();
    if (row.renew === true) {
      await deps.db
        .update(queryJob)
        .set({ leaseUntil: sql`now() + ${interval(HEARTBEAT_LEASE_MS)}` })
        .where(
          and(
            eq(queryJob.id, jobId),
            eq(queryJob.status, "running"),
            isNotNull(queryJob.leaseUntil),
          ),
        );
    }
  };
  const timer = setInterval(() => {
    if (stopped || current !== null) return;
    current = look()
      .catch(() => {})
      .finally(() => {
        current = null;
      });
  }, CANCEL_POLL_MS);
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await current;
    },
  };
}

// ── Fuentes que lanzan trabajos y se recogen después ───────────────────────────────────

/**
 * Cómo se ejecuta contra una fuente con `async_jobs`: lanza el trabajo y guarda su comprobante
 * (solo la primera vez), pregunta si terminó, y le entrega al motor la sesión de la que recoge el
 * resultado. No ejecuta: el motor lee esa sesión con `executeQuery`, el mismo recorrido de
 * límites y normalización, y con la decisión de acceso de quien pidió (ADR 0032). Si la fuente
 * aún trabaja, en un proceso que no se queda vivo suelta la llamada (`QuerySuspended`) y la
 * sigue otra; en uno que sí, espera.
 */
function asyncDriver(
  deps: QueryJobDeps,
  job: Claimed,
  signal: AbortSignal,
  time: { remainingMs: number; totalMs: number },
  driven: { reached: boolean },
): QueryDriver {
  const deadline = performance.now() + time.remainingMs;
  const left = () => Math.max(0, deadline - performance.now());
  const stopGraceMs = deps.stopGraceMs ?? STOP_GRACE_MS;
  return async (input: DriverInput): Promise<DrivenSession> => {
    // Desde aquí, detener el trabajo de la fuente es de este conductor.
    driven.reached = true;
    const { session, query, limits } = input;
    const { start, check, collect, stop } = session;
    if (!start || !check || !collect || !stop) {
      throw new AppError("internal", "The connector does not run jobs", {
        details: { reason: "async_jobs_missing" },
      });
    }
    let ticket = job.ticket;

    /**
     * Una llamada a la fuente con el plazo del trabajo, como el camino directo (`withinTime`).
     * Se deja de esperar al cumplirse el plazo o al cancelar, conteste o no el conector, y la
     * señal que recibe se activa en los dos casos. Si el plazo ya corría, lo gastado se
     * descuenta y el error sigue diciendo el tiempo entero de la consulta.
     */
    const within = <T>(
      work: (call: { signal: AbortSignal }) => Promise<T>,
      late: (value: T) => void = () => {},
    ): Promise<T> =>
      withinTime(
        time.totalMs,
        signal,
        (callSignal) => work({ signal: callSignal }),
        late,
        time.totalMs - left(),
      );

    /**
     * Detiene el trabajo en la fuente, esperando a lo más `stopGraceMs`: un conector que no
     * contesta al detener no deja colgada la consulta, y el lugar de la conexión se suelta igual.
     * Lo que no se alcanzó a detener corre hasta el plazo que se le dio al lanzarlo.
     */
    const stopSource = async (current: JobTicket) => {
      // Un trabajo que ya terminó no es un error.
      await withinTime(
        stopGraceMs,
        undefined,
        (stopSignal) => stop.call(session, current, { signal: stopSignal }),
        () => {},
      ).catch(() => {});
    };

    if (ticket === null) {
      if (input.capabilities.includes("estimate") && session.estimate !== undefined) {
        const estimator = session.estimate;
        const estimate = await within((call) =>
          estimator.call(session, { sql: query.sql, params: query.params }, call),
        );
        const estimated =
          typeof estimate.bytesRead === "number" &&
          Number.isFinite(estimate.bytesRead) &&
          estimate.bytesRead >= 0
            ? estimate.bytesRead
            : null;
        if (estimated !== null && estimated > limits.maxBytesRead) {
          throw limitError("limit_exceeded", "bytes_read", limits.maxBytesRead);
        }
        // El umbral de aviso de la conexión (ADR 0090): antes de lanzar el trabajo en la fuente.
        input.confirmRead(estimated);
      }
      ticket = await within(
        (call) =>
          start.call(
            session,
            {
              sql: query.sql,
              params: query.params,
              limits: {
                // El tope que pediría el motor: sin tope si hay un filtro de filas, que si no
                // cortaría las que la persona sí recibe (ADR 0032).
                maxRows: input.sourceMaxRows,
                maxBatchRows: Math.min(BATCH_ROWS, input.sourceMaxRows),
                timeoutMs: Math.max(1, Math.ceil(left())),
                maxBytesRead: limits.maxBytesRead,
              },
            },
            call,
          ),
        // Se dejó de esperar y el conector entregó su comprobante tarde: nadie lo guardó, y
        // nadie más lo va a detener. Se detiene aquí, con una sesión nueva (la de esta consulta
        // ya se cerró).
        (lateTicket) => {
          void stopSourceJob(
            deps,
            { workspaceId: job.workspaceId, connectionId: job.connectionId, ticket: lateTicket },
            stopGraceMs,
          );
        },
      );
      const saved = await deps.db
        .update(queryJob)
        .set({ ticket })
        .where(and(eq(queryJob.id, job.id), eq(queryJob.status, "running")))
        .returning({ id: queryJob.id });
      // Otra llamada la cerró mientras se lanzaba: el trabajo recién lanzado no es de nadie.
      if (saved.length === 0) {
        await stopSource(ticket);
        throw cancelledError();
      }
    }

    for (;;) {
      if (signal.aborted || job.cancelRequested) {
        await stopSource(ticket);
        throw cancelledError();
      }
      if (left() <= 0) {
        await stopSource(ticket);
        throw limitError("timeout", "time", time.totalMs);
      }
      let state: Awaited<ReturnType<typeof check>>;
      try {
        state = await within((call) => check.call(session, ticket, call));
      } catch (error) {
        // Cancelaron o se cumplió el plazo mientras se preguntaba: se detiene el trabajo de la
        // fuente. Cualquier otro error es de la fuente y sigue su camino.
        if (signal.aborted) {
          await stopSource(ticket);
          throw cancelledError();
        }
        if (isTimeLimit(error)) await stopSource(ticket);
        throw error;
      }
      if (state === "done") break;
      if (!deps.resident) throw new QuerySuspended();
      await pause(Math.min(deps.checkPollMs ?? CHECK_POLL_MS, left()), signal);
    }

    // El motor lee de aquí con `executeQuery`, con la decisión de acceso de quien pidió.
    const current = ticket;
    const collected: ConnectorSession = {
      close: () => session.close(),
      execute: (request, callOptions) =>
        collect.call(session, current, { limits: request.limits }, callOptions),
    };
    return {
      session: collected,
      // Ya se estimó al lanzar: al recoger no se vuelve a estimar.
      capabilities: [],
      limits: { ...limits, timeoutMs: Math.max(1, Math.ceil(left())) },
    };
  };
}
