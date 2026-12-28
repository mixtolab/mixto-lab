/**
 * Lo que usa el editor para hablar con las rutas de datasets desde el navegador. Toda respuesta
 * pasa por el esquema de `dataset-api`, y todo fallo vuelve como un valor (código estable y
 * motivo), nunca como una excepción: la pantalla reacciona al código, no al texto del servidor.
 */
import type { DatasetDefinition } from "@mixto/core";
import { z } from "zod";
import {
  type CacheInvalidationDto,
  type CachePolicyDto,
  type CacheSettingsDto,
  cacheInvalidationDto,
  cacheSettingsDto,
} from "./cache-api";
import {
  type ComparisonDto,
  chainDto,
  comparisonDto,
  type DatasetSummaryDto,
  type DraftDto,
  datasetSummaryDto,
  draftDto,
  editorDto,
  type JobDto,
  jobDto,
  type RunRequest,
  type RunResponseDto,
  runResponseDto,
  type SaveVersionDto,
  saveVersionDto,
  usageDto,
  type VersionDetailDto,
  type VersionSummaryDto,
  versionDetailDto,
  versionSummaryDto,
} from "./dataset-api";
import { workspaceHref } from "./nav";
import {
  type EstimateDto,
  estimateDto,
  type RunErrorDto,
  type RunHistoryDto,
  type RunHistoryQuery,
  runHistoryDto,
} from "./run-history-api";
import {
  parseSavedEvent,
  type SavedDatasetDto,
  type SavedEvent,
  type SavedRefreshInput,
  type SavedSettingsDto,
  savedDatasetDto,
} from "./saved-api";
import { type SourceHelp, sourceHelpSchema } from "./source-help";

export interface ApiFailure {
  ok: false;
  status: number;
  code: string;
  reason: string | null;
  /** Lo que el motor de consultas cuenta de más sobre un rechazo. Solo si contó algo. */
  run?: RunFailureDetails;
  /** El motor pide confirmar la lectura antes de ejecutar (`read_confirmation_required`). */
  confirm?: ReadConfirmationAsk;
  /** Los detalles del rechazo tal como llegaron. Solo si quien llama los pidió (`details`). */
  details?: unknown;
}

/**
 * Lo que dice el motor cuando pide confirmar una lectura (ADR 0090): nada se ejecutó. Quien pide
 * vuelve a llamar con `confirmRead: { bytesRead: estimatedBytesRead }`, lo que aceptó.
 */
export interface ReadConfirmationAsk {
  /** Lo que estimó la fuente. `null`: no informó bytes, o no se entregan (`withheld`). */
  estimatedBytesRead: number | null;
  /** El umbral de la conexión, en bytes. */
  confirmReadBytes: number;
  /** Quien pide tiene un filtro de filas: la estimación es de antes del filtro y no se le dice. */
  withheld: boolean;
}

const readConfirmationAsk = z.object({
  reason: z.literal("read_confirmation_required"),
  estimatedBytesRead: z.number().min(0).nullable(),
  confirmReadBytes: z.number().min(0),
  withheld: z.boolean(),
});

/** Lo que pide confirmar el motor, leído de los detalles de un rechazo; si no es eso, nada. */
export function readConfirmationAskOf(details: unknown): ReadConfirmationAsk | undefined {
  const parsed = readConfirmationAsk.safeParse(details);
  if (!parsed.success) return undefined;
  const { estimatedBytesRead, confirmReadBytes, withheld } = parsed.data;
  return { estimatedBytesRead, confirmReadBytes, withheld };
}

/**
 * Lo que el motor de consultas dice de un rechazo, para mostrarlo junto al motivo (ADR 0030 y
 * 0031). Nunca trae valores de parámetros: solo dónde está el problema y cuál es.
 */
