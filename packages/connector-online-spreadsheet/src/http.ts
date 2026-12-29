/**
 * Talking to a provider over HTTP: requesting through the context's network gateway, waiting when
 * the provider asks to go slower, reading the body with a cap and carrying each status to one of
 * the seven error classes.
 *
 * Rules:
 * - Every request goes out through `network.fetch`, which checks the destination. There is no other
 *   path here.
 * - A redirect is not followed: the credential travels in each request and the provider does not
 *   choose which other server it goes to.
 * - An error message is fixed, in English, and carries nothing of the provider's response or of the
 *   request. What does go in `sourceMessage` is the status and what was being requested, never an
 *   address or the body.
 * - A cancelled request ends with the reason of whoever cancelled.
 */
import {
  ByteCollector,
  type ConnectorNetwork,
  SourceError,
  type SourceErrorClass,
} from "@mixto/connectors";

/** Cap of what is read from a response. A larger sheet is an error, not a cut. */
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** How many times it is requested again when the provider asks to wait. */
export const MAX_RETRIES = 3;
/** The most waited for one request. If the provider asks for more, that response is returned. */
export const MAX_RETRY_WAIT_MS = 10_000;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const USER_AGENT = "mixto-connector-online-spreadsheet/1.0";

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
 * Waits for something that cannot be cancelled (the network gateway does not receive the signal
 * when checking a destination), but not beyond cancellation: on being cancelled it stops waiting,
 * with the reason, and what arrives later is discarded.
 */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    signal.throwIfAborted();
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    work.catch(() => undefined);
  }
}

/** How long the provider asks to wait, in milliseconds, or `null` if it does not say. */
export function retryAfterMs(headers: Headers, now = Date.now()): number | null {
  const value = headers.get("retry-after")?.trim();
  if (value === undefined || value === "") return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

/** Releases the body of a response that no longer matters. */
export async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // What it brought no longer matters.
  }
}

/** A 429, or a 503 with `Retry-After`: the provider asks to go slower. */
export function isThrottled(status: number, headers: Headers): boolean {
  return status === 429 || (status === 503 && headers.has("retry-after"));
}

/**
 * Makes a request. If the provider asks to go slower it waits what it says, up to three times and
 * never more than ten seconds each, and requests again. It returns the response without looking at
 * its status and with the body unread: the caller reads it or discards it with `discardBody`.
 */
export async function request(
  network: ConnectorNetwork,
  url: URL,
  init: {
    readonly method: "GET" | "POST";
    readonly headers: Record<string, string>;
    body?: string;
  },
  signal: AbortSignal,
): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    signal.throwIfAborted();
    let response: Response;
    try {
      response = await network.fetch(url, {
        method: init.method,
        headers: { "user-agent": USER_AGENT, ...init.headers },
        ...(init.body === undefined ? {} : { body: init.body }),
        redirect: "manual",
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof SourceError) throw error;
      // The error of `fetch` may repeat the address or what was sent: it is not stored.
      throw new SourceError("unavailable", "The service could not be reached");
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      await discardBody(response);
      throw new SourceError("configuration", "The service answered with a redirection", {
        sourceMessage: `HTTP ${response.status}: redirections are not followed`,
      });
    }
    if (!isThrottled(response.status, response.headers) || attempt >= MAX_RETRIES) return response;
    const asked = retryAfterMs(response.headers) ?? 1000 * (attempt + 1);
    if (asked > MAX_RETRY_WAIT_MS) return response;
    await discardBody(response);
    await pause(asked, signal);
  }
}

/**
 * The error of a status that is not a success one. `what` says what was being requested with fixed
 * words of the connector (never the address or what the person wrote).
 */
export function errorForStatus(status: number, headers: Headers, what: string): SourceError {
  const sourceMessage = `HTTP ${status} on ${what}`;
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
  return make("configuration", "The service rejected the request");
}

export interface Body {
  readonly text: string;
  readonly bytes: number;
}

/** The error of a body that goes over its cap. */
export type OverLimit = (maxBytes: number) => SourceError;

const answerOverLimit: OverLimit = (maxBytes) =>
  new SourceError("limit_exceeded", "The answer is bigger than the limit", {
    sourceMessage: `the answer went over ${maxBytes} bytes`,
  });

/**
 * Reads the whole body, without going over `maxBytes`. A larger body is not cut halfway: it is an
 * error, because cut JSON cannot be read. And a body the network cuts halfway too: what arrived is
 * never delivered.
 *
 * The comparisons ask whether it fits (`<= maxBytes`) and cut if the answer is not yes: with a cap
 * that is not a number no comparison is true, and asking whether it went over (`> maxBytes`) the
 * whole body would be read, without a cap.
 */
export async function readBody(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
  overLimit: OverLimit = answerOverLimit,
): Promise<Body> {
  const header = response.headers.get("content-length");
  const declared = header === null || header.trim() === "" ? Number.NaN : Number(header);
  if (Number.isFinite(declared) && !(declared <= maxBytes)) {
    await discardBody(response);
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
    throw new SourceError("unavailable", "The service cut the answer short");
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(collected.bytes());
    return { text, bytes: collected.size };
  } catch {
    throw new SourceError("unavailable", "The service answered something that is not text");
  }
}

/** The body as JSON, or `undefined` if it is not. It never throws with the content. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
