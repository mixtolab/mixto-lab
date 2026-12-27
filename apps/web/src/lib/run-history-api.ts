/**
 * La forma de lo que entra y sale de las dos rutas de la tarea 30: el historial de ejecuciones
 * (`GET queries/runs`) y la estimación (`POST queries/estimate`). Las usan el servidor (para
 * validar la entrada y la salida), el editor y, más adelante, el agente: no importa nada del
 * servidor. Los instantes viajan como texto ISO.
 *
 * Lo que sale es una lista cerrada de campos, no lo que haya guardado la base: ninguna fila
 * deja pasar un campo que este esquema no nombre (ADR 0090).
 */
import { z } from "zod";

/** Cuántas ejecuciones trae una página si no se pide otra cantidad. */
export const RUN_HISTORY_DEFAULT_PAGE = 25;
/** Lo más que trae una página. */
export const RUN_HISTORY_MAX_PAGE = 100;

export const RUN_HISTORY_ORIGINS = ["editor", "page", "agent", "prewarm", "refresh"] as const;
export const RUN_HISTORY_STATUSES = ["succeeded", "failed", "cancelled"] as const;

const uuid = z.uuid();
/** Un instante con su zona (`Z` o un desfase): sin zona no se sabe qué instante es. */
const instant = z.iso.datetime({ offset: true });

/**
 * Lo que se puede pedir al historial. Un nombre que no está aquí es un error (`strictObject`):
 * un filtro mal escrito no se ignora en silencio, porque devolvería más de lo que se pidió.
 */
export const runHistoryQuery = z
  .strictObject({
    datasetId: uuid.optional(),
    connectionId: uuid.optional(),
    /** Quién ejecutó. Quien no ve las de las demás personas solo puede pedir la suya. */
    userId: uuid.optional(),
    status: z.enum(RUN_HISTORY_STATUSES).optional(),
    origin: z.enum(RUN_HISTORY_ORIGINS).optional(),
    /** Desde este instante, incluido. */
    from: instant.optional(),
    /** Hasta este instante, excluido. */
    to: instant.optional(),
    limit: z.coerce.number().int().min(1).max(RUN_HISTORY_MAX_PAGE).optional(),
    /** Dónde sigue la lista: el `next` de la página anterior. */
    after: z.string().min(1).max(200).optional(),
  })
  .refine(
    (q) => q.from === undefined || q.to === undefined || Date.parse(q.from) < Date.parse(q.to),
    {
      message: "from_after_to",
      path: ["from"],
    },
  );
export type RunHistoryQuery = z.output<typeof runHistoryQuery>;

/**
 * El error de una ejecución, como lo ve quien lista. Siempre trae el código y, si la fuente lo
 * dijo, su clase y el motivo; el `message` es el mensaje fijo del conector, que no lleva nombres
 * ni valores. El mensaje original de la fuente (`sourceMessage`) llega solo a quien corrió esa
 * ejecución y hoy ve toda su conexión: puede repetir un valor (ADR 0031 y 0090). Va recortado.
 */
export const runErrorDto = z.strictObject({
  code: z.string(),
  errorClass: z.string().nullable(),
  reason: z.string().nullable(),
  limit: z.string().nullable(),
  message: z.string().nullable(),
  sourceMessage: z.string().nullable(),
  /** El mensaje de la fuente era más largo y se recortó. */
  sourceMessageTruncated: z.boolean(),
});
export type RunErrorDto = z.output<typeof runErrorDto>;

export const runHistoryItemDto = z.strictObject({
  id: z.string(),
  at: z.string(),
  /** Quién ejecutó. `name` va solo para quien ve las ejecuciones de todas las personas. */
  user: z.strictObject({ id: z.string(), name: z.string().nullable() }).nullable(),
  origin: z.enum(RUN_HISTORY_ORIGINS),
  status: z.enum(RUN_HISTORY_STATUSES),
  fromCache: z.boolean(),
  /** Vacíos si la conexión o el dataset se borraron después: la ejecución se conserva. */
  connectionId: z.string().nullable(),
  datasetId: z.string().nullable(),
  /** La versión que corrió; vacía si corrió un borrador o una consulta suelta. */
  datasetVersion: z.number().int().nullable(),
  durationMs: z.number().int(),
  rowCount: z.number().int().nullable(),
  truncatedBy: z.enum(["rows", "result_size"]).nullable(),
  resultBytes: z.number().int().nullable(),
  bytesRead: z.number().nullable(),
  /**
   * Quien lista no recibe hoy todas las filas del dataset de esta ejecución, así que no se le
   * entregan las cifras que cuentan lo que no ve: `bytesRead` siempre y, si la ejecución es de
   * otra persona, también `rowCount`, `resultBytes` y `truncatedBy`. Van vacías: no son un cero.
   */
  sizesWithheld: z.boolean(),
  /**
   * Corrió sobre el umbral de aviso de su conexión sin que nadie la confirmara, porque no había
   * quién: la pidió el precalentado (ADR 0090).
   */
  readUnconfirmed: z.boolean(),
  error: runErrorDto.nullable(),
});
export type RunHistoryItemDto = z.output<typeof runHistoryItemDto>;

export const runHistoryDto = z.strictObject({
  runs: z.array(runHistoryItemDto),
  /** El `after` de la página siguiente, o nada si no hay más. */
  next: z.string().nullable(),
  /** `all`: las de todas las personas del espacio. `own`: solo las de quien pide. */
  scope: z.enum(["all", "own"]),
});
export type RunHistoryDto = z.output<typeof runHistoryDto>;

/**
 * Lo que la fuente dice que costaría una consulta, sin ejecutarla. No hay precio ni moneda: la
 * fuente informa bytes y filas, y el producto no sabe cuánto cobra (ADR 0090).
 *
 * - `unsupported`: la fuente no sabe estimar.
 * - `unknown`: sabe, pero esta vez no informó nada.
 * - `estimated`: lo que informó; lo que no informó va vacío. `overLimit` dice que los bytes
 *   pasan el tope de lectura que valdría al ejecutar (y entonces no se ejecutaría).
 */
export const estimateDto = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("unsupported") }),
  z.strictObject({
    kind: z.literal("unknown"),
    maxBytesRead: z.number(),
    confirmReadBytes: z.number().nullable(),
  }),
  z.strictObject({
    kind: z.literal("estimated"),
    bytesRead: z.number().nullable(),
    rows: z.number().nullable(),
    maxBytesRead: z.number(),
    overLimit: z.boolean(),
    /** El umbral de la conexión, en bytes: desde ahí el motor pide confirmar al ejecutar. */
    confirmReadBytes: z.number().nullable(),
    overConfirm: z.boolean(),
    /**
     * La fuente informó, pero el número no se entrega: quien pide tiene un filtro de filas y la
     * estimación es de antes de ese filtro. `bytesRead` y `rows` van vacíos.
     */
    withheld: z.boolean(),
  }),
]);
export type EstimateDto = z.output<typeof estimateDto>;
