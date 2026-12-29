/**
 * Upload a file and load it, from the browser. The screens use the same routes as any other client
 * (the agent included): this module only calls them and translates what they answer into something
 * that is shown.
 *
 * A file is uploaded in chunks (each in its own request) to be able to show real progress, not go
 * past what a request admits and not hold the whole file in memory.
 */
import { type LoadEvent, parseLoadEvent } from "./file-api";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ── Problems ──────────────────────────────────────────────────────────────────────────

/** What the screen tells the person: a `files.errors` key and its data. */
export interface FileProblem {
  key: string;
  values: Record<string, string | number>;
  /**
   * The detail of the source (which row and which column), for whoever administers the connection.
   */
  detail?: string;
  /**
   * The table that already has the chosen name (`table_exists`): with its id the screen offers to
   * replace it, and the load is repeated saying which one it replaces.
   */
  tableId?: string;
}

const OTHER: FileProblem = { key: "unexpected", values: {} };

function sourceKey(errorClass: string): string {
  return ["configuration", "limit_exceeded", "timeout", "unavailable"].includes(errorClass)
    ? `source.${errorClass}`
    : "source.other";
}

/** Translates the API error body (`{ error: { code, details } }`) into a problem. */
export function fileProblemOf(
  body: unknown,
  context: { maxRows?: number; maxBytes?: number; formatSize?: (bytes: number) => string } = {},
): FileProblem {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  if (!error) return OTHER;
  const details = isRecord(error.details) ? error.details : {};
  const reason = typeof details.reason === "string" ? details.reason : null;
  const size = (bytes: unknown) => {
    const value = typeof bytes === "number" ? bytes : (context.maxBytes ?? 0);
    return context.formatSize ? context.formatSize(value) : String(value);
  };
  switch (error.code) {
    case "forbidden":
      // Administers the connection, but there are protected rows they do not see: it is another
      // message.
      return { key: reason === "data_access_restricted" ? reason : "forbidden", values: {} };
    case "not_found":
      return { key: "notFound", values: {} };
    case "unauthenticated":
      return { key: "unauthenticated", values: {} };
    case "conflict":
      if (reason === "table_taken" || reason === "loading" || reason === "upload_incomplete") {
        return { key: reason, values: {} };
      }
      // The name already belongs to a loaded table of this connection: it is not replaced without
      // saying it.
      if (reason === "table_exists") {
        return {
          key: "table_exists",
          values: {},
          ...(typeof details.tableId === "string" ? { tableId: details.tableId } : {}),
        };
      }
      return OTHER;
    case "validation_failed": {
      if (reason === "file_too_large") {
        return { key: "file_too_large", values: { size: size(details.maxBytes) } };
      }
      if (reason === "unsupported_extension") {
        const list = Array.isArray(details.extensions)
          ? details.extensions.map((extension) => `.${String(extension)}`).join(", ")
          : "";
        return { key: "unsupported_extension", values: { extensions: list } };
      }
      if (reason === "parts_missing" || reason === "invalid_part") {
        return { key: "parts_missing", values: {} };
      }
      if (reason === "not_text") return { key: "not_text", values: {} };
      if (reason === "invalid_columns") return { key: "invalid_columns", values: {} };
      const problems = Array.isArray(details.problems) ? details.problems : [];
      const first = problems.find(isRecord);
      if (first?.field === "table") {
        const key =
          first.problem === "reserved_name" ? "reserved_table_name" : "invalid_table_name";
        return { key, values: {} };
      }
      if (first?.field === "name") return { key: "invalid_file_name", values: {} };
      return OTHER;
    }
    case "source_error": {
      const errorClass = typeof details.errorClass === "string" ? details.errorClass : "other";
      const problem = sourceProblem(errorClass, context.maxRows);
      // The preview also sends what the connector said: where the failure is.
      const source = isRecord(body) && isRecord(body.source) ? body.source : null;
      return typeof source?.sourceMessage === "string"
        ? { ...problem, detail: source.sourceMessage }
        : problem;
    }
    default:
      return OTHER;
  }
}

function sourceProblem(errorClass: string, maxRows: number | undefined): FileProblem {
  if (errorClass === "limit_exceeded" && maxRows !== undefined) {
    return { key: "limit_exceeded", values: { max: maxRows } };
  }
  return { key: sourceKey(errorClass), values: {} };
}

