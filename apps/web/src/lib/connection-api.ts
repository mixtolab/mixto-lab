/**
 * The shape of what goes into and comes out of the connection routes. A route never returns more
 * than its output schema says: whatever extra the service brings (and it should never bring a
 * secret) is discarded here, before going out.
 */
import { AGENT_EXTREMES, AGENT_OUTPUT_LEVELS } from "@mixto/core";
import { z } from "zod";
import { sourceHelpSchema } from "./source-help";

/** The values of a connector's fields: text, integer or yes/no. */
export const fieldValuesSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]),
);

const lastTestDto = z.object({ at: z.date(), ok: z.boolean() });

export const connectionSummaryDto = z.object({
  id: z.string(),
  name: z.string(),
  connectorId: z.string(),
  installed: z.boolean(),
  /** The fields that have a saved secret. Never its value. */
  storedSecrets: z.array(z.string()),
  lastTest: lastTestDto.nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
});

const limit = (max: number) => z.number().int().min(1).max(max).nullable();

/** What a connection lowers from the installation limits (F1 task 11). */
export const queryLimitsDto = z.strictObject({
  maxRows: limit(10_000_000),
  timeoutSeconds: limit(3600),
  maxResultMb: limit(1024),
  maxReadGb: limit(1_000_000),
  maxConcurrent: limit(1000),
  /** From how many estimated megabytes read confirmation is asked (up to 10 TB). */
  confirmReadMb: limit(10_000_000),
});

/** What an agent receives of the connection data (ADR 0271); `null`: what the installation sets. */
export const agentOutputDto = z.enum(AGENT_OUTPUT_LEVELS).nullable();
/** The largest minimum that can be asked: that of rows of a query. */
export const AGENT_MIN_ROWS_MAX = 10_000_000;
/** With «solo cifras resumidas», what counts as summarized. */
export const agentSummaryDto = z.strictObject({
  minRows: z.number().int().min(1).max(AGENT_MIN_ROWS_MAX),
  extremes: z.enum(AGENT_EXTREMES),
});

export const connectionDetailDto = connectionSummaryDto.extend({
  settingsVersion: z.number(),
  queryLimits: queryLimitsDto,
  agentOutput: agentOutputDto,
  agentSummary: agentSummaryDto,
  config: fieldValuesSchema,
  problem: z.string().nullable(),
});

const sourceErrorDto = z.object({
  errorClass: z.string(),
  message: z.string(),
  sourceMessage: z.string().optional(),
  help: sourceHelpSchema.optional(),
});

export const testReportDto = z.object({
  ok: z.boolean(),
  steps: z
    .array(z.object({ step: z.string(), status: z.string(), error: sourceErrorDto.optional() }))
    .readonly(),
  writeAccess: z.string(),
  sourceVersion: z.string().optional(),
  queriesRefused: z.literal(true).optional(),
});

export const createConnectionBody = z.strictObject({
  name: z.string(),
  connectorId: z.string(),
  config: fieldValuesSchema,
});

export const updateConnectionBody = z.strictObject({
  name: z.string().optional(),
  config: fieldValuesSchema.optional(),
  /** Optional secrets that are deleted. */
  clearSecrets: z.array(z.string()).max(64).optional(),
  /** The limits that are changed; `null` removes that of the connection. */
  queryLimits: queryLimitsDto.partial().optional(),
  agentOutput: agentOutputDto.optional(),
  agentSummary: agentSummaryDto.optional(),
});

export const draftTestBody = z.strictObject({
  connectorId: z.string(),
  config: fieldValuesSchema,
  /** Test a saved connection with other data: what is not typed comes from what is saved. */
  connectionId: z.string().optional(),
  /** With `connectionId`: saved optional secrets the test does not use. */
  clearSecrets: z.array(z.string()).max(64).optional(),
});
