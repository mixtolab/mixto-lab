/**
 * Talking to the service: requesting an address through the context's network gateway, waiting when
 * the service asks to go slower, reading the body with a cap and translating each failure into one
 * of the seven classes.
 *
 * Rules:
 * - Every request goes out through `context.network.fetch`, which checks the destination of each
 *   hop. No other path to the network is opened here.
 * - A redirect is followed only within the service's origin. The service does not choose another
 *   server: neither an internal one the installation lets be reached, nor a metadata one, nor the
 *   same one over `http` when the connection asks for encryption. That way the credential does not
 *   leave that origin either.
 * - An error message is fixed: it carries neither the path, the parameters nor anything the service
 *   answered. The source message carries the status and the path the person wrote (never an address
 *   the service gave), and never the response body or the credential.
 * - A cancelled request ends with the reason of whoever cancelled, also while waiting.
 * - Each `unavailable` failure on requesting or reading leaves a line in the log with what is known
 *   underneath: the stage and the error code or the HTTP status. Nothing else: no server bytes, no
 *   addresses, no whole error (ADR 0145).
 */
import {
  ByteCollector,
  type ConnectorLog,
  type ConnectorNetwork,
  SourceError,
  type SourceErrorClass,
  sourceErrorClass,
  toSourceErrorData,
} from "@mixto/connectors";
import type { ApiSettings } from "./settings";

/** Cap of what is read from a single response. A larger page is an error, not a cut. */
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** How many times a page is requested again when the service asks to wait. */
export const MAX_RETRIES = 3;
/** The most waited for one request. If the service asks for more, the read stops. */
export const MAX_RETRY_WAIT_MS = 10_000;
/** How many redirects in a row are followed within the service. */
export const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const USER_AGENT = "mixto-connector-api/1.0";

export type ServiceMethod = "GET" | "OPTIONS";

export interface Service {
  readonly settings: ApiSettings;
  readonly network: ConnectorNetwork;
  readonly log: ConnectorLog;
}

/** Where an `unavailable` failure appeared. */
export type UnavailableStage = "request" | "redirect" | "status" | "body";

/** The only thing of the underlying failure that is kept. */
export interface Underlying {
  readonly code?: string;
  readonly status?: number;
}

export function noteUnavailable(
  log: ConnectorLog,
  stage: UnavailableStage,
  underlying: Underlying,
): void {
  log.warn("The service was unavailable", { stage, ...underlying });
}

/** The shape of an error code (`ECONNRESET`, `HPE_INVALID_STATUS`, `ABORT_ERR`). */
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
/** How many chained causes are looked at, counting the error itself. */
const MAX_CAUSES = 5;

/**
 * The underlying code of an error: that of the deepest cause that brings one. Only something shaped
 * like a code comes out, so a text coming from the server does not get through.
 */
export function underlyingCode(error: unknown): string | undefined {
  let found: string | undefined;
  let current = error;
  for (let depth = 0; depth < MAX_CAUSES; depth += 1) {
    if (current === null || typeof current !== "object") break;
    const code: unknown = "code" in current ? current.code : undefined;
    // `source_error` is the code of `SourceError`, and does not match the shape: it is lowercase.
    if (typeof code === "string" && ERROR_CODE.test(code)) found = code;
    current = "cause" in current ? current.cause : undefined;
  }
  return found;
}

/**
 * What is known of an `unavailable` failure of the network gateway. It almost always brings as
 * cause the error with its code. When it does not keep the cause (a response that could not be read
 * has the server bytes stuck to it) or there is none (an impossible status), its source message
 * starts with the code (`HPE_... server`) or with the status (`status 600 from server`). Only that
 * is taken from that message.
 */
function underlyingOfRequest(error: unknown): Underlying {
  const code = underlyingCode(error);
  if (code !== undefined) return { code };
  const message = toSourceErrorData(error)?.sourceMessage ?? "";
  const status = /^status (\d{1,3}) /.exec(message)?.[1];
  if (status !== undefined) return { status: Number(status) };
  const first = /^((?:HPE|E)[A-Z0-9_]{1,60}) /.exec(message)?.[1];
  return first === undefined ? {} : { code: first };
}