/** The problem of a load that ended with an error (the last line of the response). */
export function loadProblemOf(
  event: Extract<LoadEvent, { type: "error" }>,
  context: { maxRows?: number } = {},
): FileProblem {
  const { source } = event;
  if (source) {
    const problem = sourceProblem(source.errorClass, context.maxRows);
    return source.sourceMessage ? { ...problem, detail: source.sourceMessage } : problem;
  }
  return fileProblemOf({ error: event.error }, context);
}

// ── Ask the API ─────────────────────────────────────────────────────────────────────

type Sent = { ok: true; body: unknown } | { ok: false; aborted: boolean; body: unknown };

/**
 * Asks an API route and returns the body as is, also that of an error: from it come the reason and
 * the data that explain the problem. It never throws.
 */
export async function sendJson(
  url: string,
  method: "GET" | "POST" | "DELETE",
  body: unknown,
  signal?: AbortSignal,
): Promise<Sent> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    return {
      ok: false,
      aborted: error instanceof DOMException && error.name === "AbortError",
      body: null,
    };
  }
  let parsed: unknown = null;
  try {
    const text = await response.text();
    parsed = text === "" ? null : JSON.parse(text);
  } catch {
    parsed = null;
  }
  return response.ok ? { ok: true, body: parsed } : { ok: false, aborted: false, body: parsed };
}

// ── Upload ──────────────────────────────────────────────────────────────────────────────

export interface UploadInfo {
  id: string;
  fileName: string;
  size: number;
  status: "uploading" | "stored";
  partSize: number;
  partCount: number;
}

export type UploadOutcome =
  | { ok: true; upload: UploadInfo }
  | { ok: false; aborted: boolean; problem: FileProblem };

function uploadOf(body: unknown): UploadInfo | null {
  const upload = isRecord(body) && isRecord(body.upload) ? body.upload : null;
  if (
    !upload ||
    typeof upload.id !== "string" ||
    typeof upload.fileName !== "string" ||
    typeof upload.size !== "number" ||
    typeof upload.partSize !== "number" ||
    typeof upload.partCount !== "number" ||
    (upload.status !== "uploading" && upload.status !== "stored")
  ) {
    return null;
  }
  return {
    id: upload.id,
    fileName: upload.fileName,
    size: upload.size,
    status: upload.status,
    partSize: upload.partSize,
    partCount: upload.partCount,
  };
}

/** Sends a chunk and counts the bytes going out. It does not throw: it returns how it ended. */
function sendPart(
  url: string,
  blob: Blob,
  onBytes: (sent: number) => void,
  signal: AbortSignal,
): Promise<{ ok: true } | { ok: false; aborted: boolean; body: unknown }> {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    const onAbort = () => request.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    const done = (result: { ok: true } | { ok: false; aborted: boolean; body: unknown }) => {
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    request.open("PUT", url);
    request.setRequestHeader("content-type", "application/octet-stream");
    request.upload.onprogress = (event) => onBytes(event.loaded);
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) return done({ ok: true });
      let body: unknown = null;
      try {
        body = request.responseText === "" ? null : JSON.parse(request.responseText);
      } catch {
        body = null;
      }
      done({ ok: false, aborted: false, body });
    };
    request.onerror = () => done({ ok: false, aborted: false, body: null });
    request.onabort = () => done({ ok: false, aborted: true, body: null });
    if (signal.aborted) return done({ ok: false, aborted: true, body: null });
    request.send(blob);
  });
}

/**
 * Uploads a file: announces it, sends each chunk and closes the upload. `onProgress` receives the
 * bytes that have already gone out and the total. If cancelled, what was uploaded up to there stays
 * on the server and is cleaned up by itself the next day.
 */
