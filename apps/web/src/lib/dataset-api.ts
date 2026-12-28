/**
 * La forma de lo que entran y devuelven las rutas de datasets. Lo usan el servidor (para validar
 * entrada y salida) y el editor (para saber qué recibe), así que no importa nada del servidor.
 * Las fechas viajan como texto ISO.
 */
import {
  DATASET_COLUMN_TYPES,
  type DatasetColumn,
  datasetColumnSchema,
  datasetDefinitionSchema,
  datasetSchemaChangeSchema,
  mergeMeasuredColumns,
  normalizeResultColumns,
} from "@mixto/core";
import { z } from "zod";

const uuid = z.string().min(1).max(64);
const isoDate = z.string().min(1).max(40);

// ── Entrada ────────────────────────────────────────────────────────────────────────────

/** El cuerpo de una petición no pasa de esto, para que nadie mande megas por una ruta de texto. */
export const MAX_BODY_BYTES = 1_000_000;

export const newDatasetInput = z.strictObject({
  /** `null`: lee de otros datasets guardados, no de una conexión. */
  connectionId: uuid.nullable(),
  name: z.string().max(500),
  description: z.string().max(5000).nullable().optional(),
  folder: z.string().max(1000).nullable().optional(),
});

export const datasetChangeInput = z.strictObject({
  name: z.string().max(500).optional(),
  description: z.string().max(5000).nullable().optional(),
  folder: z.string().max(1000).nullable().optional(),
  connectionId: uuid.optional(),
});

export const draftInput = z.strictObject({
  query: z.string().max(200_000),
  definition: datasetDefinitionSchema,
  expectedRevision: z.number().int().min(1),
});

export const saveVersionInput = z.strictObject({
  note: z.string().max(5000).nullable().optional(),
  publish: z.boolean().optional(),
  expectedRevision: z.number().int().min(1).optional(),
});

export const restoreInput = z.strictObject({ force: z.boolean().optional() });

export const deleteInput = z.strictObject({ confirm: z.boolean().optional() });

/** Una punta de la comparación, como va en la dirección: `published`, `draft` o `v:<id>`. */
export const compareRefText = z.string().min(1).max(80);

export const listQuery = z.strictObject({
  search: z.string().max(200).optional(),
  folder: z.string().max(1000).optional(),
});

// ── Salida ─────────────────────────────────────────────────────────────────────────────