function headersOf(settings: ApiSettings): Headers {
  const headers = new Headers({ accept: "application/json", "user-agent": USER_AGENT });
  if (settings.credential) headers.set(settings.credential.name, settings.credential.value);
  return headers;
}

/** Waits without going past cancellation: on being cancelled, it fails with the reason. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Waits for something that cannot be cancelled (asking for a name), but not beyond cancellation: on
 * being cancelled, it fails with the reason and what arrives later is discarded.
 */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    work.catch(() => undefined);
  }
}

/** How long the service asks to wait, in milliseconds, or `null` if it does not say. */
export function retryAfterMs(headers: Headers, now = Date.now()): number | null {
  const value = headers.get("retry-after")?.trim();
  if (value === undefined || value === "") return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // What it brought no longer matters.
  }
}

/**
 * The service asks to go slower: a 429, or a 503 with `Retry-After`. A single rule for both: `send`
 * decides with it whether to wait and `errorForStatus` whether the error is `limit_exceeded`. A 503
 * without `Retry-After` is an outage, not a request to wait.
 */
export function isThrottled(status: number, headers: Headers): boolean {
  if (status === 429) return true;
  return status === 503 && headers.has("retry-after");
}

/**
 * Requests an address of the service and follows its redirects, one at a time and only within the
 * service's origin. Each hop goes through the network gateway again, which checks its destination.
 */
async function fetchWithin(
  service: Service,
  url: URL,
  method: ServiceMethod,
  signal: AbortSignal,
): Promise<Response> {
  const { base } = service.settings;
  let current = url;
  for (let hop = 0; ; hop += 1) {
    let response: Response;
    try {
      response = await service.network.fetch(current, {
        method,
        headers: headersOf(service.settings),
        redirect: "manual",
        signal,
      });
    } catch (error) {
      // The error goes on as is: it already brings its class and its message. Here it is only
      // noted.
      if (!signal.aborted && sourceErrorClass(error) === "unavailable") {
        noteUnavailable(service.log, "request", underlyingOfRequest(error));
      }
      throw error;
    }
    const location = response.headers.get("location");
    if (!REDIRECT_STATUSES.has(response.status) || location === null) return response;
    await discard(response);
    if (hop >= MAX_REDIRECTS) {
      noteUnavailable(service.log, "redirect", { status: response.status });
      throw new SourceError("unavailable", "The service redirected too many times", {
        sourceMessage: `HTTP ${response.status} after ${MAX_REDIRECTS} redirections`,
      });
    }
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new SourceError(
        "configuration",
        "The service redirected to an address that is not valid",
      );
    }
    // The address is not named: it may carry a credential.
    if (next.origin !== base.origin) {
      throw new SourceError("configuration", "The service redirected to another server");
    }
    current = next;
  }
}

/**
 * Requests an address. If the service asks to go slower (429, or 503 with `Retry-After`) it waits
 * what it says, up to three times and never more than ten seconds each time, and requests again. If
 * it keeps asking, or asks to wait longer than allowed, it returns that response so that the caller
 * translates it into `limit_exceeded`.
 *
 * It returns the response without looking at its status, with the body unread: the caller reads it
 * or discards it with `discardBody`.
 */
export async function send(
  service: Service,
  url: URL,
  method: ServiceMethod,
  signal: AbortSignal,
): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    signal.throwIfAborted();
    const response = await fetchWithin(service, url, method, signal);
    if (!isThrottled(response.status, response.headers) || attempt >= MAX_RETRIES) return response;
    const asked = retryAfterMs(response.headers) ?? 1000 * (attempt + 1);
    if (asked > MAX_RETRY_WAIT_MS) return response;
    await discard(response);
    await pause(asked, signal);
  }
}

export const discardBody = discard;

/**
 * The error that corresponds to a status that is not a success one. `what` says what was requested
 * with what the person wrote (the resource path or the test one): an address the service gave may
 * carry a signature or a key in the path, and is not repeated. The headers are needed to tell a 503
 * that asks to wait (`Retry-After`, `limit_exceeded`) from an outage (`unavailable`).
 */
