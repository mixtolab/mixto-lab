/**
 * What the routes of running a query (`queries/run`) and asking for a long one (`queries/jobs`)
 * share: the shape of the request and that of the result.
 */
import {
  DATASET_COLUMN_TYPES,
  DATASET_MAX_PARAMETERS,
  DATASET_QUERY_MAX_LENGTH,
  queryParameterSchema,
} from "@mixto/core";
import { z } from "zod";
import { dateSuggestionDto } from "@/lib/dataset-api";
import { rowLooks, seenDatetimes } from "@/lib/dataset-table/looks-api";
import type { QueryRunTarget } from "./query-run";

const limit = z.number().int().min(1).optional();

/** What whoever asks wants to lower of the limits. What they ask beyond stays at the ceiling. */
const limitsSchema = z
  .strictObject({
    maxRows: limit,
    timeoutMs: limit,
    maxResultBytes: limit,
    maxBytesRead: limit,
  })
  .optional();

/** The values go as they are: the engine checks them against what is declared. */
const common = { params: z.unknown().optional(), limits: limitsSchema };

/**
 * What whoever asks accepted to read, on a connection with a warning threshold (ADR 0090): the
 * bytes the `read_confirmation_required` rejection showed them, or `null` if they accepted without
 * a number (the source did not report them, or they are not given to them). It covers up to that
 * number: if the estimate grew, the engine asks for confirmation again.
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

/** Two bodies: a dataset (its draft or its published version) or a loose query. */
export const runBodySchema = z.union([
  z.strictObject({
    ...datasetFields,
    confirmRead,
    skipDateReview: z.boolean().optional(),
    /** The screen opens with it: nobody asked to read the source (ADR 0359). */
    unasked: z.boolean().optional(),
    /** Only the rows that say this, looked for in all of them (ADR 0392). */
    looks: rowLooks.optional(),
    /**
     * What the date and time columns of the rows being seen bring: those of a calculated column are only known from
     * them (ADR 0520).
     */
    datetimes: seenDatetimes.optional(),
  }),
  z.strictObject({ ...adHocFields, confirmRead }),
]);
export type RunBody = z.output<typeof runBodySchema>;

/** The same, to estimate: an estimate runs nothing, so there is nothing to confirm. */
export const estimateBodySchema = z.union([
  z.strictObject(datasetFields),
  z.strictObject(adHocFields),
]);
export type EstimateBody = z.output<typeof estimateBodySchema>;

/** What is run, according to the body. */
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
 * What comes out: the rows by position, each value already in its common form, and where they came
 * from. Nothing else (neither the built text nor the parameter values). A sensitive column that
 * arrives empty to whoever asks says so with `masked` (ADR 0032), and one that the table calculates with a formula,
 * with `calculated` (ADR 0520).
 */
export const runResultSchema = z.strictObject({
  /** Only direct previews can carry an unconfirmed review. */
  dateSuggestions: z.array(dateSuggestionDto).optional(),
  runId: z.string(),
  columns: z.array(
    z.strictObject({
      name: z.string(),
      type: z.enum(DATASET_COLUMN_TYPES),
      masked: z.literal(true).optional(),
      calculated: z.literal(true).optional(),
    }),
  ),
  rows: z.array(z.array(z.unknown()).readonly()).readonly(),
  truncated: z.boolean(),
  truncatedBy: z.enum(["rows", "result_size"]).nullable(),
  origin: z.enum(["source", "cache"]),
  ageSeconds: z.number().nullable(),
  /**
   * Until when what was saved holds; empty if it came from the source or the policy does not
   * expire.
   */
  expiresAt: z
    .date()
    .nullable()
    .transform((date) => (date === null ? null : date.toISOString())),
  durationMs: z.number(),
  /**
   * What was saved had expired and was delivered all the same because the dataset asked for it (ADR
   * 0111).
   */
  stale: z.boolean(),
  /** What happened with its refresh; empty if it was not delivered expired. */
  refresh: z.enum(["started", "pending", "unavailable"]).nullable(),
  /** The data are from the saved copy of the dataset (ADR 0269); empty if it was queried live. */
  saved: z
    .strictObject({
      readAt: z.date().transform((date) => date.toISOString()),
      expectedSeconds: z.number().nullable(),
      late: z.boolean(),
    })
    .nullable(),
});

/**
 * The same, for the screen that asked: whether some of its rows can be looked for in all of them
 * and, when they were, how many there are, although not all of them came.
 */
export const runAnswerSchema = runResultSchema.extend({
  findable: z.boolean(),
  matching: z.number().nullable().optional(),
});

/** The state of a long query, with its result if it ended well. */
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