export interface RunFailureDetails {
  /** `invalid_template`: cada problema del texto, con su línea y su columna. */
  template: { problem: TemplateProblemKey; line: number; column: number }[];
  /** `invalid_parameters`: qué parámetro y qué le pasa. */
  parameters: { parameter: string; problem: ParameterProblemKey }[];
  /** `not_read_only`: lo que encontró el filtro de solo lectura. */
  readOnly: { problem: ReadOnlyProblemKey; word: string | null }[];
  /** Un error de la fuente: su clase. */
  errorClass: string | null;
  /** Un límite del motor que cortó la ejecución, y cuánto era. */
  limit: { kind: "time" | "bytes_read"; max: number } | null;
  /** El mensaje original de la fuente. Solo llega a quien puede editar la consulta. */
  sourceMessage: string | null;
  /** Qué hacer ante el error de la fuente. Llega junto con su mensaje. */
  help: SourceHelp | null;
  /**
   * Si la fuente no entendió la consulta: los parámetros que viajaron con el tipo que se declaró,
   * para decirle a quien la escribe qué declarar. Solo llega a quien puede editarla.
   */
  typedParameters: { parameter: string; type: TypedParameterKey }[];
}

export type ApiResult<T> = { ok: true; value: T } | ApiFailure;

type Fetch = typeof fetch;

const errorBody = z.object({
  error: z.object({
    code: z.string(),
    details: z.object({ reason: z.string().optional() }).optional(),
  }),
});

/**
 * Los problemas que el motor nombra, cada uno con su texto en `datasets.problems`. Un código que
 * esta interfaz no conoce (un motor más nuevo) se muestra como `unknown`, con su lugar.
 */
export const TEMPLATE_PROBLEMS = [
  "too_long",
  "too_many_references",
  "invalid_text",
  "invalid_placeholder",
  "parameter_in_quotes",
  "placeholder_in_text",
  "unknown_context_variable",
  "invalid_reference",
  "nested_block",
  "unclosed_block",
  "unmatched_block_end",
  "empty_block",
  "ambiguous_quoting",
  "too_complex",
  "unknown_parameter",
  "range_needs_part",
  "part_not_allowed",
  "unknown",
] as const;
export type TemplateProblemKey = (typeof TEMPLATE_PROBLEMS)[number];

export const PARAMETER_PROBLEMS = [
  "required",
  "unknown_parameter",
  "wrong_type",
  "invalid_text",
  "too_short",
  "too_long",
  "below_min",
  "above_max",
  "not_integer",
  "invalid_range",
  "range_too_long",
  "too_many_items",
  "not_an_option",
  "out_of_calendar",
  "unknown",
] as const;
export type ParameterProblemKey = (typeof PARAMETER_PROBLEMS)[number];

/** Con qué tipo viaja un parámetro a la fuente, cada uno con su texto en `datasets.problems.typed`. */
export const TYPED_PARAMETER_TYPES = [
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "instant",
  "time",
  "unknown",
] as const;
export type TypedParameterKey = (typeof TYPED_PARAMETER_TYPES)[number];

export const READ_ONLY_PROBLEMS = [
  "not_a_read",
  "multiple_statements",
  "write_word",
  "server_access",
  "too_complex",
  "unknown",
] as const;
export type ReadOnlyProblemKey = (typeof READ_ONLY_PROBLEMS)[number];

/** Lo que se lee de un rechazo del motor. Lo que no calza se deja de lado, sin romper. */
const list = <S extends z.ZodType>(item: S) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((items) =>
      items.flatMap((raw) => {
        const parsed = item.safeParse(raw);
        return parsed.success ? [parsed.data as z.output<S>] : [];
      }),
    );