export function errorForStatus(
  status: number,
  headers: Headers,
  method: ServiceMethod,
  what: string,
): SourceError {
  const sourceMessage = `HTTP ${status} on ${method} ${what}`;
  const make = (errorClass: SourceErrorClass, message: string) =>
    new SourceError(errorClass, message, { sourceMessage });
  if (status === 401) return make("authentication", "The service rejected the credential");
  if (status === 403) return make("permission", "The credential is not allowed to read this");
  if (status === 404 || status === 410) {
    return make("configuration", "The service does not have what was asked for");
  }
  if (status === 408 || status === 504) {
    return make("timeout", "The service did not answer in time");
  }
  if (isThrottled(status, headers)) {
    return make("limit_exceeded", "The service is limiting the number of requests");
  }
  if (status >= 500) return make("unavailable", "The service failed to answer");
  if (status >= 300 && status < 400) {
    return make("configuration", "The service answered with a redirection it did not explain");
  }
  return make("configuration", "The service rejected the request");
}

/** `errorForStatus` for a response of the service: if it is `unavailable`, it notes its status. */
export function statusError(
  service: Service,
  response: Response,
  method: ServiceMethod,
  what: string,
): SourceError {
  const error = errorForStatus(response.status, response.headers, method, what);
  if (error.errorClass === "unavailable") {
    noteUnavailable(service.log, "status", { status: response.status });
  }
  return error;
}

export interface Body {
  readonly text: string;
  readonly bytes: number;
}

/**
 * The error of a body that goes over its cap. The reader may give their own (that of the budget).
 */
export type OverLimit = (maxBytes: number) => SourceError;

const answerOverLimit: OverLimit = (maxBytes) =>
  new SourceError("limit_exceeded", "The answer is bigger than the limit", {
    sourceMessage: `the answer went over ${maxBytes} bytes`,
  });

/**
 * Reads the whole body, without going over `maxBytes`. A larger body is not cut halfway: it is an error,
 * because cut JSON cannot be read.
 *
 * The cap counts two things. What travels over the network: if `Content-Length` announces more than the cap,
 * it is discarded without reading anything, whether the body comes encoded or not. And what `response.body`
 * delivers, chunk by chunk, which if the network gateway decompressed would be what comes out of
 * decompressing (what takes up memory; each chunk is copied on arriving, see `ByteCollector`): it is cut at
 * the first chunk that goes over the cap, so at most `maxBytes` plus that chunk are read and the rest is not
 * asked for.
 *
 * Both comparisons ask whether it fits (`<= maxBytes`) and cut if the answer is not yes: with a cap that is
 * not a number no comparison is true, and asking whether it went over (`> maxBytes`) the whole body would be
 * read, without a cap.
 *
 * If the read fails for something else, the error is `unavailable` and its source message says only the
 * underlying code, which `onCut` also receives for the log.
 */
export async function readBody(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
  overLimit: OverLimit = answerOverLimit,
  onCut: (underlying: Underlying) => void = () => {},
): Promise<Body> {
  const header = response.headers.get("content-length");
  const declared = header === null || header.trim() === "" ? Number.NaN : Number(header);
  if (Number.isFinite(declared) && !(declared <= maxBytes)) {
    await discard(response);
    throw overLimit(maxBytes);
  }
  const reader = response.body?.getReader();
  if (!reader) return { text: "", bytes: 0 };
  const collected = new ByteCollector(maxBytes);
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!collected.add(value)) throw overLimit(maxBytes);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (signal.aborted) throw signal.reason;
    if (error instanceof SourceError) throw error;
    const code = underlyingCode(error);
    onCut(code === undefined ? {} : { code });
    throw new SourceError("unavailable", "The service cut the answer short", {
      sourceMessage: `the answer could not be read (${code ?? "no error code"})`,
    });
  }
  return { text: new TextDecoder("utf-8").decode(collected.bytes()), bytes: collected.size };
}
