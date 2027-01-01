/**
 * What the editor uses to talk to the dataset routes from the browser. Every response goes through
 * the `dataset-api` schema, and every failure comes back as a value (stable code and reason), never
 * as an exception: the screen reacts to the code, not to the server text.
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
  type DatasetProfile,
  type DatasetProfileInput,
  datasetProfileDto,
} from "./column-profile/profile";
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
import { type KeepInput, type KeptDto, keptDto } from "./dataset-table/looks-api";
import { workspaceHref } from "./nav";
import { type PublishImpactDto, publishImpactDto } from "./publish-impact";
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
  /** What the query engine tells extra about a rejection. Only if it told something. */
  run?: RunFailureDetails;
  /** The engine asks to confirm the read before running (`read_confirmation_required`). */
  confirm?: ReadConfirmationAsk;
  /**
   * The details of the rejection just as they arrived. Only if the caller asked for them
   * (`details`).
   */
  details?: unknown;
}

/**
 * What the engine says when it asks to confirm a read (ADR 0090): nothing ran. Whoever asks calls
 * again with `confirmRead: { bytesRead: estimatedBytesRead }`, what they accepted.
 */
export interface ReadConfirmationAsk {
  /**
   * What the source estimated. `null`: it reported no bytes, or they are not delivered
   * (`withheld`).
   */
  estimatedBytesRead: number | null;
  /** The connection threshold, in bytes. */
  confirmReadBytes: number;
  /**
   * Whoever asks has a row filter: the estimate is from before the filter and they are not told.
   */
  withheld: boolean;
}

const readConfirmationAsk = z.object({
  reason: z.literal("read_confirmation_required"),
  estimatedBytesRead: z.number().min(0).nullable(),
  confirmReadBytes: z.number().min(0),
  withheld: z.boolean(),
});

/**
 * What the engine asks to confirm, read from the details of a rejection; if it is not that,
 * nothing.
 */
export function readConfirmationAskOf(details: unknown): ReadConfirmationAsk | undefined {
  const parsed = readConfirmationAsk.safeParse(details);
  if (!parsed.success) return undefined;
  const { estimatedBytesRead, confirmReadBytes, withheld } = parsed.data;
  return { estimatedBytesRead, confirmReadBytes, withheld };
}

/**
 * What the query engine says about a rejection, to show it next to the reason (ADR 0030 and 0031).
 * It never brings parameter values: only where the problem is and which it is.
 */
export interface RunFailureDetails {
  /** `invalid_template`: each problem of the text, with its line and column. */
  template: { problem: TemplateProblemKey; line: number; column: number }[];
  /** `invalid_parameters`: which parameter and what is wrong with it. */
  parameters: { parameter: string; problem: ParameterProblemKey }[];
  /** `not_read_only`: what the read-only filter found. */
  readOnly: { problem: ReadOnlyProblemKey; word: string | null }[];
  /** A source error: its class. */
  errorClass: string | null;
  /** An engine limit that cut the run, and how much it was. */
  limit: { kind: "time" | "bytes_read"; max: number } | null;
  /** The original message of the source. It only reaches whoever can edit the query. */
  sourceMessage: string | null;
  /** What to do about the source error. It arrives together with its message. */
  help: SourceHelp | null;
  /**
   * If the source did not understand the query: the parameters that travelled with the type that
   * was declared, to tell whoever writes it what to declare. It only reaches whoever can edit it.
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
 * The problems the engine names, each with its text in `datasets.problems`. A code this interface
 * does not know (a newer engine) is shown as `unknown`, with its place.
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

/**
 * With which type a parameter travels to the source, each with its text in `datasets.problems.typed`.
 */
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

/** What is read from an engine rejection. What does not fit is left aside, without breaking. */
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

/** The engine details in a rejection, or `undefined` if it brings none. */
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
    // Whoever asked cut the request: it is not a network failure, it is what they asked.
    if (init.signal?.aborted)
      return { ok: false, status: 0, code: "conflict", reason: "cancelled" };
    return { ok: false, status: 0, code: "network", reason: null };
  }
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // Without a JSON body: the code comes from the HTTP status.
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

/** The rejection an error body brings, with whatever the engine told about it. */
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

