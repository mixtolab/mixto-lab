/**
 * Talking to a source over HTTP: asking through the context's network gateway, waiting when the
 * source asks to go slower, reading the body with a cap (whole or in chunks) and taking each status
 * to one of the seven error classes.
 *
 * It is the essence of the client the API connector and the online spreadsheet one already had (ADR
 * 0095, "Common HTTP client"), in a single place for the connectors to come. The remote file one
 * uses it (task 22, ADR 0108); the other two keep theirs until they are moved to this one.
 *
 * Rules:
 * - Every request goes out through `network.fetch`, which checks the destination. There is no other
 *   path here.
 * - A redirect is not followed here (`redirect: "manual"`): the caller decides whether to follow
 *   it, with another request that goes through the gateway again. One that carries a credential in
 *   a header never follows it, so that the credential does not leave the chosen server.
 * - An error message is fixed, in English, and brings nothing of the response or the request. What
 *   does go in `sourceMessage` is the status and what was being asked, never an address or the
 *   body.
 * - A cancelled request ends with the reason of whoever cancelled.
 */
import {
  ByteCollector,
  type ConnectorNetwork,
  SourceError,
  type SourceErrorClass,
} from "@mixto/connectors";

/** How many times it asks again when the source asks to wait. */
export const MAX_RETRIES = 3;
/** The most it waits for a request. If the source asks for more, that response is returned. */
export const MAX_RETRY_WAIT_MS = 10_000;

export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Waits without going past the cancellation: on being cancelled, it fails with the reason. */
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
 * when checking a destination), but not beyond the cancellation: on being cancelled it stops
 * waiting, with the reason, and what arrives afterwards is discarded.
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

/**
 * The three ways of writing a date that HTTP accepts (RFC 9110, 5.6.7). `Date.parse` alone takes
 * much more than these: it reads `-1` or `1.5` as dates long gone, which asks for no wait at all.
 */
const IMF_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;
const RFC_850_DATE = /^[A-Z][a-z]{5,8}, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT$/;
const ASCTIME_DATE = /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/;

function httpDate(value: string): number {
  if (IMF_DATE.test(value) || RFC_850_DATE.test(value)) return Date.parse(value);
  // It does not name its zone, and it is GMT: without saying so it would be read as local time.
  return ASCTIME_DATE.test(value) ? Date.parse(`${value} GMT`) : Number.NaN;
}

/**
 * How long the source asks to wait, in milliseconds, or `null` if it does not say: no `Retry-After`,
 * or one that is neither whole seconds nor an HTTP date.
 */
