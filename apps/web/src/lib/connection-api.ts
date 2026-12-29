/**
 * La forma de lo que entra y sale de las rutas de conexiones. Una ruta nunca devuelve más de lo
 * que dice su esquema de salida: lo que el servicio traiga de más (y nunca debería traer un
 * secreto) se descarta aquí, antes de salir.
 */
import { AGENT_EXTREMES, AGENT_OUTPUT_LEVELS } from "@mixto/core";
import { z } from "zod";
import { sourceHelpSchema } from "./source-help";

/** Los valores de los campos de un conector: texto, número entero o sí/no. */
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
  /** Los campos que tienen un secreto guardado. Nunca su valor. */
  storedSecrets: z.array(z.string()),
  lastTest: lastTestDto.nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
});

const limit = (max: number) => z.number().int().min(1).max(max).nullable();

/** Lo que una conexión baja de los límites de la instalación (tarea 11 de F1). */
export const queryLimitsDto = z.strictObject({
  maxRows: limit(10_000_000),
  timeoutSeconds: limit(3600),
  maxResultMb: limit(1024),
  maxReadGb: limit(1_000_000),
  maxConcurrent: limit(1000),
  /** Desde cuántos megabytes leídos estimados se pide confirmar (hasta 10 TB). */
  confirmReadMb: limit(10_000_000),
});

/** Qué recibe un agente de los datos de la conexión (ADR 0271); `null`: lo que fija la instalación. */
export const agentOutputDto = z.enum(AGENT_OUTPUT_LEVELS).nullable();
/** El mayor mínimo que se puede pedir: el de filas de una consulta. */
export const AGENT_MIN_ROWS_MAX = 10_000_000;
/** Con «solo cifras resumidas», qué cuenta como resumida. */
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
  /** Secretos optativos que se borran. */
  clearSecrets: z.array(z.string()).max(64).optional(),
  /** Los límites que se cambian; `null` quita el de la conexión. */
  queryLimits: queryLimitsDto.partial().optional(),
  agentOutput: agentOutputDto.optional(),
  agentSummary: agentSummaryDto.optional(),
});

export const draftTestBody = z.strictObject({
  connectorId: z.string(),
  config: fieldValuesSchema,
  /** Probar una conexión guardada con otros datos: lo que no se escribe sale de lo guardado. */
  connectionId: z.string().optional(),
  /** Con `connectionId`: secretos optativos guardados que la prueba no usa. */
  clearSecrets: z.array(z.string()).max(64).optional(),
});
