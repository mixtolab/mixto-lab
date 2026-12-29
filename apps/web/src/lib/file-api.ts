/**
 * The shape of what goes into and comes out of the uploaded file routes (F1 task 17, ADR 0040). A
 * route never returns more than its output schema says. The server and the load screen use it, so
 * it imports nothing from the server.
 */
import { DATASET_COLUMN_TYPES, FILE_UPLOAD_NAME_MAX_LENGTH } from "@mixto/core";
import { z } from "zod";
import { fieldValuesSchema } from "./connection-api";

// ── Input ────────────────────────────────────────────────────────────────────────────

export const startUploadBody = z.strictObject({
  name: z.string().max(FILE_UPLOAD_NAME_MAX_LENGTH * 2),
  size: z.number(),
});

export const previewBody = z.strictObject({
  options: fieldValuesSchema.optional(),
});

export const loadBody = z.strictObject({
  table: z.string().max(200),
  options: fieldValuesSchema.optional(),
  typeOverrides: z.record(z.string().max(200), z.string().max(40)).optional(),
  /** The id of the table this load replaces. Without it, the load is of a new table. */
  replaces: z.string().max(100).optional(),
});

/** See how a resource would be read (ADR 0091): only the connector options. */
export const resourcePreviewBody = z.strictObject({
  options: fieldValuesSchema.optional(),
});

/** Load a resource into a table: the name, the options and the confirmed types. */
export const loadResourceBody = z.strictObject({
  table: z.string().max(200),
  options: fieldValuesSchema.optional(),
  typeOverrides: z.record(z.string().max(200), z.string().max(40)).optional(),
  /** The id of the table this load replaces. Without it, the load is of a new table. */
  replaces: z.string().max(100).optional(),
});

// ── Output ─────────────────────────────────────────────────────────────────────────────

const columnTypeSchema = z.enum(DATASET_COLUMN_TYPES);

export const uploadDto = z.object({
  id: z.string(),
  fileName: z.string(),
  size: z.number(),
  status: z.enum(["uploading", "stored"]),
  partSize: z.number(),
  partCount: z.number(),
  createdAt: z.date(),
});

export const uploadResponse = z.object({ upload: uploadDto });

export const previewResponse = z.object({
  upload: uploadDto,
  suggestedTable: z.string(),
  columns: z.array(z.object({ name: z.string(), type: columnTypeSchema })),
  rows: z.array(z.array(z.unknown()).readonly()),
  options: fieldValuesSchema,
});

const fileLoadDto = z.object({
  table: z.string(),
  settingsVersion: z.number(),
  options: fieldValuesSchema,
  typeOverrides: z.record(z.string(), columnTypeSchema),
});

export const resourceLoadDto = z.object({
  settingsVersion: z.number(),
  options: fieldValuesSchema,
  typeOverrides: z.record(z.string(), columnTypeSchema),
});

export const loadedTableDto = z.object({
  id: z.string(),
  table: z.string(),
  status: z.enum(["loading", "ready", "failed"]),
  rowCount: z.number().nullable(),
  columns: z.array(z.object({ name: z.string(), type: columnTypeSchema, sourceType: z.string() })),
  refreshedAt: z.date().nullable(),
  /** How it was read from its source, if the table can be refreshed by hand (ADR 0091). */
  resource: resourceLoadDto.nullable(),
  upload: z
    .object({
      id: z.string(),
      fileName: z.string(),
      size: z.number(),
      load: fileLoadDto.nullable(),
    })
    .nullable(),
  error: z
    .object({
      code: z.string(),
      reason: z.string().nullable(),
      errorClass: z.string().nullable(),
    })
    .nullable(),
});

export const filesResponse = z.object({
  tables: z.array(loadedTableDto),
  pending: z.array(uploadDto),
  limits: z.object({ maxUploadBytes: z.number(), maxRows: z.number(), partBytes: z.number() }),
});

export const resourcesResponse = z.object({
  tables: z.array(loadedTableDto),
  limits: z.object({ maxRows: z.number(), maxBytesRead: z.number() }),
});

export const resourcePreviewResponse = z.object({
  columns: z.array(z.object({ name: z.string(), type: columnTypeSchema })),
  rows: z.array(z.array(z.unknown()).readonly()),
  options: fieldValuesSchema,
});

// ── What the screen reads from a load in progress ───────────────────────────────────────

