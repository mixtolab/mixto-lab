/**
 * The shape of what goes into and comes out of the data model routes. The server uses it (to
 * validate input and output) and the screens, so it imports nothing from the server. Dates travel
 * as ISO text.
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

// ── Input ────────────────────────────────────────────────────────────────────────────

/** The whole document plus what wraps it. */
export const DATA_MODEL_MAX_BODY_BYTES = DATA_MODEL_MAX_BYTES + 4096;

export const newDataModelInput = z.strictObject({
  name: z.string().max(500),
  description: z.string().max(5000).nullable().optional(),
});

export const dataModelChangeInput = z.strictObject({
  name: z.string().max(500).optional(),
  description: z.string().max(5000).nullable().optional(),
});

/**
 * The question to what is published of a model: that of the contract, without the model, which goes
 * in the path.
 */
export const dataModelQueryInput = dataModelQuestionSchema.omit({ model: true }).extend({
  /** The bytes the person accepted to read, after the engine asked to confirm (ADR 0090). */
  confirmRead: z.strictObject({ bytesRead: z.number().nullable() }).optional(),
});

/** The document is checked in the service, which answers with each problem and its path. */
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
  /** Only this measure; without it, the whole version. */
  measure: z.string().max(200).optional(),
  force: z.boolean().optional(),
});

const datasetVersions = z.record(uuid, uuid.nullable());

/** The workspace settings that can change the figure (`dataModelMeasureSettings`). */
const workspaceSettings = z.strictObject({
  timezone: z.string().max(100),
  weekStart: z.number().int().min(1).max(7),
  currency: z.string().length(3).optional(),
});

/**
 * What whoever verifies has in view: the model version, that of each dataset and the workspace
 * settings.
 */
export const measureVerificationInput = z.strictObject({
  versionId: uuid,
  datasetVersions,
  workspaceSettings,
});

// ── Output ─────────────────────────────────────────────────────────────────────────────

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

/** The engine's answer, by position (ADR 0225, point 12). */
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
  /** Which row is that of the rest, or `null`. */
  restRow: z.number().int().nullable(),
  /** What the figure has that is particular: each notice carries its code and its data. */
  notices: z.array(z.looseObject({ code: z.string() })),
  /**
   * The figures come from saved copies (ADR 0272): from when the oldest that was read is, and
   * whether any went past its term. Empty if queried live.
   */
  saved: z.object({ readAt: isoDate, late: z.boolean() }).nullable(),
  /**
   * The summaries that answered instead of their detail (ADR 0289), and for which tables of the
   * model. Without number or name if whoever asks cannot see the summary.
   */
  summaries: z.array(z.object({ id: z.string(), name: z.string(), tables: z.array(z.string()) })),
});
export type DataModelAnswerDto = z.output<typeof dataModelAnswerDto>;
