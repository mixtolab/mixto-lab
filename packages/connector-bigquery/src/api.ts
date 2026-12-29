/**
 * The client of the warehouse API, by hand on `context.network.fetch`. There is no library from the
 * source: it would bring its own network and would skip the gateway that checks destinations (ADR
 * 0025).
 *
 * - The access token is requested with the account key, kept in the session and renewed before it
 *   expires. It never leaves this module: not to the log, not to an error.
 * - Each request carries its signal and a deadline of its own. Redirects are not followed: the
 *   access token travels in a header and has no reason to go elsewhere.
 * - What the source answers with an error is translated into a class (`errors.ts`).
 */
import {
  ByteCollector,
  type ConnectorNetwork,
  type FieldValues,
  isSourceError,
  SourceError,
} from "@mixto/connectors";
import { type ServiceAccountKey, signAssertion } from "@mixto/source-kit/service-account";
import { type RequestKind, sourceErrorOf } from "./errors";
import { ACCESS_SCOPE, DEFAULT_API_URL, DEFAULT_TOKEN_URL } from "./manifest";

// ── The connection data ────────────────────────────────────────────────────────────────

/** The connection data, already validated against the manifest. */
export interface BigQuerySettings {
  readonly credentials: string;
  readonly projectId: string | undefined;
  readonly location: string | undefined;
  readonly apiUrl: URL;
  readonly tokenUrl: URL;
}

function configurationError(message: string): SourceError {
  return new SourceError("configuration", message);
}

function textOf(config: FieldValues, key: string): string | undefined {
  const value = config[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** An address written by the person. Only `http` and `https`, without user or password. */
function addressOf(text: string | undefined, fallback: string, what: string): URL {
  let url: URL;
  try {
    url = new URL(text ?? fallback);
  } catch {
    throw configurationError(`The ${what} is not a valid address`);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username !== "" || url.password !== "") {
    throw configurationError(`The ${what} is not a valid address`);
  }
  return url;
}

export function settingsOf(config: FieldValues): BigQuerySettings {
  return {
    credentials: textOf(config, "credentials") ?? "",
    projectId: textOf(config, "projectId"),
    location: textOf(config, "location"),
    apiUrl: addressOf(textOf(config, "apiUrl"), DEFAULT_API_URL, "API address"),
    tokenUrl: addressOf(textOf(config, "tokenUrl"), DEFAULT_TOKEN_URL, "access token address"),
  };
}

/** What is asked of the network to resolve a destination: host and port. */
export function targetOf(url: URL): { host: string; port: number } {
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return { host: url.hostname, port };
}

// ── Send ───────────────────────────────────────────────────────────────────────────────

/** How long, at most, a response that is not a long wait is waited for. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** The most accepted to read from a response. The source does not go over 10 MB per page. */
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

interface Sent {
  readonly status: number;
  readonly text: string;
}

async function readBounded(response: Response, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) return "";
  const collected = new ByteCollector(MAX_RESPONSE_BYTES);
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!collected.add(value)) {
        throw new SourceError("limit_exceeded", "The source answered with too much data");
      }
    }
    return new TextDecoder().decode(collected.bytes());
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

/**
 * A request through the network gateway, with the caller's signal and a deadline of its own. What
 * fails before a response comes out as a source error: if cancelled, the reason of whoever
 * cancelled.
 */