const runDetails = z.object({
  reason: z.string().optional().catch(undefined),
  problems: z.array(z.unknown()).optional().catch(undefined),
  errorClass: z.string().optional().catch(undefined),
  limit: z.enum(["time", "bytes_read"]).optional().catch(undefined),
  max: z.number().optional().catch(undefined),
  sourceError: z
    .object({
      sourceMessage: z.string().optional().catch(undefined),
      help: sourceHelpSchema.optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  typedParameters: z.array(z.unknown()).optional().catch(undefined),
});
const templateProblem = z.object({
  problem: z.enum(TEMPLATE_PROBLEMS).catch("unknown"),
  line: z.number().int(),
  column: z.number().int(),
});
const parameterProblem = z.object({
  parameter: z.string(),
  problem: z.enum(PARAMETER_PROBLEMS).catch("unknown"),
});
const readOnlyProblem = z.object({
  problem: z.enum(READ_ONLY_PROBLEMS).catch("unknown"),
  word: z.string().optional(),
});
const typedParameter = z.object({
  parameter: z.string(),
  type: z.enum(TYPED_PARAMETER_TYPES).catch("unknown"),
});

/** Los detalles del motor en un rechazo, o `undefined` si no trae ninguno. */
export function runFailureDetails(details: unknown): RunFailureDetails | undefined {
  const parsed = runDetails.safeParse(details);
  if (!parsed.success) return undefined;
  const d = parsed.data;
  const problems = d.problems ?? [];
  const run: RunFailureDetails = {
    template: d.reason === "invalid_template" ? list(templateProblem).parse(problems) : [],
    parameters: d.reason === "invalid_parameters" ? list(parameterProblem).parse(problems) : [],
    readOnly:
      d.reason === "not_read_only"
        ? list(readOnlyProblem)
            .parse(problems)
            .map((p) => ({ problem: p.problem, word: p.word ?? null }))
        : [],
    errorClass: d.errorClass ?? null,
    limit: d.limit !== undefined && d.max !== undefined ? { kind: d.limit, max: d.max } : null,
    sourceMessage: d.sourceError?.sourceMessage ?? null,
    help: d.sourceError?.help ?? null,
    typedParameters: list(typedParameter).parse(d.typedParameters ?? []),
  };
  const told =
    run.template.length > 0 ||
    run.parameters.length > 0 ||
    run.readOnly.length > 0 ||
    run.errorClass !== null ||
    run.sourceMessage !== null;
  return told ? run : undefined;
}

export async function callJson<S extends z.ZodType>(
  fetchImpl: Fetch,
  url: string,
  schema: S,
  init: {
    method: string;
    body?: unknown;
    signal?: AbortSignal | undefined;
    details?: boolean | undefined;
  },
): Promise<ApiResult<z.output<S>>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: init.method,
      headers: init.body === undefined ? {} : { "content-type": "application/json" },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      ...(init.signal ? { signal: init.signal } : {}),
    });
  } catch {
    // Quien pidió cortó la petición: no es una falla de la red, es lo que pidió.
    if (init.signal?.aborted)
      return { ok: false, status: 0, code: "conflict", reason: "cancelled" };
    return { ok: false, status: 0, code: "network", reason: null };
  }
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // Sin cuerpo JSON: el código sale del estado HTTP.
  }
  if (response.ok) {
    if (response.status === 204) return { ok: true, value: schema.parse(undefined) };
    const parsed = schema.safeParse(payload);
    if (parsed.success) return { ok: true, value: parsed.data };
    return { ok: false, status: response.status, code: "unexpected_response", reason: null };
  }
  const result = failureOf(response.status, payload);
  if (init.details && result.code !== "unexpected_response") result.details = errorDetails(payload);
  return result;
}

/** El rechazo que trae un cuerpo de error, con lo que el motor haya contado de él. */
function failureOf(status: number, payload: unknown): ApiFailure {
  const failure = errorBody.safeParse(payload);
  const result: ApiFailure = {
    ok: false,
    status,
    code: failure.success ? failure.data.error.code : "unexpected_response",
    reason: failure.success ? (failure.data.error.details?.reason ?? null) : null,
  };
  const run = failure.success ? runFailureDetails(errorDetails(payload)) : undefined;
  if (run) result.run = run;
  const confirm = failure.success ? readConfirmationAskOf(errorDetails(payload)) : undefined;
  if (confirm) result.confirm = confirm;
  return result;
}

function errorDetails(payload: unknown): unknown {
  if (payload === null || typeof payload !== "object" || !("error" in payload)) return undefined;
  const error = payload.error;
  if (error === null || typeof error !== "object" || !("details" in error)) return undefined;
  return error.details;
}

