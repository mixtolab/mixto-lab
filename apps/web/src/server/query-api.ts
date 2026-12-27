/**
 * Lo que comparten las rutas de ejecutar una consulta (`queries/run`) y de pedirla larga
 * (`queries/jobs`): la forma del pedido y la del resultado.
 */
import {
  DATASET_COLUMN_TYPES,
  DATASET_MAX_PARAMETERS,
  DATASET_QUERY_MAX_LENGTH,
  queryParameterSchema,
} from "@mixto/core";
import { z } from "zod";
import type { QueryRunTarget } from "./query-run";

const limit = z.number().int().min(1).optional();

/** Lo que quien pide quiere bajar de los límites. Lo que pida de más queda en el techo. */
const limitsSchema = z
  .strictObject({
    maxRows: limit,
    timeoutMs: limit,
    maxResultBytes: limit,
    maxBytesRead: limit,
  })
  .optional();

/** Los valores van tal cual: el motor los revisa contra lo declarado. */
const common = { params: z.unknown().optional(), limits: limitsSchema };

/**
 * Lo que quien pide aceptó leer, en una conexión con umbral de aviso (ADR 0090): los bytes que
 * le mostró el rechazo `read_confirmation_required`, o `null` si aceptó sin número (la fuente no
 * los informó, o no se le entregan). Cubre hasta ese número: si la estimación creció, el motor
 * vuelve a pedir la confirmación.
 */
const confirmRead = z.strictObject({ bytesRead: z.number().min(0).nullable() }).optional();

const adHocFields = {
  connectionId: z.string(),
  text: z.string().max(DATASET_QUERY_MAX_LENGTH),
  parameters: z.array(queryParameterSchema).max(DATASET_MAX_PARAMETERS).default([]),
  ...common,
};

const datasetFields = {
  datasetId: z.string(),
  source: z.enum(["draft", "published"]),
  ...common,
};

/** Dos cuerpos: un dataset (su borrador o su versión publicada) o una consulta suelta. */
export const runBodySchema = z.union([
  z.strictObject({ ...datasetFields, confirmRead }),
  z.strictObject({ ...adHocFields, confirmRead }),
]);
export type RunBody = z.output<typeof runBodySchema>;

/** Lo mismo, para estimar: una estimación no ejecuta nada, así que no hay nada que confirmar. */
export const estimateBodySchema = z.union([
  z.strictObject(datasetFields),
  z.strictObject(adHocFields),
]);
export type EstimateBody = z.output<typeof estimateBodySchema>;

/** Qué se ejecuta, según el cuerpo. */
export function targetOf(
  body: RunBody | EstimateBody,
): Exclude<QueryRunTarget, { kind: "stored" }> {
  return "datasetId" in body
    ? { kind: "dataset", datasetId: body.datasetId, source: body.source }
    : {
        kind: "ad_hoc",
        connectionId: body.connectionId,
        text: body.text,
        parameters: body.parameters,
      };
}

/**
 * Lo que sale: las filas por posición, cada valor ya en su forma común, y de dónde vinieron.
 * Nada más (ni el texto armado ni los valores de los parámetros). Una columna sensible que llega
 * vacía a quien pide lo dice con `masked` (ADR 0032).
 */
export const runResultSchema = z.strictObject({
  runId: z.string(),
  columns: z.array(
    z.strictObject({
      name: z.string(),
      type: z.enum(DATASET_COLUMN_TYPES),
      masked: z.literal(true).optional(),
    }),
  ),
  rows: z.array(z.array(z.unknown()).readonly()).readonly(),
  truncated: z.boolean(),
  truncatedBy: z.enum(["rows", "result_size"]).nullable(),
  origin: z.enum(["source", "cache"]),
  ageSeconds: z.number().nullable(),
  /** Hasta cuándo vale lo guardado; vacío si salió de la fuente o la política no vence. */
  expiresAt: z
    .date()
    .nullable()
    .transform((date) => (date === null ? null : date.toISOString())),
  durationMs: z.number(),
  /** Lo guardado había vencido y se entregó igual porque el dataset lo pidió (ADR 0111). */
  stale: z.boolean(),
  /** Qué pasó con su refresco; vacío si no se entregó vencido. */
  refresh: z.enum(["started", "pending", "unavailable"]).nullable(),
  /** Los datos son de la copia guardada del dataset (ADR 0269); vacío si se consultó en vivo. */
  saved: z
    .strictObject({
      readAt: z.date().transform((date) => date.toISOString()),
      expectedSeconds: z.number().nullable(),
      late: z.boolean(),
    })
    .nullable(),
});

/** El estado de una consulta larga, con su resultado si terminó bien. */
export const jobViewSchema = z.strictObject({
  jobId: z.string(),
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
  cancelRequested: z.boolean(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  error: z
    .strictObject({
      code: z.string(),
      message: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
    })
    .nullable(),
  result: runResultSchema.nullable(),
});