/** A line of the response of a load: the progress, the end, or the error. */
export type LoadEvent =
  | {
      type: "progress";
      phase: "analyzing" | "loading";
      bytes: number;
      total: number;
      rows: number;
    }
  | { type: "done"; table: unknown }
  | {
      type: "error";
      error: { code: string; message: string; details?: Record<string, unknown> };
      source: { errorClass: string; message: string; sourceMessage?: string } | null;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A progress line of a load, if it has the shape the screen expects. */
export function parseLoadEvent(line: string): LoadEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  if (value.type === "progress") {
    const { phase, bytes, total, rows } = value;
    if (
      (phase === "analyzing" || phase === "loading") &&
      typeof bytes === "number" &&
      typeof total === "number" &&
      typeof rows === "number"
    ) {
      return { type: "progress", phase, bytes, total, rows };
    }
    return null;
  }
  if (value.type === "done") return { type: "done", table: value.table };
  if (value.type === "error" && isRecord(value.error) && typeof value.error.code === "string") {
    const error: { code: string; message: string; details?: Record<string, unknown> } = {
      code: value.error.code,
      message: typeof value.error.message === "string" ? value.error.message : "",
      ...(isRecord(value.error.details) ? { details: value.error.details } : {}),
    };
    const source =
      isRecord(value.source) && typeof value.source.errorClass === "string"
        ? {
            errorClass: value.source.errorClass,
            message: typeof value.source.message === "string" ? value.source.message : "",
            ...(typeof value.source.sourceMessage === "string"
              ? { sourceMessage: value.source.sourceMessage }
              : {}),
          }
        : null;
    return { type: "error", error, source };
  }
  return null;
}

// ── What the screen keeps of what is loaded ────────────────────────────────────

/** A loaded table as the screen sees it: dates travel as text. */
export interface TableView {
  id: string;
  table: string;
  status: "loading" | "ready" | "failed";
  rowCount: number | null;
  columns: { name: string; type: string; sourceType: string }[];
  refreshedAt: string | null;
  /** How it was read from its source, if it can be refreshed by hand (ADR 0091). */
  resource: {
    settingsVersion: number;
    options: Record<string, string | number | boolean>;
    typeOverrides: Record<string, string>;
  } | null;
  upload: {
    id: string;
    fileName: string;
    size: number;
    load: {
      table: string;
      options: Record<string, string | number | boolean>;
      typeOverrides: Record<string, string>;
    } | null;
  } | null;
  error: { code: string; reason: string | null; errorClass: string | null } | null;
}

/** An uploaded file that has not been loaded yet. */
export interface PendingView {
  id: string;
  fileName: string;
  size: number;
  status: "uploading" | "stored";
  partSize: number;
  partCount: number;
}

export interface OverviewView {
  tables: TableView[];
  pending: PendingView[];
  limits: { maxUploadBytes: number; maxRows: number; partBytes: number };
}

export interface ResourceOverviewView {
  tables: TableView[];
  limits: { maxRows: number; maxBytesRead: number };
}

/** What `listResourceTables` returns, passed through the output schema and with dates as text. */
export function resourceOverviewViewOf(
  overview: z.input<typeof resourcesResponse>,
): ResourceOverviewView {
  const parsed = resourcesResponse.parse(overview);
  return JSON.parse(JSON.stringify(parsed)) as ResourceOverviewView;
}

/** The body of `GET .../resources` read in the browser, if it has the expected shape. */
export function parseResourceOverview(body: unknown): ResourceOverviewView | null {
  if (!isRecord(body) || !Array.isArray(body.tables)) return null;
  const limits = body.limits;
  if (
    !isRecord(limits) ||
    typeof limits.maxRows !== "number" ||
    typeof limits.maxBytesRead !== "number"
  ) {
    return null;
  }
  return body as unknown as ResourceOverviewView;
}

/** What `listFiles` returns, passed through the output schema and with dates as text. */
export function overviewViewOf(overview: z.input<typeof filesResponse>): OverviewView {
  const parsed = filesResponse.parse(overview);
  return JSON.parse(JSON.stringify(parsed)) as OverviewView;
}

/** The body of `GET .../files` read in the browser, if it has the expected shape. */
export function parseOverview(body: unknown): OverviewView | null {
  if (!isRecord(body) || !Array.isArray(body.tables) || !Array.isArray(body.pending)) return null;
  const limits = body.limits;
  if (
    !isRecord(limits) ||
    typeof limits.maxUploadBytes !== "number" ||
    typeof limits.maxRows !== "number" ||
    typeof limits.partBytes !== "number"
  ) {
    return null;
  }
  return body as unknown as OverviewView;
}
