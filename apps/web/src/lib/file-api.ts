/**
 * La forma de lo que entra y sale de las rutas de archivos subidos (tarea 17 de F1, ADR 0040). Una
 * ruta nunca devuelve más de lo que dice su esquema de salida. Lo usan el servidor y la pantalla
 * de carga, así que no importa nada del servidor.
 */
import { DATASET_COLUMN_TYPES, FILE_UPLOAD_NAME_MAX_LENGTH } from "@mixto/core";
import { z } from "zod";
import { fieldValuesSchema } from "./connection-api";

// ── Entrada ────────────────────────────────────────────────────────────────────────────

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
  /** El id de la tabla que esta carga reemplaza. Sin él, la carga es de una tabla nueva. */
  replaces: z.string().max(100).optional(),
});

/** Ver cómo se leería un recurso (ADR 0091): solo las opciones del conector. */
export const resourcePreviewBody = z.strictObject({
  options: fieldValuesSchema.optional(),
});

/** Cargar un recurso en una tabla: el nombre, las opciones y los tipos confirmados. */
export const loadResourceBody = z.strictObject({
  table: z.string().max(200),
  options: fieldValuesSchema.optional(),
  typeOverrides: z.record(z.string().max(200), z.string().max(40)).optional(),
  /** El id de la tabla que esta carga reemplaza. Sin él, la carga es de una tabla nueva. */
  replaces: z.string().max(100).optional(),
});

// ── Salida ─────────────────────────────────────────────────────────────────────────────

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
  /** Cómo se leyó de su fuente, si la tabla se puede refrescar a mano (ADR 0091). */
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

// ── Lo que la pantalla lee de una carga en curso ───────────────────────────────────────

/** Una línea de la respuesta de una carga: el avance, el final, o el error. */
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

/** Una línea del avance de una carga, si tiene la forma que la pantalla espera. */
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

// ── Lo que la pantalla guarda de lo que hay cargado ────────────────────────────────────

/** Una tabla cargada como la ve la pantalla: las fechas viajan como texto. */
export interface TableView {
  id: string;
  table: string;
  status: "loading" | "ready" | "failed";
  rowCount: number | null;
  columns: { name: string; type: string; sourceType: string }[];
  refreshedAt: string | null;
  /** Cómo se leyó de su fuente, si se puede refrescar a mano (ADR 0091). */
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

/** Un archivo subido que todavía no se cargó. */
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

/** Lo que devuelve `listResourceTables`, pasado por el esquema de salida y con las fechas como texto. */
export function resourceOverviewViewOf(
  overview: z.input<typeof resourcesResponse>,
): ResourceOverviewView {
  const parsed = resourcesResponse.parse(overview);
  return JSON.parse(JSON.stringify(parsed)) as ResourceOverviewView;
}

/** El cuerpo de `GET .../resources` leído en el navegador, si tiene la forma esperada. */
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

/** Lo que devuelve `listFiles`, pasado por el esquema de salida y con las fechas como texto. */
export function overviewViewOf(overview: z.input<typeof filesResponse>): OverviewView {
  const parsed = filesResponse.parse(overview);
  return JSON.parse(JSON.stringify(parsed)) as OverviewView;
}

/** El cuerpo de `GET .../files` leído en el navegador, si tiene la forma esperada. */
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
