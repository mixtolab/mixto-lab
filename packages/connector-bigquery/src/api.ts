/**
 * El cliente de la API de la bodega, a mano sobre `context.network.fetch`. No hay librería de
 * la fuente: traería su propia red y se saltaría la puerta que revisa los destinos (ADR 0025).
 *
 * - La ficha de acceso se pide con la llave de la cuenta, se guarda en la sesión y se renueva
 *   antes de que venza. Nunca sale de este módulo: ni al registro, ni a un error.
 * - Cada pedido lleva su señal y un plazo propio. Las redirecciones no se siguen: la ficha de
 *   acceso viaja en una cabecera y no tiene por qué ir a otro lado.
 * - Lo que la fuente conteste con error se traduce a una clase (`errors.ts`).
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

// ── Los datos de la conexión ───────────────────────────────────────────────────────────

/** Los datos de la conexión, ya validados contra el manifiesto. */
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

/** Una dirección escrita por la persona. Solo `http` y `https`, sin usuario ni contraseña. */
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

/** Lo que se pide a la red para resolver un destino: servidor y puerto. */
export function targetOf(url: URL): { host: string; port: number } {
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return { host: url.hostname, port };
}

// ── Enviar ─────────────────────────────────────────────────────────────────────────────

/** Cuánto se espera, como máximo, a una respuesta que no es una espera larga. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** Lo más que se acepta leer de una respuesta. La fuente no pasa de 10 MB por página. */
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
 * Un pedido por la puerta a la red, con la señal de quien llama y un plazo propio. Lo que falla
 * antes de una respuesta sale como error de la fuente: cancelado, el motivo de quien canceló.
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
    // No se guarda el error original: puede traer la dirección entera.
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

/** Lo que la fuente dice de un error: `{ error: { code, message, errors: [{ reason }] } }`. */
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

// ── La ficha de acceso ─────────────────────────────────────────────────────────────────

/** Se renueva cuando faltan menos de estos segundos para que venza. */
const RENEW_BEFORE_SECONDS = 60;

export interface Tokens {
  /** La ficha de acceso vigente; la pide si no hay o está por vencer. */
  get(signal: AbortSignal): Promise<string>;
  /** Descarta la ficha, porque la fuente dijo que ya no vale. */
  invalidate(): void;
}

/** Cada texto que no debe salir a ningún lado: la ficha, el pedido firmado y la llave. */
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
  /** El pedido en curso, con la señal del llamado que lo hizo. */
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
        // Varios llamados a la vez comparten un solo pedido. Si el que lo hizo se cancela, los
        // demás lo vuelven a intentar con su propia señal.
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

// ── Pedidos a la API ───────────────────────────────────────────────────────────────────

export interface ApiRequest {
  readonly method: "GET" | "POST";
  /** La ruta bajo `/bigquery/v2`, sin la barra del comienzo: `projects/p/jobs`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
  readonly signal: AbortSignal;
  readonly kind: RequestKind;
  /** Plazo de este pedido. Las esperas largas lo suben. */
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
        // La ficha pudo vencer o revocarse: se pide otra y se repite el pedido una vez.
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