async function send(
  network: ConnectorNetwork,
  url: URL,
  init: { method: string; headers: Record<string, string>; body?: string },
  signal: AbortSignal,
  timeoutMs: number,
): Promise<Sent> {
  signal.throwIfAborted();
  const limit = AbortSignal.timeout(timeoutMs);
  const both = AbortSignal.any([signal, limit]);
  try {
    const response = await network.fetch(url, { ...init, redirect: "error", signal: both });
    return { status: response.status, text: await readBounded(response, both) };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (limit.aborted) throw new SourceError("timeout", "The source did not answer in time");
    if (isSourceError(error) && error instanceof SourceError) throw error;
    // The original error is not stored: it may bring the whole address.
    throw new SourceError("unavailable", "The source could not be reached");
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

/** What the source says of an error: `{ error: { code, message, errors: [{ reason }] } }`. */
function failureOf(status: number, body: unknown) {
  const error = asRecord(asRecord(body)?.error);
  const first = asRecord(Array.isArray(error?.errors) ? error.errors[0] : undefined);
  const reason = first?.reason ?? error?.status;
  const message = error?.message ?? first?.message;
  return {
    status,
    reason: typeof reason === "string" ? reason : "",
    message: typeof message === "string" ? message : "",
  };
}

// ── The access token ───────────────────────────────────────────────────────────────────

/** It is renewed when fewer than these seconds are left until it expires. */
const RENEW_BEFORE_SECONDS = 60;

export interface Tokens {
  /** The current access token; asks for it if there is none or it is about to expire. */
  get(signal: AbortSignal): Promise<string>;
  /** Discards the token, because the source said it is no longer good. */
  invalidate(): void;
}

/** Each text that must not go out anywhere: the token, the signed request and the key. */
export interface Scrubber {
  add(secret: string): void;
  clean(text: string): string;
}

export function createScrubber(initial: readonly string[]): Scrubber {
  const secrets = new Set(initial.filter((secret) => secret !== ""));
  return {
    add: (secret) => {
      if (secret !== "") secrets.add(secret);
    },
    clean: (text) => {
      let clean = text;
      for (const secret of secrets) clean = clean.replaceAll(secret, "[redacted]");
      return clean;
    },
  };
}

export function createTokens(options: {
  readonly network: ConnectorNetwork;
  readonly key: ServiceAccountKey;
  readonly tokenUrl: URL;
  readonly scrubber: Scrubber;
  readonly now?: () => number;
}): Tokens {
  const { network, key, tokenUrl, scrubber } = options;
  const now = options.now ?? (() => Date.now());
  let current: { token: string; expiresAt: number } | undefined;
  /** The request in progress, with the signal of the call that made it. */
  let pending: { readonly promise: Promise<string>; readonly signal: AbortSignal } | undefined;

  async function request(signal: AbortSignal): Promise<string> {
    const nowSeconds = Math.floor(now() / 1000);
    const assertion = signAssertion(key, {
      audience: tokenUrl.href,
      scope: ACCESS_SCOPE,
      nowSeconds,
    });
    scrubber.add(assertion);
    const body = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString();
    const sent = await send(
      network,
      tokenUrl,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body,
      },
      signal,
      REQUEST_TIMEOUT_MS,
    );
    const json = parseJson(sent.text);
    const record = asRecord(json);
    if (sent.status >= 400) {
      const failure = failureOf(sent.status, json);
      const reason = typeof record?.error === "string" ? record.error : failure.reason;
      const description =
        typeof record?.error_description === "string" ? record.error_description : "";
      throw sourceErrorOf(
        { status: sent.status, reason, message: failure.message || description },
        "token",
        scrubber.clean,
      );
    }
    const token = record?.access_token;
    if (typeof token !== "string" || token === "") {
      throw sourceErrorOf(
        { status: 502, reason: "", message: "The access token answer has no token" },
        "token",
        scrubber.clean,
      );
    }
    scrubber.add(token);
    const seconds = typeof record?.expires_in === "number" ? record.expires_in : 3600;
    current = { token, expiresAt: now() + (seconds - RENEW_BEFORE_SECONDS) * 1000 };
    return token;
  }

  return {
    async get(signal) {
      for (;;) {
        if (current !== undefined && now() < current.expiresAt) return current.token;
        signal.throwIfAborted();
        // Several calls at once share a single request. If the one that made it is cancelled, the
        // others try again with their own signal.
        if (pending === undefined) {
          const promise = request(signal).finally(() => {
            pending = undefined;
          });
          pending = { promise, signal };
        }
        const shared = pending;
        try {
          return await shared.promise;
        } catch (error) {
          if (signal.aborted) throw signal.reason;
          if (shared.signal !== signal && shared.signal.aborted) continue;
          throw error;
        }
      }
    },
    invalidate() {
      current = undefined;
    },
  };
}

// ── Requests to the API ────────────────────────────────────────────────────────────────

export interface ApiRequest {
  readonly method: "GET" | "POST";
  /** The path under `/bigquery/v2`, without the leading slash: `projects/p/jobs`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
  readonly signal: AbortSignal;
  readonly kind: RequestKind;
  /** Deadline of this request. Long waits raise it. */
  readonly timeoutMs?: number;
}

export interface Api {
  readonly projectId: string;
  readonly location: string | undefined;
  call(request: ApiRequest): Promise<Readonly<Record<string, unknown>>>;
  readonly scrubber: Scrubber;
}

function endpointOf(base: URL, request: ApiRequest): URL {
  const url = new URL(base.href);
  const prefix = url.pathname.replace(/\/+$/, "");
  url.pathname = `${prefix}/bigquery/v2/${request.path}`;
  url.search = "";
  url.hash = "";
  for (const [name, value] of Object.entries(request.query ?? {})) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  return url;
}

export function createApi(options: {
  readonly network: ConnectorNetwork;
  readonly apiUrl: URL;
  readonly projectId: string;
  readonly location: string | undefined;
  readonly tokens: Tokens;
  readonly scrubber: Scrubber;
}): Api {
  const { network, apiUrl, tokens, scrubber } = options;

  async function once(request: ApiRequest, token: string): Promise<Sent> {
    return send(
      network,
      endpointOf(apiUrl, request),
      {
        method: request.method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          ...(request.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      },
      request.signal,
      request.timeoutMs ?? REQUEST_TIMEOUT_MS,
    );
  }

  return {
    projectId: options.projectId,
    location: options.location,
    scrubber,
    async call(request) {
      let sent = await once(request, await tokens.get(request.signal));
      if (sent.status === 401) {
        // The token may have expired or been revoked: another is requested and the request is
        // repeated once.
        tokens.invalidate();
        sent = await once(request, await tokens.get(request.signal));
      }
      const json = parseJson(sent.text);
      if (sent.status >= 400) {
        throw sourceErrorOf(failureOf(sent.status, json), request.kind, scrubber.clean);
      }
      const record = asRecord(json);
      if (record === undefined) {
        throw sourceErrorOf(
          { status: 502, reason: "", message: "The answer is not a JSON object" },
          request.kind,
          scrubber.clean,
        );
      }
      return record;
    },
  };
}