/** Las claves de `datasets.errors` que la interfaz sabe decir. Lo demás sale como error inesperado. */
export const ERROR_KEYS = [
  "network",
  "unauthenticated",
  "forbidden",
  "not_found",
  "validation_failed",
  "conflict",
  "stale_draft",
  "draft_has_changes",
  "in_use",
  "invalid_definition",
  "invalid_fields",
  "name_taken",
  "not_published",
  "body_too_large",
  "invalid_json",
  "stale_not_available",
  "prewarm_needs_values",
  // Un dataset guardado (ADR 0269): por qué no se puede guardar, refrescar o leer.
  "saved_not_possible",
  "invalid_saved_limit",
  "not_saved",
  "refresh_outdated",
  "refresh_running",
  "refresh_superseded",
  "too_many_rows",
  "saved_too_large",
  "saved_space_full",
  "saved_copy_missing",
  // Los motivos con que el motor de consultas rechaza una ejecución (ADR 0030 y 0031).
  "invalid_template",
  "invalid_parameters",
  "too_many_values",
  "not_read_only",
  "invalid_declarations",
  "invalid_limits",
  "invalid_cache_policy",
  "not_a_query_source",
  "unknown_connector",
  "invalid_result",
  "cancelled",
  // La conexión atiende demasiadas consultas, y una consulta larga que se interrumpió.
  "rate_limited",
  // La persona tiene demasiadas consultas corriendo o esperando, o demasiadas consultas largas
  // pendientes (ADR 0114): el motivo manda sobre el código.
  "person_busy",
  "person_jobs_limit",
  "abandoned",
  // El motor pide confirmar una lectura grande antes de ejecutar (ADR 0090).
  "read_confirmation_required",
  // Un error de la fuente, por su clase, y los límites del motor.
  "source_error",
  "source_configuration",
  "source_authentication",
  "source_permission",
  "source_syntax",
  "source_limit_exceeded",
  "source_timeout",
  "source_unavailable",
  // Una consulta sobre el almacén que nombra una tabla que su conexión no tiene (ADR 0064).
  "table_not_in_connection",
  "limit_time",
  "limit_bytes_read",
  // El acceso a datos por fila y columna (ADR 0032). El último, de una consulta larga cuyo
  // resultado guardado ya no se entrega porque la regla cambió.
  "data_access_restricted",
  "access_policy_not_applicable",
  "access_changed",
  "unavailable",
  "unexpected",
] as const;
export type ErrorKey = (typeof ERROR_KEYS)[number];

const isErrorKey = (key: string): key is ErrorKey =>
  (ERROR_KEYS as readonly string[]).includes(key);

/**
 * La clave del mensaje de un fallo: el motivo si se conoce; en un error de la fuente, el límite
 * del motor o la clase; si no, el código; si no, "unexpected".
 */
export function errorKey(failure: Pick<ApiFailure, "code" | "reason" | "run">): ErrorKey {
  if (failure.reason && isErrorKey(failure.reason)) return failure.reason;
  if (failure.code === "source_error" && failure.run) {
    const { limit, errorClass } = failure.run;
    const key = limit ? `limit_${limit.kind}` : `source_${errorClass ?? ""}`;
    if (isErrorKey(key)) return key;
  }
  if (isErrorKey(failure.code)) return failure.code;
  return "unexpected";
}

/**
 * La clave del mensaje de un error del historial (ADR 0090): el motivo si se conoce; en un error
 * de la fuente, el límite del motor o la clase; si no, el código; si no, "unexpected".
 */
export function runErrorKey(
  error: Pick<RunErrorDto, "code" | "reason" | "limit" | "errorClass">,
): ErrorKey {
  if (error.reason && isErrorKey(error.reason)) return error.reason;
  if (error.code === "source_error") {
    const key = error.limit ? `limit_${error.limit}` : `source_${error.errorClass ?? ""}`;
    if (isErrorKey(key)) return key;
  }
  if (isErrorKey(error.code)) return error.code;
  return "unexpected";
}