export function retryAfterMs(headers: Headers, now = Date.now()): number | null {
  const value = headers.get("retry-after")?.trim();
  if (value === undefined) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = httpDate(value);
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

/** A 429, or a 503 with a `Retry-After` that can be read: the source asks to go slower. */
export function isThrottled(status: number, headers: Headers): boolean {
  return status === 429 || (status === 503 && retryAfterMs(headers) !== null);
}

export interface RequestInit {
  readonly method: "GET" | "HEAD" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  /** What is sent as `user-agent`: the name of the connector, never that of the person. */
  readonly userAgent: string;
}

/**
 * Makes a request. If the source asks to go slower it waits what it says, up to three times and
 * without going past ten seconds each, and asks again. It returns the response without looking at
 * its status and with the body unread: the caller reads it or discards it with `discardBody`. A
 * redirect is returned like any other response: it is not followed.
 */
export async function request(
  network: ConnectorNetwork,
  url: URL,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    signal.throwIfAborted();
    let response: Response;
    try {
      response = await network.fetch(url, {
        method: init.method,
        headers: { "user-agent": init.userAgent, ...init.headers },
        ...(init.body === undefined ? {} : { body: init.body }),
        redirect: "manual",
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof SourceError) throw error;
      // The `fetch` error may repeat the address or what was sent: it is not kept.
      throw new SourceError("unavailable", "The service could not be reached");
    }
    if (!isThrottled(response.status, response.headers) || attempt >= MAX_RETRIES) return response;
    const asked = retryAfterMs(response.headers) ?? 1000 * (attempt + 1);
    if (asked > MAX_RETRY_WAIT_MS) return response;
    await discardBody(response);
    await pause(asked, signal);
  }
}

/** The error of a redirect that is not followed. */
export function redirectNotFollowed(status: number): SourceError {
  return new SourceError("configuration", "The service answered with a redirection", {
    sourceMessage: `HTTP ${status}: redirections are not followed`,
  });
}

/**
 * The error of a status that is not a success. `what` says what was asked with fixed words of the
 * connector (never the address or what the person wrote).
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

/** The error of a body that goes past its cap. */
export type OverLimit = (maxBytes: number) => SourceError;

export const answerOverLimit: OverLimit = (maxBytes) =>
  new SourceError("limit_exceeded", "The answer is bigger than the limit", {
    sourceMessage: `the answer went over ${maxBytes} bytes`,
  });

/** The size the response declares, or `null` if it does not say or is not understood. */
export function declaredLength(response: Response): number | null {
  const header = response.headers.get("content-length");
  if (header === null || !/^\s*\d+\s*$/.test(header)) return null;
  const value = Number(header);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * A compressed response is rejected: the network gateway does not decompress it and asks for no
 * compression, so what arrives compressed would be read as if it were the content. Only `identity`
 * or none is good.
 */
export function assertNotEncoded(response: Response): void {
  const encoding = response.headers.get("content-encoding")?.trim().toLowerCase();
  if (encoding === undefined || encoding === "" || encoding === "identity") return;
  throw new SourceError("configuration", "The service answered compressed content", {
    sourceMessage: "the answer came with a content encoding, which is not read",
  });
}

/**
 * The body in chunks, without going past `maxBytes` (no cap if `undefined`). Going past is an
 * error, never a cut: whoever reads does not receive a half content as if it were whole. A body the
 * network cuts halfway is also an error. Stopping reading (or cancelling) releases the response.
 *
 * The comparisons ask whether it fits (`<= maxBytes`) and cut if the answer is not yes: with a cap
 * that is not a number no comparison gives true, and asking whether it went past would read the
 * whole body.
 */
export async function* bodyChunks(
  response: Response,
  maxBytes: number | undefined,
  signal: AbortSignal,
  overLimit: OverLimit = answerOverLimit,
): AsyncGenerator<Uint8Array> {
  const declared = declaredLength(response);
  if (maxBytes !== undefined && declared !== null && !(declared <= maxBytes)) {
    await discardBody(response);
    throw overLimit(maxBytes);
  }
  const reader = response.body?.getReader();
  if (!reader) return;
  let bytes = 0;
  let finished = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      let step: Awaited<ReturnType<typeof reader.read>>;
      try {
        step = await untilAborted(reader.read(), signal);
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (error instanceof SourceError) throw error;
        throw new SourceError("unavailable", "The service cut the answer short");
      }
      if (step.done) break;
      bytes += step.value.byteLength;
      if (maxBytes !== undefined && !(bytes <= maxBytes)) throw overLimit(maxBytes);
      yield step.value;
    }
    // A declared size that does not match what arrived: the response is not whole.
    if (declared !== null && declared !== bytes) {
      throw new SourceError("unavailable", "The service cut the answer short", {
        sourceMessage: "the answer did not have the size it announced",
      });
    }
    finished = true;
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export interface Body {
  readonly text: string;
  readonly bytes: number;
}

/**
 * Reads the whole body as UTF-8 text, without going past `maxBytes`. A larger body is not cut in
 * half: it is an error, because a cut text cannot be read.
 */
export async function readBody(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
  overLimit: OverLimit = answerOverLimit,
): Promise<Body> {
  const collected = new ByteCollector(maxBytes);
  for await (const chunk of bodyChunks(response, maxBytes, signal, overLimit)) {
    if (!collected.add(chunk)) throw overLimit(maxBytes);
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
