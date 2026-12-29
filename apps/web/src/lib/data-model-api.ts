/**
 * La forma de lo que entran y devuelven las rutas de modelos de datos. Lo usan el servidor (para
 * validar entrada y salida) y las pantallas, así que no importa nada del servidor. Las fechas
 * viajan como texto ISO.
 */
import { DATASET_COLUMN_TYPES } from "@mixto/core";
import {
  DATA_MODEL_MAX_BYTES,
  dataModelQuestionSchema,
  dataModelSchema,
} from "@mixto/core/data-model";
import { z } from "zod";

const uuid = z.string().min(1).max(64);
const isoDate = z.string().min(1).max(40);

// ── Entrada ────────────────────────────────────────────────────────────────────────────

/** El documento entero más lo que lo envuelve. */
export const DATA_MODEL_MAX_BODY_BYTES = DATA_MODEL_MAX_BYTES + 4096;

export const newDataModelInput = z.strictObject({
  name: z.string().max(500),
  description: z.string().max(5000).nullable().optional(),
});

export const dataModelChangeInput = z.strictObject({
  name: z.string().max(500).optional(),
  description: z.string().max(5000).nullable().optional(),
});

/** La pregunta a lo publicado de un modelo: la del contrato, sin el modelo, que va en la ruta. */
export const dataModelQueryInput = dataModelQuestionSchema.omit({ model: true }).extend({
  /** Los bytes que la persona aceptó leer, después de que el motor pidió confirmar (ADR 0090). */
  confirmRead: z.strictObject({ bytesRead: z.number().nullable() }).optional(),
});

/** El documento se revisa en el servicio, que responde con cada problema y su ruta. */
export const dataModelDraftInput = z.strictObject({
  document: z.unknown(),
  expectedRevision: z.number().int().min(1),
});

export const dataModelVersionInput = z.strictObject({
  expectedRevision: z.number().int().min(1).optional(),
  note: z.string().max(5000).nullable().optional(),
  publish: z.boolean().optional(),
});

export const dataModelRestoreInput = z.strictObject({
  /** Solo esta medida; sin ella, la versión entera. */
  measure: z.string().max(200).optional(),
  force: z.boolean().optional(),
});

const datasetVersions = z.record(uuid, uuid.nullable());

/** Los ajustes del espacio que pueden cambiar la cifra (`dataModelMeasureSettings`). */
const workspaceSettings = z.strictObject({
  timezone: z.string().max(100),
  weekStart: z.number().int().min(1).max(7),
  currency: z.string().length(3).optional(),
});

/**
 * Lo que quien verifica tiene a la vista: la versión del modelo, la de cada dataset y los ajustes
 * del espacio.
 */
export const measureVerificationInput = z.strictObject({
  versionId: uuid,
  datasetVersions,
  workspaceSettings,
});

// ── Salida ─────────────────────────────────────────────────────────────────────────────

export const dataModelDto = z.strictObject({
  id: uuid,
  name: z.string(),
  description: z.string().nullable(),
  published: z.strictObject({ versionId: uuid, number: z.number().int(), at: isoDate }).nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});

export const dataModelProblemDto = z.strictObject({
  path: z.string(),
  reason: z.string(),
  params: z.record(z.string(), z.unknown()),
});

export const dataModelDraftDto = z.strictObject({
  modelId: uuid,
  document: dataModelSchema,
  baseVersionId: uuid.nullable(),
  revision: z.number().int(),
  dirty: z.boolean(),
  problems: z.array(dataModelProblemDto),
  updatedAt: isoDate,
});

export const dataModelVersionDto = z.strictObject({
  id: uuid,
  number: z.number().int(),
  authorName: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: isoDate,
  published: z.boolean(),
});

export const dataModelVersionDetailDto = dataModelVersionDto.extend({
  document: dataModelSchema,
});

export const dataModelVersionResultDto = z.strictObject({
  version: dataModelVersionDto,
  created: z.boolean(),
  published: z.boolean(),
});

const measureDefinition = dataModelSchema.shape.measures.valueType;

export const dataModelMeasuresDto = z.strictObject({
  versionId: uuid.nullable(),
  measures: z.array(
    z.strictObject({
      name: z.string(),
      measure: measureDefinition,
      datasetVersions,
      workspaceSettings,
      verification: z
        .strictObject({
          status: z.enum(["verified", "needs_review"]),
          verifiedByName: z.string().nullable(),
          verifiedAt: isoDate,
          versionNumber: z.number().int(),
        })
        .nullable(),
    }),
  ),
});

export const measureHistoryDto = z.array(
  z.strictObject({
    versionId: uuid,
    number: z.number().int(),
    authorName: z.string().nullable(),
    note: z.string().nullable(),
    createdAt: isoDate,
    measure: measureDefinition.nullable(),
  }),
);

/** La respuesta del motor, por posición (ADR 0225, punto 12). */
export const dataModelAnswerDto = z.object({
  columns: z.array(
    z.object({
      name: z.string(),
      role: z.enum(["dimension", "measure"]),
      type: z.enum(DATASET_COLUMN_TYPES),
      level: z.string().optional(),
      currency: z.string().optional(),
      unit: z.string().optional(),
      masked: z.literal(true).optional(),
    }),
  ),
  rows: z.array(z.array(z.unknown())),
  /** Qué fila es la del resto, o `null`. */
  restRow: z.number().int().nullable(),
  /** Lo que la cifra tiene de particular: cada aviso lleva su código y sus datos. */
  notices: z.array(z.looseObject({ code: z.string() })),
  /**
   * Las cifras salen de copias guardadas (ADR 0272): de cuándo es la más vieja que se leyó, y si
   * alguna pasó de su plazo. Vacío si se consultó en vivo.
   */
  saved: z.object({ readAt: isoDate, late: z.boolean() }).nullable(),
  /**
   * Los resúmenes que respondieron en lugar de su detalle (ADR 0286), y por qué tablas del modelo.
   * Sin número ni nombre si quien pregunta no puede ver el resumen.
   */
  summaries: z.array(z.object({ id: z.string(), name: z.string(), tables: z.array(z.string()) })),
});
export type DataModelAnswerDto = z.output<typeof dataModelAnswerDto>;