export interface DatasetClient {
  create(input: {
    connectionId: string | null;
    name: string;
    description: string | null;
    folder: string | null;
  }): Promise<ApiResult<DatasetSummaryDto>>;
  load(datasetId: string): Promise<ApiResult<z.output<typeof editorDto>>>;
  saveDraft(
    datasetId: string,
    draft: { query: string; definition: DatasetDefinition; expectedRevision: number },
  ): Promise<ApiResult<DraftDto>>;
  saveVersion(
    datasetId: string,
    input: { note: string | null; publish: boolean; expectedRevision: number },
  ): Promise<ApiResult<SaveVersionDto>>;
  publish(datasetId: string, versionId: string): Promise<ApiResult<VersionSummaryDto>>;
  restore(datasetId: string, versionId: string, force: boolean): Promise<ApiResult<DraftDto>>;
  version(datasetId: string, versionId: string): Promise<ApiResult<VersionDetailDto>>;
  compare(datasetId: string, from: string, to: string): Promise<ApiResult<ComparisonDto>>;
  update(
    datasetId: string,
    change: {
      name?: string;
      description?: string | null;
      folder?: string | null;
      connectionId?: string;
    },
  ): Promise<ApiResult<DatasetSummaryDto>>;
  /** Ejecuta esperando la respuesta. Si `signal` se activa, la consulta se cancela en la fuente. */
  run(request: RunRequest, signal?: AbortSignal): Promise<ApiResult<RunResponseDto>>;
  /**
   * Ejecuta por la cola, sin límite de la petición: la pide, pregunta cada tanto y devuelve lo
   * mismo que `run`. `onJob` recibe el número apenas se acepta, para poder cancelarla.
   */
  runInBackground(
    request: RunRequest,
    options?: {
      onJob?: (jobId: string) => void;
      pollMs?: number;
      /** Deja de preguntar (por ejemplo, al salir del editor). No cancela la consulta. */
      signal?: AbortSignal;
    },
  ): Promise<ApiResult<RunResponseDto>>;
  cancelJob(jobId: string): Promise<ApiResult<JobDto>>;
  /** El historial de ejecuciones, con filtros y por páginas (ADR 0090). */
  runs(query: RunHistoryQuery): Promise<ApiResult<RunHistoryDto>>;
  /** Lo que la fuente dice que costaría la consulta, sin ejecutarla (ADR 0090). */
  estimate(
    request: Omit<RunRequest, "confirmRead">,
    signal?: AbortSignal,
  ): Promise<ApiResult<EstimateDto>>;
  /** La política de caché del dataset y cuál rige hoy (ADR 0041). */
  cacheSettings(datasetId: string): Promise<ApiResult<CacheSettingsDto>>;
  /** Elige la política del dataset. `null` la quita y vuelve a heredar. */
  setCachePolicy(
    datasetId: string,
    policy: CachePolicyDto | null,
  ): Promise<ApiResult<CacheSettingsDto>>;
  /** Enciende ("servir y refrescar", con su tope en segundos) o apaga (`null`) lo vencido (ADR 0111). */
  setStale(datasetId: string, seconds: number | null): Promise<ApiResult<CacheSettingsDto>>;
  /** Enciende o apaga el precalentado del dataset (ADR 0043). */
  setPrewarm(datasetId: string, enabled: boolean): Promise<ApiResult<CacheSettingsDto>>;
  /** Cómo se guarda el dataset y cómo está su copia (ADR 0269). */
  saved(datasetId: string): Promise<ApiResult<SavedDatasetDto>>;
  setSaved(datasetId: string, settings: SavedSettingsDto): Promise<ApiResult<SavedDatasetDto>>;
  /** Refresca la copia a mano. Cortar la señal lo corta en el servidor: sigue la copia anterior. */
  refreshSaved(
    datasetId: string,
    input: SavedRefreshInput,
    options?: {
      signal?: AbortSignal | undefined;
      onProgress?: ((progress: SavedProgressDto) => void) | undefined;
    },
  ): Promise<ApiResult<SavedDatasetDto>>;
  /** Invalida lo guardado del dataset (ADR 0043). */
  invalidateCache(datasetId: string): Promise<ApiResult<CacheInvalidationDto>>;
  versions(datasetId: string): Promise<ApiResult<z.output<typeof versionsList>>>;
  /** Qué usa el dataset (páginas, agente). Sirve para decir qué afecta un cambio de esquema. */
  usages(datasetId: string): Promise<ApiResult<z.output<typeof usagesList>>>;
  /** De qué datasets puede leer, cuáles resumir y qué se refresca con él (ADR 0275). */
  chain(datasetId: string): Promise<ApiResult<z.output<typeof chainDto>>>;
}