/**
 * The keys of `datasets.errors` the interface knows how to say. The rest comes out as an unexpected
 * error.
 */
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
  // A saved dataset (ADR 0269): why it cannot be saved, refreshed or read.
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
  // One that reads from others (ADR 0275): its sources, and what it declares to summarize (ADR 0289
  // and 0307).
  "source_access_restricted",
  "source_missing",
  "source_not_saved",
  "source_copy_missing",
  "no_sources",
  "dataset_cycle",
  "chain_long_query",
  "references_with_connection",
  "summary_detail_missing",
  "summary_mismatch",
  // The reasons the query engine rejects a run with (ADR 0030 and 0031).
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
  // The connection is serving too many queries, and a long query that was interrupted.
  "rate_limited",
  // The person has too many queries running or waiting, or too many long queries pending (ADR
  // 0114): the reason rules over the code.
  "person_busy",
  "person_jobs_limit",
  "abandoned",
  // The engine asks to confirm a large read before running (ADR 0090).
  "read_confirmation_required",
  // A screen opened and nothing was kept of a source that charges for reading (ADR 0359).
  "nothing_kept",
  // A source error, by its class, and the engine limits.
  "source_error",
  "source_configuration",
  "source_authentication",
  "source_permission",
  "source_syntax",
  "source_limit_exceeded",
  "source_timeout",
  "source_unavailable",
  // A query over the store that names a table its connection does not have (ADR 0064).
  "table_not_in_connection",
  "limit_time",
  "limit_bytes_read",
  // Row and column data access (ADR 0032). The last one, of a long query whose saved result is no
  // longer delivered because the rule changed.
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
 * The message key of a failure: the reason if known; in a source error, the engine limit or the
 * class; if not, the code; if not, "unexpected".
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
 * The message key of a history error (ADR 0090): the reason if known; in a source error, the engine
 * limit or the class; if not, the code; if not, "unexpected".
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
    query?: string | undefined;
  }): Promise<ApiResult<DatasetSummaryDto>>;
  /** Those with a text in their name, their description or their query. */
  search(text: string, signal: AbortSignal): Promise<ApiResult<z.output<typeof datasetList>>>;
  load(datasetId: string): Promise<ApiResult<z.output<typeof editorDto>>>;
  /** What each of its columns brings (ADR 0371). */
  profile(
    datasetId: string,
    input: DatasetProfileInput,
    signal?: AbortSignal,
  ): Promise<ApiResult<DatasetProfile>>;
  saveDraft(
    datasetId: string,
    draft: { query: string; definition: DatasetDefinition; expectedRevision: number },
  ): Promise<ApiResult<DraftDto>>;
  /** The query written to bring only the rows that are looked at (ADR 0392). It saves nothing. */
  keepLooked(datasetId: string, input: KeepInput): Promise<ApiResult<KeptDto>>;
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
  /** Runs waiting for the answer. If `signal` fires, the query is cancelled in the source. */
  run(request: RunRequest, signal?: AbortSignal): Promise<ApiResult<RunResponseDto>>;
  /**
   * Runs through the queue, without the request limit: it asks for it, asks every so often and
   * returns the same as `run`. `onJob` receives the number as soon as it is accepted, to be able to
   * cancel it.
   */
  runInBackground(
    request: RunRequest,
    options?: {
      onJob?: (jobId: string) => void;
      pollMs?: number;
      /** Stop asking (for example, on leaving the editor). It does not cancel the query. */
      signal?: AbortSignal;
    },
  ): Promise<ApiResult<RunResponseDto>>;
  cancelJob(jobId: string): Promise<ApiResult<JobDto>>;
  /** The run history, with filters and by pages (ADR 0090). */
  runs(query: RunHistoryQuery): Promise<ApiResult<RunHistoryDto>>;
  /** What the source says the query would cost, without running it (ADR 0090). */
  estimate(
    request: Omit<RunRequest, "confirmRead">,
    signal?: AbortSignal,
  ): Promise<ApiResult<EstimateDto>>;
  /** The dataset cache policy and which one rules today (ADR 0041). */
  cacheSettings(datasetId: string): Promise<ApiResult<CacheSettingsDto>>;
  /** Chooses the dataset policy. `null` removes it and it inherits again. */
  setCachePolicy(
    datasetId: string,
    policy: CachePolicyDto | null,
  ): Promise<ApiResult<CacheSettingsDto>>;
  /** Turns on ("serve and refresh", with its cap in seconds) or off (`null`) the expired (ADR 0111). */
  setStale(datasetId: string, seconds: number | null): Promise<ApiResult<CacheSettingsDto>>;
  /** Turns the dataset prewarming on or off (ADR 0043). */
  setPrewarm(datasetId: string, enabled: boolean): Promise<ApiResult<CacheSettingsDto>>;
  /** How the dataset is saved and how its copy is (ADR 0269). */
  saved(datasetId: string): Promise<ApiResult<SavedDatasetDto>>;
  setSaved(datasetId: string, settings: SavedSettingsDto): Promise<ApiResult<SavedDatasetDto>>;
  /**
   * Refreshes the copy by hand. Cutting the signal cuts it on the server: the previous copy goes
   * on.
   */
  refreshSaved(
    datasetId: string,
    input: SavedRefreshInput,
    options?: {
      signal?: AbortSignal | undefined;
      onProgress?: ((progress: SavedProgressDto) => void) | undefined;
    },
  ): Promise<ApiResult<SavedDatasetDto>>;
  /** Invalidates what is saved of the dataset (ADR 0043). */
  invalidateCache(datasetId: string): Promise<ApiResult<CacheInvalidationDto>>;
  versions(datasetId: string): Promise<ApiResult<z.output<typeof versionsList>>>;
  /** What publishing a version, or the draft without one, would stop working (ADR 0358). */
  impact(datasetId: string, versionId?: string): Promise<ApiResult<PublishImpactDto>>;
  /** What uses the dataset (pages, agent). It serves to say what a schema change affects. */
  usages(datasetId: string): Promise<ApiResult<z.output<typeof usagesList>>>;
  /**
   * Which datasets it can read from, which it can summarize and what is refreshed with it (ADR
   * 0275).
   */
  chain(datasetId: string): Promise<ApiResult<z.output<typeof chainDto>>>;
}

