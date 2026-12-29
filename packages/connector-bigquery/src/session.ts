/**
 * The warehouse session. Each query is a job of the source with a name we choose before launching
 * it: that way it can be cut at any moment, also if the request that created it has not come back
 * yet.
 *
 * - Before running or launching, a dry run (`dryRun`) says what kind of statement it is and how
 *   many bytes it would read. Only a `SELECT` gets through, and nothing the dry run says goes over
 *   the byte cap: neither `execute` nor `start` launch such a job. The source does not open
 *   read-only sessions, but it is the one that classifies each statement: that is why the connector
 *   declares `read_only_session` (ADR 0066). What the dry run does not classify is rejected all the
 *   same. The credential is still the real guarantee.
 * - The byte cap also travels to the source (`maximumBytesBilled`): it rejects itself what would go
 *   over it, if the dry run fell short.
 * - Cancelling sends the cut with its own signal and its own deadline, and waits for the response.
 *   A cut the source does not accept is left in the log.
 * - A call whose signal is already cancelled does not reach the source.
 */
import { randomUUID } from "node:crypto";
import {
  type CallOptions,
  type Catalog,
  type CatalogResource,
  type CollectRequest,
  type ConnectorLog,
  type Estimate,
  type EstimateRequest,
  type ExecuteRequest,
  type ExecutionLimits,
  type IntrospectRequest,
  type JobState,
  type JobTicket,
  type ResultCursor,
  type Row,
  SourceError,
  type SourceStats,
  sourceErrorClass,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { type Api, asRecord, REQUEST_TIMEOUT_MS } from "./api";
import { sourceErrorOf } from "./errors";
import { columnOf, queryParameterOf, rowsOf, type SchemaField, schemaFieldsOf } from "./values";

const enc = encodeURIComponent;

/** The most requested per page from the source. */
const MAX_PAGE_ROWS = 10_000;
/** How long the source waits, per request, for a job to finish. */
const POLL_WAIT_MS = 10_000;
/** How long is waited, at least, between two questions about a job that keeps running. */
const MIN_POLL_GAP_MS = 100;
/** How long is waited for the source to confirm a cut. */
export const CANCEL_TIMEOUT_MS = 5000;
/** How many table records are requested at once when building the catalog. */
const CATALOG_CONCURRENCY = 8;
/** Tables are requested this many at a time per page. */
const CATALOG_PAGE = 1000;

// ── Helpers ────────────────────────────────────────────────────────────────────────────

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function numberOf(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/** `maximumBytesBilled` is a 64-bit integer written as text. */
function bytesCap(limits: ExecutionLimits): string | undefined {
  const cap = limits.maxBytesRead;
  if (cap === undefined || !Number.isFinite(cap) || cap < 0 || cap > 9e15) return undefined;
  return String(Math.floor(cap));
}

function closedSession(): AppError {
  return new AppError("internal", "The session is closed", { details: { reason: "closed" } });
}

// ── Jobs ───────────────────────────────────────────────────────────────────────────────

/** Which job a receipt refers to. It carries no secrets. */
interface JobRef {
  readonly jobId: string;
  readonly location: string | undefined;
}

/**
 * The jobs the product launches are named like this; a receipt with another name is someone else's.
 */
const JOB_PREFIX = "mixto_";
const JOB_ID = /^mixto_[A-Za-z0-9_]{1,100}$/;
/** A location of the source: `US`, `EU`, `europe-west1`... */
const LOCATION = /^[A-Za-z0-9-]{1,64}$/;

function ticketOf(ref: JobRef): JobTicket {
  return ref.location === undefined
    ? { jobId: ref.jobId }
    : { jobId: ref.jobId, location: ref.location };
}

function refOf(ticket: JobTicket): JobRef {
  const record = asRecord(ticket);
  const jobId = record?.jobId;
  const location = record?.location;
  if (typeof jobId !== "string" || !JOB_ID.test(jobId)) {
    throw new SourceError("configuration", "The job ticket is not valid");
  }
  if (location !== undefined && (typeof location !== "string" || !LOCATION.test(location))) {
    throw new SourceError("configuration", "The job ticket is not valid");
  }
  return { jobId, location };
}

/** What a dry run of the query says. */
export interface DryRun {
  readonly bytesRead: number | undefined;
  readonly statementType: string | undefined;
  /** Where the job would run, if the source says. */
  readonly location: string | undefined;
}

export interface BigQuerySession {
  introspect(request: IntrospectRequest, call: CallOptions): Promise<Catalog>;
  estimate(request: EstimateRequest, call: CallOptions): Promise<Estimate>;
  execute(request: ExecuteRequest, call: CallOptions): Promise<ResultCursor>;
  start(request: ExecuteRequest, call: CallOptions): Promise<JobTicket>;
  check(ticket: JobTicket, call: CallOptions): Promise<JobState>;
  collect(ticket: JobTicket, request: CollectRequest, call: CallOptions): Promise<ResultCursor>;
  stop(ticket: JobTicket, call: CallOptions): Promise<void>;
  close(): Promise<void>;
}

export function createBigQuerySession(api: Api, log: ConnectorLog): BigQuerySession {
  let closed = false;
  const assertOpen = () => {
    if (closed) throw closedSession();
  };
  const jobsPath = `projects/${enc(api.projectId)}/jobs`;

  function queryConfiguration(
    request: { readonly sql: string; readonly params: ExecuteRequest["params"] },
    limits: ExecutionLimits | undefined,
  ) {
    const cap = limits === undefined ? undefined : bytesCap(limits);
    return {
      query: request.sql,
      useLegacySql: false,
      ...(request.params.length === 0
        ? {}
        : {
            parameterMode: "POSITIONAL",
            queryParameters: request.params.map(queryParameterOf),
          }),
      ...(cap === undefined ? {} : { maximumBytesBilled: cap }),
    };
  }

  /**
   * The dry run: validates the query and says what kind it is and how much it would read, without
   * running anything.
   */
  async function dryRun(
    request: { readonly sql: string; readonly params: ExecuteRequest["params"] },
    signal: AbortSignal,
  ): Promise<DryRun> {
    const job = await api.call({
      method: "POST",
      path: jobsPath,
      kind: "query",
      signal,
      body: {
        configuration: { dryRun: true, query: queryConfiguration(request, undefined) },
        ...(api.location === undefined
          ? {}
          : { jobReference: { projectId: api.projectId, location: api.location } }),
      },
    });
    const statistics = asRecord(job.statistics);
    const query = asRecord(statistics?.query);
    const statementType = query?.statementType;
    const location = asRecord(job.jobReference)?.location;
    return {
      bytesRead: numberOf(query?.totalBytesProcessed ?? statistics?.totalBytesProcessed),
      statementType: typeof statementType === "string" ? statementType : undefined,
      location: typeof location === "string" && LOCATION.test(location) ? location : undefined,
    };
  }

  /**
   * Only a `SELECT` gets through. What does not say what it is, or is something else, is rejected.
   */
  function assertSelect(statementType: string | undefined): void {
    if (statementType === "SELECT") return;
    const told = statementType === undefined ? "unknown" : statementType.slice(0, 64);
    throw new SourceError("permission", "The session is read-only", {
      sourceMessage: api.scrubber.clean(`statement type: ${told}`),
    });
  }

  /**
   * What happens before launching a job: the dry run says what it is and how much it would read.
   * Only a `SELECT` that does not go over the byte cap goes on, so neither `execute` nor `start`
   * launch a job that goes over, whether or not the query went through the engine's estimate
   * before.
   */
  async function admit(request: ExecuteRequest, signal: AbortSignal): Promise<DryRun> {
    const dry = await dryRun(request, signal);
    assertSelect(dry.statementType);
    const cap = request.limits.maxBytesRead;
    if (cap !== undefined && dry.bytesRead !== undefined && dry.bytesRead > cap) {
      throw new SourceError("limit_exceeded", "The query would read more bytes than allowed", {
        sourceMessage: `estimated bytes: ${dry.bytesRead}, limit: ${cap}`,
      });
    }
    return dry;
  }

  /** Cuts the job with its own signal and deadline: the caller's is already cancelled. */
  async function cancelJob(ref: JobRef): Promise<void> {
    try {
      await api.call({
        method: "POST",
        path: `${jobsPath}/${enc(ref.jobId)}/cancel`,
        query: { location: ref.location ?? api.location },
        kind: "query",
        signal: AbortSignal.timeout(CANCEL_TIMEOUT_MS),
        timeoutMs: CANCEL_TIMEOUT_MS,
      });
    } catch (error) {
      // A job that does not exist (the request was cut before creating it) is not a problem.
      // Another failure does not change what is already being cancelled, but the job may keep
      // running until its deadline (`jobTimeoutMs`): it is left in the log, with the class and
      // without the message.
      if (error instanceof SourceError && error.errorClass === "syntax") return;
      log.warn("A job could not be stopped at the source", {
        jobId: ref.jobId,
        errorClass: sourceErrorClass(error) ?? "internal",
      });
    }
  }

  /**
   * Launches the job with the chosen name. Cancelling during the request cuts the job, and for that
   * it is necessary to know where it runs: the connection says so or, if not, the dry run.
   */
  async function insertJob(
    request: ExecuteRequest,
    signal: AbortSignal,
    location: string | undefined,
  ): Promise<JobRef> {
    const jobId = `${JOB_PREFIX}${randomUUID().replaceAll("-", "_")}`;
    const timeout = Math.ceil(request.limits.timeoutMs);
    try {
      const job = await api.call({
        method: "POST",
        path: jobsPath,
        kind: "query",
        signal,
        body: {
          configuration: {
            jobTimeoutMs: String(timeout > 0 ? timeout : 1),
            query: queryConfiguration(request, request.limits),
          },
          jobReference: {
            projectId: api.projectId,
            jobId,
            ...(location === undefined ? {} : { location }),
          },
        },
      });
      const told = asRecord(job.jobReference)?.location;
      return {
        jobId,
        location: typeof told === "string" && LOCATION.test(told) ? told : location,
      };
    } catch (error) {
      if (signal.aborted) await cancelJob({ jobId, location });
      throw error;
    }
  }

  interface Page {
    readonly fields: readonly SchemaField[];
    readonly rows: readonly Row[];
    readonly pageToken: string | undefined;
    readonly bytesRead: number | undefined;
    readonly location: string | undefined;
  }

  async function fetchPage(
    ref: JobRef,
    options: { pageToken?: string; pageSize: number; waitMs: number; signal: AbortSignal },
  ): Promise<(Page & { complete: boolean }) | { complete: false }> {
    const body = await api.call({
      method: "GET",
      path: `projects/${enc(api.projectId)}/queries/${enc(ref.jobId)}`,
      query: {
        location: ref.location,
        maxResults: String(options.pageSize),
        timeoutMs: String(options.waitMs),
        pageToken: options.pageToken,
        "formatOptions.useInt64Timestamp": "true",
      },
      kind: "query",
      signal: options.signal,
      timeoutMs: options.waitMs + REQUEST_TIMEOUT_MS,
    });
    if (body.jobComplete === false) return { complete: false };
    const fields = schemaFieldsOf(body.schema);
    const token = body.pageToken;
    const reference = asRecord(body.jobReference);
    const location = reference?.location;
    return {
      complete: true,
      fields,
      rows: rowsOf(fields, body.rows),
      pageToken: typeof token === "string" && token !== "" ? token : undefined,
      bytesRead: numberOf(body.totalBytesProcessed),
      location: typeof location === "string" ? location : ref.location,
    };
  }

  /** Waits for the job to finish and delivers its first page. Cancelling cuts the job. */
  async function firstPage(ref: JobRef, limits: ExecutionLimits, signal: AbortSignal) {
    const pageSize = Math.max(1, Math.min(limits.maxBatchRows, MAX_PAGE_ROWS));
    try {
      for (;;) {
        const started = Date.now();
        const page = await fetchPage(ref, { pageSize, waitMs: POLL_WAIT_MS, signal });
        if (page.complete) return page;
        const spent = Date.now() - started;
        if (spent < MIN_POLL_GAP_MS) await sleep(MIN_POLL_GAP_MS - spent, signal);
      }
    } catch (error) {
      if (signal.aborted) await cancelJob(ref);
      throw error;
    }
  }

  function cursorOf(
    ref: JobRef,
    first: Page,
    limits: ExecutionLimits,
    signal: AbortSignal,
  ): ResultCursor {
    const columns = first.fields.map(columnOf);
    const pageSize = Math.max(1, Math.min(limits.maxBatchRows, MAX_PAGE_ROWS));
    let buffer = first.rows;
    let position = 0;
    let pageToken = first.pageToken;
    let bytesRead = first.bytesRead;
    let delivered = 0;
    let finished = false;
    const stop = () => {
      finished = true;
      buffer = [];
    };
    return {
      columns,
      async next() {
        for (;;) {
          signal.throwIfAborted();
          if (finished || delivered >= limits.maxRows) {
            stop();
            return null;
          }
          if (position < buffer.length) {
            const take = Math.min(
              limits.maxBatchRows,
              limits.maxRows - delivered,
              buffer.length - position,
            );
            const batch = buffer.slice(position, position + take);
            position += take;
            delivered += take;
            return batch;
          }
          if (pageToken === undefined) {
            stop();
            return null;
          }
          const next = await fetchPage(
            { ...ref, location: first.location },
            {
              pageToken,
              pageSize,
              waitMs: POLL_WAIT_MS,
              signal,
            },
          );
          if (!next.complete) continue;
          buffer = next.rows;
          position = 0;
          pageToken = next.pageToken;
          bytesRead = next.bytesRead ?? bytesRead;
        }
      },
      stats(): SourceStats {
        return bytesRead === undefined ? {} : { bytesRead };
      },
      async close() {
        stop();
      },
    };
  }

  // ── Catalog ────────────────────────────────────────────────────────────────────────

  interface TableRef {
    readonly datasetId: string;
    readonly tableId: string;
    readonly type: string;
  }

  async function listAll(
    path: string,
    listKey: string,
    signal: AbortSignal,
    wanted: number,
    pick: (item: Readonly<Record<string, unknown>>) => boolean,
  ): Promise<Readonly<Record<string, unknown>>[]> {
    const out: Readonly<Record<string, unknown>>[] = [];
    let pageToken: string | undefined;
    do {
      const body = await api.call({
        method: "GET",
        path,
        query: { maxResults: String(CATALOG_PAGE), pageToken },
        kind: "catalog",
        signal,
      });
      const items = body[listKey];
      if (Array.isArray(items)) {
        for (const item of items as unknown[]) {
          const record = asRecord(item);
          if (record !== undefined && pick(record)) out.push(record);
        }
      }
      const token = body.nextPageToken;
      pageToken = typeof token === "string" && token !== "" ? token : undefined;
    } while (pageToken !== undefined && out.length < wanted);
    return out;
  }

  async function listTables(request: IntrospectRequest, signal: AbortSignal): Promise<TableRef[]> {
    const wanted = request.maxResources + 1;
    const datasets = await listAll(
      `projects/${enc(api.projectId)}/datasets`,
      "datasets",
      signal,
      Number.MAX_SAFE_INTEGER,
      () => true,
    );
    const tables: TableRef[] = [];
    for (const dataset of datasets) {
      const datasetId = asRecord(dataset.datasetReference)?.datasetId;
      if (typeof datasetId !== "string") continue;
      const items = await listAll(
        `projects/${enc(api.projectId)}/datasets/${enc(datasetId)}/tables`,
        "tables",
        signal,
        wanted - tables.length,
        () => true,
      );
      for (const item of items) {
        const tableId = asRecord(item.tableReference)?.tableId;
        if (typeof tableId !== "string") continue;
        tables.push({
          datasetId,
          tableId,
          type: typeof item.type === "string" ? item.type : "TABLE",
        });
      }
      if (tables.length >= wanted) break;
    }
    return tables;
  }

  function kindOf(type: string): CatalogResource["kind"] {
    if (type === "TABLE") return "table";
    if (type === "VIEW" || type === "MATERIALIZED_VIEW") return "view";
    return "other";
  }

  async function describeTable(
    table: TableRef,
    signal: AbortSignal,
  ): Promise<CatalogResource | null> {
    try {
      const body = await api.call({
        method: "GET",
        path: `projects/${enc(api.projectId)}/datasets/${enc(table.datasetId)}/tables/${enc(table.tableId)}`,
        kind: "catalog",
        signal,
      });
      const rows = numberOf(body.numRows);
      const description = body.description;
      return {
        path: [table.datasetId, table.tableId],
        kind: kindOf(table.type),
        columns: schemaFieldsOf(body.schema).map(columnOf),
        ...(typeof description === "string" && description !== "" ? { description } : {}),
        ...(rows === undefined ? {} : { rowCount: rows }),
      };
    } catch (error) {
      // A table the credential cannot read is not listed, as in every source.
      if (error instanceof SourceError && error.errorClass === "permission") return null;
      throw error;
    }
  }

  return {
    async introspect(request, call) {
      assertOpen();
      call.signal.throwIfAborted();
      const tables = await listTables(request, call.signal);
      const truncated = tables.length > request.maxResources;
      const kept = tables.slice(0, request.maxResources);
      const resources: (CatalogResource | null)[] = new Array<CatalogResource | null>(
        kept.length,
      ).fill(null);
      let cursor = 0;
      const worker = async () => {
        for (let index = cursor++; index < kept.length; index = cursor++) {
          const table = kept[index];
          if (table !== undefined) resources[index] = await describeTable(table, call.signal);
        }
      };
      await Promise.all(Array.from({ length: Math.min(CATALOG_CONCURRENCY, kept.length) }, worker));
      return {
        resources: resources.filter((resource): resource is CatalogResource => resource !== null),
        truncated,
      };
    },

    async estimate(request, call) {
      assertOpen();
      call.signal.throwIfAborted();
      const result = await dryRun(request, call.signal);
      return result.bytesRead === undefined ? {} : { bytesRead: result.bytesRead };
    },

    async execute(request, call) {
      assertOpen();
      call.signal.throwIfAborted();
      const dry = await admit(request, call.signal);
      const ref = await insertJob(request, call.signal, api.location ?? dry.location);
      const first = await firstPage(ref, request.limits, call.signal);
      return cursorOf(ref, first, request.limits, call.signal);
    },

    async start(request, call) {
      assertOpen();
      call.signal.throwIfAborted();
      const dry = await admit(request, call.signal);
      return ticketOf(await insertJob(request, call.signal, api.location ?? dry.location));
    },

    async check(ticket, call) {
      assertOpen();
      call.signal.throwIfAborted();
      const ref = refOf(ticket);
      const job = await api.call({
        method: "GET",
        path: `${jobsPath}/${enc(ref.jobId)}`,
        query: { location: ref.location },
        kind: "query",
        signal: call.signal,
      });
      const status = asRecord(job.status);
      if (status?.state !== "DONE") return "running";
      const failure = asRecord(status.errorResult);
      if (failure !== undefined) {
        throw sourceErrorOf(
          {
            status: 400,
            reason: typeof failure.reason === "string" ? failure.reason : "",
            message: typeof failure.message === "string" ? failure.message : "",
          },
          "query",
          api.scrubber.clean,
        );
      }
      return "done";
    },

    async collect(ticket, request, call) {
      assertOpen();
      call.signal.throwIfAborted();
      const ref = refOf(ticket);
      const first = await firstPage(ref, request.limits, call.signal);
      return cursorOf(ref, first, request.limits, call.signal);
    },

    async stop(ticket, call) {
      assertOpen();
      call.signal.throwIfAborted();
      const ref = refOf(ticket);
      try {
        await api.call({
          method: "POST",
          path: `${jobsPath}/${enc(ref.jobId)}/cancel`,
          query: { location: ref.location },
          kind: "query",
          signal: call.signal,
        });
      } catch (error) {
        // Stopping a job that no longer exists is not an error.
        if (error instanceof SourceError && error.errorClass === "syntax") return;
        throw error;
      }
    },

    async close() {
      closed = true;
    },
  };
}