export async function uploadFile(options: {
  /** `/api/w/<workspace>/connections/<id>/files` */
  base: string;
  file: File;
  signal: AbortSignal;
  onProgress: (sent: number, total: number) => void;
  /** To write sizes in the screen language. */
  formatSize?: (bytes: number) => string;
}): Promise<UploadOutcome> {
  const { base, file, signal } = options;
  const context = options.formatSize ? { formatSize: options.formatSize } : {};
  const started = await sendJson(base, "POST", { name: file.name, size: file.size }, signal);
  if (!started.ok) {
    return {
      ok: false,
      aborted: started.aborted,
      problem: started.aborted ? OTHER : fileProblemOf(started.body, context),
    };
  }
  const announced = uploadOf(started.body);
  if (!announced) return { ok: false, aborted: false, problem: OTHER };

  let sent = 0;
  for (let index = 0; index < announced.partCount; index += 1) {
    const from = index * announced.partSize;
    const blob = file.slice(from, Math.min(file.size, from + announced.partSize));
    const result = await sendPart(
      `${base}/${encodeURIComponent(announced.id)}/parts/${index}`,
      blob,
      (bytes) => options.onProgress(Math.min(file.size, sent + bytes), file.size),
      signal,
    );
    if (!result.ok) {
      return {
        ok: false,
        aborted: result.aborted,
        problem: result.aborted ? OTHER : fileProblemOf(result.body, context),
      };
    }
    sent += blob.size;
    options.onProgress(Math.min(file.size, sent), file.size);
  }

  const closed = await sendJson(
    `${base}/${encodeURIComponent(announced.id)}/complete`,
    "POST",
    undefined,
    signal,
  );
  if (!closed.ok) {
    return {
      ok: false,
      aborted: closed.aborted,
      problem: closed.aborted ? OTHER : fileProblemOf(closed.body, context),
    };
  }
  const stored = uploadOf(closed.body);
  return stored ? { ok: true, upload: stored } : { ok: false, aborted: false, problem: OTHER };
}

// ── Load ─────────────────────────────────────────────────────────────────────────────

/**
 * Asks for the load and hands out the progress as it arrives. It ends with the last line: `done`
 * with the table, or `error`. If the route answers an error before starting (permission, name), it
 * comes out as `error` too.
 */
export async function runLoad(options: {
  url: string;
  /** Without a body (refreshing a table that already knows where it comes from) nothing is sent. */
  body?: {
    table?: string;
    options?: Record<string, string | number | boolean>;
    typeOverrides?: Record<string, string>;
    /** The id of the table this load replaces, if the person said so. */
    replaces?: string;
  };
  signal: AbortSignal;
  onEvent: (event: LoadEvent) => void;
  context?: { maxRows?: number; maxBytes?: number; formatSize?: (bytes: number) => string };
  /**
   * How what goes wrong is translated into what is shown. By default, that of a file; loading a
   * resource brings its own (ADR 0091).
   */
  problems?: {
    ofBody: (body: unknown, context: { maxRows?: number }) => FileProblem;
    ofEvent: (
      event: Extract<LoadEvent, { type: "error" }>,
      context: { maxRows?: number },
    ) => FileProblem;
  };
}): Promise<{ ok: true; table: unknown } | { ok: false; aborted: boolean; problem: FileProblem }> {
  const ofBody = options.problems?.ofBody ?? fileProblemOf;
  const ofEvent = options.problems?.ofEvent ?? loadProblemOf;
  let response: Response;
  try {
    response = await fetch(options.url, {
      method: "POST",
      ...(options.body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(options.body) }),
      signal: options.signal,
    });
  } catch (error) {
    const aborted = error instanceof DOMException && error.name === "AbortError";
    return { ok: false, aborted, problem: { key: "network", values: {} } };
  }
  if (!response.ok || response.body === null) {
    let body: unknown = null;
    try {
      body = JSON.parse(await response.text());
    } catch {
      body = null;
    }
    return { ok: false, aborted: false, problem: ofBody(body, options.context ?? {}) };
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let last: LoadEvent | null = null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value !== undefined) pending += value;
      let newline = pending.indexOf("\n");
      while (newline !== -1) {
        const event = parseLoadEvent(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        newline = pending.indexOf("\n");
        if (event === null) continue;
        last = event;
        options.onEvent(event);
      }
      if (done) break;
    }
  } catch (error) {
    const aborted = error instanceof DOMException && error.name === "AbortError";
    return { ok: false, aborted, problem: { key: "network", values: {} } };
  }
  if (last?.type === "done") return { ok: true, table: last.table };
  if (last?.type === "error") {
    return { ok: false, aborted: false, problem: ofEvent(last, options.context ?? {}) };
  }
  // The response was cut without saying how it ended.
  return { ok: false, aborted: false, problem: { key: "network", values: {} } };
}