const datasetList = z.array(datasetSummaryDto);
const versionsList = z.array(versionSummaryDto);
const usagesList = z.array(usageDto);

export function createDatasetClient(slug: string, fetchImpl: Fetch = fetch): DatasetClient {
  const base = `/api/w/${encodeURIComponent(slug)}`;
  const dataset = (id: string) => `${base}/datasets/${encodeURIComponent(id)}`;
  return {
    create: (input) =>
      callJson(fetchImpl, `${base}/datasets`, datasetSummaryDto, { method: "POST", body: input }),
    search: (text, signal) =>
      callJson(fetchImpl, `${base}/datasets?search=${encodeURIComponent(text)}`, datasetList, {
        method: "GET",
        signal,
      }),
    load: (id) => callJson(fetchImpl, dataset(id), editorDto, { method: "GET" }),
    profile: (id, body, signal) =>
      callJson(fetchImpl, `${dataset(id)}/profile`, datasetProfileDto, {
        method: "POST",
        body,
        signal,
      }),
    saveDraft: (id, body) =>
      callJson(fetchImpl, `${dataset(id)}/draft`, draftDto, { method: "PUT", body }),
    keepLooked: (id, body) =>
      callJson(fetchImpl, `${dataset(id)}/draft/keep`, keptDto, { method: "POST", body }),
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
      // Whoever asks left (left the editor): stops asking. The query goes on in the queue.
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
    impact: (id, versionId) =>
      callJson(
        fetchImpl,
        `${dataset(id)}/impact${versionId === undefined ? "" : `?version=${encodeURIComponent(versionId)}`}`,
        publishImpactDto,
        { method: "GET" },
      ),
    usages: (id) => callJson(fetchImpl, `${dataset(id)}/usages`, usagesList, { method: "GET" }),
    chain: (id) => callJson(fetchImpl, `${dataset(id)}/chain`, chainDto, { method: "GET" }),
  };
}

/** The progress of a refresh, as the server tells it. */
export type SavedProgressDto = Omit<Extract<SavedEvent, { type: "progress" }>, "type">;

/**
 * Asks for a refresh and reads its response line by line. What fails before starting arrives with
 * its HTTP code; what fails after, in the last line. The caller receives them the same.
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
  // The response was cut without saying how it ended.
  return lost();
}

/** How often a long query is asked about. */
const JOB_POLL_MS = 1500;

/** A long query that failed, as if the run route had answered with its error. */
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

/** The address of a dataset in the interface. */
export function datasetPageHref(slug: string, datasetId: string): string {
  return workspaceHref(slug, `/datasets/${encodeURIComponent(datasetId)}`);
}
