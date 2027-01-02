/**
 * The shape of what goes into and comes out of the dataset routes. The server uses it (to validate
 * input and output) and the editor (to know what it receives), so it imports nothing from the
 * server. Dates travel as ISO text.
 */
import {
  DATASET_COLUMN_TYPES,
  type DatasetColumn,
  datasetColumnSchema,
  datasetDefinitionSchema,
  datasetSchemaChangeSchema,
  normalizeResultColumns,
} from "@mixto/core";
import { measuredWithCalculated } from "@mixto/core/formula";
import { z } from "zod";
import type { RowLookDto } from "./dataset-table/looks-api";

const uuid = z.string().min(1).max(64);
const isoDate = z.string().min(1).max(40);

// ── Input ────────────────────────────────────────────────────────────────────────────

/**
 * The body of a request does not go past this, so that nobody sends megabytes through a text route.
 */
export const MAX_BODY_BYTES = 1_000_000;

export const newDatasetInput = z.strictObject({
  /** `null`: it reads from other saved datasets, not from a connection. */
  connectionId: uuid.nullable(),
  name: z.string().max(500),
  description: z.string().max(5000).nullable().optional(),
  folder: z.string().max(1000).nullable().optional(),
  /** What its draft starts with. */
  query: z.string().max(200_000).optional(),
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

/** An end of the comparison, as it goes in the address: `published`, `draft` or `v:<id>`. */
export const compareRefText = z.string().min(1).max(80);

export const listQuery = z.strictObject({
  search: z.string().max(200).optional(),
  folder: z.string().max(1000).optional(),
});

// ── Output ─────────────────────────────────────────────────────────────────────────────

export const datasetSummaryDto = z.strictObject({
  id: uuid,
  name: z.string(),
  description: z.string().nullable(),
  folder: z.string().nullable(),
  /** `null` all three: it reads from other saved datasets (ADR 0275). */
  connectionId: uuid.nullable(),
  connectionName: z.string().nullable(),
  connectorId: z.string().nullable(),
  published: z.strictObject({ id: uuid, number: z.number().int(), at: isoDate }).nullable(),
  latestNumber: z.number().int().nullable(),
  hasDraft: z.boolean(),
  /** Names each column that changed in the source with respect to the published version. */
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
    /** Columns with another label, format, decimals or role. */
    adjusted: z.array(z.strictObject({ name: z.string(), fields: z.array(z.string()) })),
    /** The same columns in another order. It matters: rows go by position. */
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

/** What the editor loads at once: the sheet, the draft, the versions and the connections. */
export const editorDto = z.strictObject({
  dataset: datasetSummaryDto,
  draft: draftDto,
  versions: z.array(versionSummaryDto),
  connections: z.array(connectionChoiceDto),
});
export type EditorDto = z.output<typeof editorDto>;

/** A dataset of the workspace, seen from the screen of another that can read from it. */
export const chainDatasetDto = z.strictObject({
  datasetId: uuid,
  /** `null`: whoever asks does not see it whole. */
  name: z.string().nullable(),
  published: z.boolean(),
  saved: z.boolean(),
  reads: z.array(uuid),
  columns: z.array(z.strictObject({ name: z.string(), type: datasetColumnSchema.shape.type })),
});
export type ChainDatasetDto = z.output<typeof chainDatasetDto>;
export const chainDto = z.array(chainDatasetDto);

// ── Execution ──────────────────────────────────────────────────────────────────────────

export const dateSuggestionDto = z.strictObject({
  column: z.string(),
  result: z.enum([
    "day",
    "week",
    "tooFew",
    "irregular",
    "missing",
    "time",
    "ambiguous",
    "unavailable",
  ]),
});
export type DateSuggestion = z.output<typeof dateSuggestionDto>;

/**
 * A column of a result, as the source delivers it (ADR 0022): the name can come empty or repeat,
 * because rows go by position. Whatever extra the engine sends (the type in the source, whether it
 * admits nulls) is let through without reading it. `masked` comes only in a sensitive column that
 * arrives empty to whoever does not have permission to see it (ADR 0032): its nulls are not data.
 * `calculated`, in one that the table calculates with a formula (ADR 0520).
 */
const runColumnDto = z.object({
  name: z.string(),
  type: z.enum(DATASET_COLUMN_TYPES),
  masked: z.literal(true).optional(),
  calculated: z.literal(true).optional(),
});
export type RunColumnDto = z.output<typeof runColumnDto>;

/**
 * What the query engine answers to `POST /api/w/[slug]/queries/run` (task 9). The editor only reads
 * it: values already come in the common form of each type.
 */
export const runResponseDto = z.object({
  dateSuggestions: z.array(dateSuggestionDto).optional(),
  runId: z.string().optional(),
  columns: z.array(runColumnDto),
  rows: z.array(z.array(z.unknown())),
  truncated: z.boolean(),
  /** Some of its rows can be looked for in all of them (ADR 0392). */
  findable: z.boolean().optional(),
  /** How many of them there are, if some were looked for. `null`: they could not be counted. */
  matching: z.number().nullable().optional(),
  origin: z.enum(["source", "cache"]),
  ageSeconds: z.number().nullable(),
  expiresAt: z.string().nullable().optional(),
  durationMs: z.number(),
  /**
   * What was saved expired and was delivered all the same because the dataset asked for it (ADR
   * 0111).
   */
  stale: z.boolean().optional(),
  /**
   * What happened with its refresh: this run launched it, there already was one, or it could not.
   */
  refresh: z.enum(["started", "pending", "unavailable"]).nullable().optional(),
  /** The data is from the saved copy of the dataset (ADR 0269), and from when; empty when live. */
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
 * The state of a long query running through the queue (F1 task 11). Only what the screen needs: the
 * rest of what the route sends is left aside.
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
  skipDateReview?: boolean;
  /** The screen opens with it: what is kept or, where looking does not cost, what the source has. */
  unasked?: boolean;
  datasetId: string;
  source: "draft" | "published";
  params: Record<string, unknown>;
  /** Only the rows that say this, looked for in all of them (ADR 0392). */
  looks?: readonly RowLookDto[];
  /** What the date and time columns of the rows that are seen bring, with `looks` (ADR 0520). */
  datetimes?: Readonly<Record<string, "instant" | "wall">>;
  /**
   * What whoever asks accepted to read, after the engine asked to confirm (ADR 0090): the bytes the
   * rejection showed, or `null` if they accepted without a number.
   */
  confirmRead?: { bytesRead: number | null };
}

/**
 * The columns of a result as they are left in the dataset definition (ADR 0038): an empty or too
 * long name is corrected, and the columns that were already there keep their adjustments
 * (`previous`). It returns `null` only if there are more columns than the cap; then the definition
 * keeps those it had, so that a strange result does not leave a draft that cannot be saved.
 */
export function measuredColumns(
  columns: readonly RunColumnDto[],
  previous: readonly DatasetColumn[],
): { columns: DatasetColumn[]; adjusted: number } | null {
  const normalized = normalizeResultColumns(columns);
  if (normalized === null) return null;
  return {
    columns: measuredWithCalculated(previous, normalized.columns),
    adjusted: normalized.adjusted.length,
  };
}