export const datasetSummaryDto = z.strictObject({
  id: uuid,
  name: z.string(),
  description: z.string().nullable(),
  folder: z.string().nullable(),
  /** `null` los tres: lee de otros datasets guardados (ADR 0275). */
  connectionId: uuid.nullable(),
  connectionName: z.string().nullable(),
  connectorId: z.string().nullable(),
  published: z.strictObject({ id: uuid, number: z.number().int(), at: isoDate }).nullable(),
  latestNumber: z.number().int().nullable(),
  hasDraft: z.boolean(),
  /** Nombra cada columna que cambió en la fuente respecto de la versión publicada. */
  schemaChange: z
    .strictObject({
      versionNumber: z.number().int(),
      detectedAt: isoDate,
      changes: z.array(datasetSchemaChangeSchema),
    })
    .nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type DatasetSummaryDto = z.output<typeof datasetSummaryDto>;

export const draftDto = z.strictObject({
  query: z.string(),
  definition: datasetDefinitionSchema,
  revision: z.number().int(),
  baseVersion: z.strictObject({ id: uuid, number: z.number().int() }).nullable(),
  dirty: z.boolean(),
  publishedChanged: z.boolean(),
  updatedAt: isoDate,
});
export type DraftDto = z.output<typeof draftDto>;

export const versionSummaryDto = z.strictObject({
  id: uuid,
  number: z.number().int(),
  note: z.string().nullable(),
  author: z.strictObject({ id: uuid, name: z.string() }).nullable(),
  createdAt: isoDate,
  published: z.boolean(),
  connectorId: z.string().nullable(),
  connectorVersion: z.string().nullable(),
});
export type VersionSummaryDto = z.output<typeof versionSummaryDto>;

export const versionDetailDto = versionSummaryDto.extend({
  query: z.string(),
  definition: datasetDefinitionSchema,
});
export type VersionDetailDto = z.output<typeof versionDetailDto>;

export const saveVersionDto = z.strictObject({
  version: versionSummaryDto,
  created: z.boolean(),
  published: z.boolean(),
});
export type SaveVersionDto = z.output<typeof saveVersionDto>;

const lineChange = z.strictObject({
  kind: z.enum(["same", "added", "removed"]),
  text: z.string(),
});

export const comparisonDto = z.strictObject({
  identical: z.boolean(),
  query: z.strictObject({ changed: z.boolean(), lines: z.array(lineChange).nullable() }),
  parameters: z.strictObject({
    added: z.array(z.string()),
    removed: z.array(z.string()),
    changed: z.array(z.strictObject({ name: z.string(), fields: z.array(z.string()) })),
    reordered: z.boolean(),
  }),
  columns: z.strictObject({
    added: z.array(datasetColumnSchema),
    removed: z.array(datasetColumnSchema),
    changed: z.array(
      z.strictObject({
        name: z.string(),
        from: datasetColumnSchema.shape.type,
        to: datasetColumnSchema.shape.type,
      }),
    ),
    /** Columnas con otra etiqueta, formato, decimales o rol. */
    adjusted: z.array(z.strictObject({ name: z.string(), fields: z.array(z.string()) })),
    /** Las mismas columnas en otro orden. Importa: las filas van por posición. */
    reordered: z.boolean(),
  }),
});
export type ComparisonDto = z.output<typeof comparisonDto>;

export const usageDto = z.strictObject({ kind: z.string(), id: z.string(), name: z.string() });

export const connectionChoiceDto = z.strictObject({
  id: uuid,
  name: z.string(),
  connectorId: z.string(),
  installed: z.boolean(),
});
export type ConnectionChoiceDto = z.output<typeof connectionChoiceDto>;

/** Lo que carga el editor de una vez: la ficha, el borrador, las versiones y las conexiones. */
export const editorDto = z.strictObject({
  dataset: datasetSummaryDto,
  draft: draftDto,
  versions: z.array(versionSummaryDto),
  connections: z.array(connectionChoiceDto),
});
export type EditorDto = z.output<typeof editorDto>;

/** Un dataset del espacio, visto desde la pantalla de otro que puede leer de él. */
export const chainDatasetDto = z.strictObject({
  datasetId: uuid,
  /** `null`: quien pide no lo ve entero. */
  name: z.string().nullable(),
  published: z.boolean(),
  saved: z.boolean(),
  reads: z.array(uuid),
  columns: z.array(z.strictObject({ name: z.string(), type: datasetColumnSchema.shape.type })),
});
export type ChainDatasetDto = z.output<typeof chainDatasetDto>;
export const chainDto = z.array(chainDatasetDto);

// ── Ejecución ──────────────────────────────────────────────────────────────────────────

/**
 * Una columna de un resultado, como la entrega la fuente (ADR 0022): el nombre puede venir
 * vacío o repetirse, porque las filas van por posición. Lo que el motor mande de más (el tipo
 * en la fuente, si admite nulos) se deja pasar sin leerlo. `masked` viene solo en una columna
 * sensible que llega vacía a quien no tiene permiso de verla (ADR 0032): sus nulos no son datos.
 */
const runColumnDto = z.object({
  name: z.string(),
  type: z.enum(DATASET_COLUMN_TYPES),
  masked: z.literal(true).optional(),
});
export type RunColumnDto = z.output<typeof runColumnDto>;

/**
 * Lo que responde el motor de consultas a `POST /api/w/[slug]/queries/run` (tarea 9). El editor
 * solo lo lee: los valores ya vienen en la forma común de cada tipo.
 */
export const runResponseDto = z.object({
  runId: z.string().optional(),
  columns: z.array(runColumnDto),
  rows: z.array(z.array(z.unknown())),
  truncated: z.boolean(),
  origin: z.enum(["source", "cache"]),
  ageSeconds: z.number().nullable(),
  expiresAt: z.string().nullable().optional(),
  durationMs: z.number(),
  /** Lo guardado venció y se entregó igual porque el dataset lo pidió (ADR 0111). */
  stale: z.boolean().optional(),
  /** Qué pasó con su refresco: lo lanzó esta ejecución, ya había uno, o no se pudo. */
  refresh: z.enum(["started", "pending", "unavailable"]).nullable().optional(),
  /** Los datos son de la copia guardada del dataset (ADR 0269), y de cuándo; vacío en vivo. */
  saved: z
    .object({
      readAt: z.string(),
      expectedSeconds: z.number().nullable(),
      late: z.boolean(),
    })
    .nullable()
    .optional(),
});
export type RunResponseDto = z.output<typeof runResponseDto>;

/**
 * El estado de una consulta larga que corre por la cola (tarea 11 de F1). Solo lo que la pantalla
 * necesita: el resto de lo que mande la ruta se deja de lado.
 */
export const jobDto = z.object({
  jobId: z.string(),
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
  cancelRequested: z.boolean().optional(),
  result: runResponseDto.nullable().optional(),
  error: z
    .object({
      code: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
    })
    .nullable()
    .optional(),
});
export type JobDto = z.output<typeof jobDto>;

export interface RunRequest {
  datasetId: string;
  source: "draft" | "published";
  params: Record<string, unknown>;
  /**
   * Lo que quien pide aceptó leer, después de que el motor pidió confirmar (ADR 0090): los bytes
   * que mostró el rechazo, o `null` si aceptó sin número.
   */
  confirmRead?: { bytesRead: number | null };
}

/**
 * Las columnas de un resultado como quedan en la definición del dataset (ADR 0038): un nombre
 * vacío o demasiado largo se corrige, y las columnas que ya estaban conservan sus ajustes
 * (`previous`). Devuelve `null` solo si hay más columnas que el tope; entonces la definición
 * conserva las que tenía, para que un resultado raro no deje un borrador que no se pueda guardar.
 */
export function measuredColumns(
  columns: readonly RunColumnDto[],
  previous: readonly DatasetColumn[],
): { columns: DatasetColumn[]; adjusted: number } | null {
  const normalized = normalizeResultColumns(columns);
  if (normalized === null) return null;
  return {
    columns: mergeMeasuredColumns(previous, normalized.columns),
    adjusted: normalized.adjusted.length,
  };
}