const versionsList = z.array(versionSummaryDto);
const usagesList = z.array(usageDto);

export function createDatasetClient(slug: string, fetchImpl: Fetch = fetch): DatasetClient {
  const base = `/api/w/${encodeURIComponent(slug)}`;
  const dataset = (id: string) => `${base}/datasets/${encodeURIComponent(id)}`;
  return {
    create: (input) =>
      callJson(fetchImpl, `${base}/datasets`, datasetSummaryDto, { method: "POST", body: input }),
    load: (id) => callJson(fetchImpl, dataset(id), editorDto, { method: "GET" }),
    saveDraft: (id, body) =>
      callJson(fetchImpl, `${dataset(id)}/draft`, draftDto, { method: "PUT", body }),
    saveVersion: (id, body) =>
      callJson(fetchImpl, `${dataset(id)}/versions`, saveVersionDto, { method: "POST", body }),
    publish: (id, versionId) =>
      callJson(
        fetchImpl,
        `${dataset(id)}/versions/${encodeURIComponent(versionId)}/publish`,
        versionSummaryDto,
        { method: "POST" },
      ),
    restore: (id, versionId, force) =>
      callJson(
        fetchImpl,
        `${dataset(id)}/versions/${encodeURIComponent(versionId)}/restore`,
        draftDto,
        { method: "POST", body: { force } },
      ),
    version: (id, versionId) =>
      callJson(
        fetchImpl,
        `${dataset(id)}/versions/${encodeURIComponent(versionId)}`,
        versionDetailDto,
        {
          method: "GET",
        },
      ),
    compare: (id, from, to) =>
      callJson(
        fetchImpl,
        `${dataset(id)}/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        comparisonDto,
        { method: "GET" },
      ),
    update: (id, change) =>
      callJson(fetchImpl, dataset(id), datasetSummaryDto, { method: "PATCH", body: change }),
    run: (request, signal) =>
      callJson(fetchImpl, `${base}/queries/run`, runResponseDto, {
        method: "POST",
        body: request,
        signal,
      }),
    runs: (query) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) params.set(key, String(value));
      }
      const text = params.toString();
      return callJson(
        fetchImpl,
        `${base}/queries/runs${text === "" ? "" : `?${text}`}`,
        runHistoryDto,
        {
          method: "GET",
        },
      );
    },
    estimate: (request, signal) =>
      callJson(fetchImpl, `${base}/queries/estimate`, estimateDto, {
        method: "POST",
        body: request,
        signal,
      }),
    cancelJob: (jobId) =>
      callJson(fetchImpl, `${base}/queries/jobs/${encodeURIComponent(jobId)}/cancel`, jobDto, {
        method: "POST",
      }),
    async runInBackground(request, options = {}) {
      const submitted = await callJson(fetchImpl, `${base}/queries/jobs`, jobDto, {
        method: "POST",
        body: request,
      });
      if (!submitted.ok) return submitted;
      const { jobId } = submitted.value;
      options.onJob?.(jobId);
      const { signal } = options;
      // Quien pregunta se fue (salió del editor): deja de preguntar. La consulta sigue en la cola.
      const stopped = (): ApiFailure => ({
        ok: false,
        status: 0,
        code: "conflict",
        reason: "cancelled",
      });
      for (;;) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, options.pollMs ?? JOB_POLL_MS);
          function done() {
            clearTimeout(timer);
            signal?.removeEventListener("abort", done);
            resolve();
          }
          signal?.addEventListener("abort", done, { once: true });
        });
        if (signal?.aborted) return stopped();
        const seen = await callJson(
          fetchImpl,
          `${base}/queries/jobs/${encodeURIComponent(jobId)}`,
          jobDto,
          { method: "GET", signal },
        );
        if (!seen.ok) return seen;
        const job = seen.value;
        if (job.status === "succeeded" && job.result) return { ok: true, value: job.result };
        if (job.status === "cancelled") {
          return { ok: false, status: 409, code: "conflict", reason: "cancelled" };
        }
        if (job.status === "failed") return jobFailure(job);
      }
    },
    cacheSettings: (id) =>
      callJson(fetchImpl, `${dataset(id)}/cache`, cacheSettingsDto, { method: "GET" }),
    setCachePolicy: (id, policy) =>
      callJson(fetchImpl, `${dataset(id)}/cache`, cacheSettingsDto, {
        method: "PUT",
        body: { policy },
      }),
    setStale: (id, seconds) =>
      callJson(fetchImpl, `${dataset(id)}/cache/stale`, cacheSettingsDto, {
        method: "PUT",
        body: { seconds },
      }),
    setPrewarm: (id, enabled) =>
      callJson(fetchImpl, `${dataset(id)}/cache/prewarm`, cacheSettingsDto, {
        method: "PUT",
        body: { enabled },
      }),
    saved: (id) => callJson(fetchImpl, `${dataset(id)}/saved`, savedDatasetDto, { method: "GET" }),
    setSaved: (id, settings) =>
      callJson(fetchImpl, `${dataset(id)}/saved`, savedDatasetDto, {
        method: "PUT",
        body: settings,
      }),
    refreshSaved: (id, input, options = {}) =>
      readRefresh(fetchImpl, `${dataset(id)}/saved/refresh`, input, options),
    invalidateCache: (id) =>
      callJson(fetchImpl, `${dataset(id)}/cache/invalidate`, cacheInvalidationDto, {
        method: "POST",
      }),
    versions: (id) =>
      callJson(fetchImpl, `${dataset(id)}/versions`, versionsList, { method: "GET" }),
    usages: (id) => callJson(fetchImpl, `${dataset(id)}/usages`, usagesList, { method: "GET" }),
    chain: (id) => callJson(fetchImpl, `${dataset(id)}/chain`, chainDto, { method: "GET" }),
  };
}

/** El avance de un refresco, como lo cuenta el servidor. */
export type SavedProgressDto = Omit<Extract<SavedEvent, { type: "progress" }>, "type">;

/**
 * Pide un refresco y lee su respuesta línea por línea. Lo que falla antes de empezar llega con su
 * código HTTP; lo que falla después, en la última línea. Quien llama los recibe iguales.
 */
async function readRefresh(
  fetchImpl: Fetch,
  url: string,
  input: SavedRefreshInput,
  options: {
    signal?: AbortSignal | undefined;
    onProgress?: ((progress: SavedProgressDto) => void) | undefined;
  },
): Promise<ApiResult<SavedDatasetDto>> {
  const { signal } = options;
  const lost = (): ApiFailure =>
    signal?.aborted
      ? { ok: false, status: 0, code: "conflict", reason: "cancelled" }
      : { ok: false, status: 0, code: "network", reason: null };
  let last: SavedEvent | null = null;
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) return failureOf(response.status, await response.json().catch(() => null));
    if (response.body === null) return lost();
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    for (;;) {
      const { done, value } = await reader.read();
      pending += value ?? "";
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const event = parseSavedEvent(line);
        if (event === null) continue;
        last = event;
        if (event.type === "progress")
          options.onProgress?.({ phase: event.phase, rows: event.rows });
      }
      if (done) break;
    }
  } catch {
    return lost();
  }
  if (last?.type === "done") return { ok: true, value: last.saved };
  if (last?.type === "error") return failureOf(200, { error: last.error });
  // La respuesta se cortó sin decir cómo terminó.
  return lost();
}

/** Cada cuánto se pregunta por una consulta larga. */
const JOB_POLL_MS = 1500;

/** Una consulta larga que falló, como si la ruta de ejecutar hubiera respondido con su error. */
function jobFailure(job: JobDto): ApiFailure {
  const details = job.error?.details;
  const reason = typeof details?.reason === "string" ? details.reason : null;
  const failure: ApiFailure = {
    ok: false,
    status: job.error?.code === "rate_limited" ? 429 : 424,
    code: job.error?.code ?? "unexpected_response",
    reason,
  };
  const run = runFailureDetails(details);
  if (run) failure.run = run;
  const confirm = readConfirmationAskOf(details);
  if (confirm) failure.confirm = confirm;
  return failure;
}

/** La dirección de un dataset en la interfaz. */
export function datasetPageHref(slug: string, datasetId: string): string {
  return workspaceHref(slug, `/datasets/${encodeURIComponent(datasetId)}`);
}
