/**
 * Hablar con un proveedor por HTTP: pedir por la puerta a la red del contexto, esperar cuando el
 * proveedor pide ir más despacio, leer el cuerpo con tope y llevar cada estado a una de las
 * siete clases de error.
 *
 * Reglas:
 * - Toda petición sale por `network.fetch`, que revisa el destino. Aquí no hay otro camino.
 * - Una redirección no se sigue: la credencial viaja en cada petición y el proveedor no elige a
 *   qué otro servidor va.
 * - Un mensaje de error es fijo, en inglés, y no trae nada de la respuesta del proveedor ni de la
 *   petición. Lo que sí va en `sourceMessage` es el estado y qué se pedía, nunca una dirección
 *   ni el cuerpo.
 * - Una petición cancelada termina con el motivo de quien canceló.
 */
import {
  ByteCollector,
  type ConnectorNetwork,
  SourceError,
  type SourceErrorClass,
} from "@mixto/connectors";

/** Tope de lo que se lee de una respuesta. Una hoja más grande es un error, no un corte. */
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** Cuántas veces se vuelve a pedir cuando el proveedor pide esperar. */
export const MAX_RETRIES = 3;
/** Lo más que se espera por una petición. Si el proveedor pide más, se devuelve esa respuesta. */
export const MAX_RETRY_WAIT_MS = 10_000;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const USER_AGENT = "mixto-connector-online-spreadsheet/1.0";

/** Espera sin pasar de la cancelación: al cancelarse, falla con el motivo. */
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
 * Espera algo que no se puede cancelar (la puerta a la red no recibe la señal al revisar un
 * destino), pero no más allá de la cancelación: al cancelarse se deja de esperar, con el motivo, y
 * lo que llegue después se descarta.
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

/** Cuánto pide esperar el proveedor, en milisegundos, o `null` si no lo dice. */
export function retryAfterMs(headers: Headers, now = Date.now()): number | null {
  const value = headers.get("retry-after")?.trim();
  if (value === undefined || value === "") return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

/** Suelta el cuerpo de una respuesta que ya no importa. */
export async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Ya no importa lo que traía.
  }
}

/** Un 429, o un 503 con `Retry-After`: el proveedor pide ir más despacio. */
export function isThrottled(status: number, headers: Headers): boolean {
  return status === 429 || (status === 503 && headers.has("retry-after"));
}

/**
 * Hace una petición. Si el proveedor pide ir más despacio espera lo que dice, hasta tres veces y
 * sin pasar de diez segundos cada una, y vuelve a pedir. Devuelve la respuesta sin mirar su estado
 * y con el cuerpo sin leer: quien llama lo lee o lo descarta con `discardBody`.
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
      // El error de `fetch` puede repetir la dirección o lo que se mandó: no se guarda.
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
 * El error de un estado que no es de éxito. `what` dice qué se pedía con palabras fijas del
 * conector (nunca la dirección ni lo que escribió la persona).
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

/** El error de un cuerpo que pasa su tope. */
export type OverLimit = (maxBytes: number) => SourceError;

const answerOverLimit: OverLimit = (maxBytes) =>
  new SourceError("limit_exceeded", "The answer is bigger than the limit", {
    sourceMessage: `the answer went over ${maxBytes} bytes`,
  });

/**
 * Lee el cuerpo entero, sin pasar de `maxBytes`. Un cuerpo más grande no se corta a medias: es un
 * error, porque el JSON cortado no se puede leer. Y un cuerpo que la red corta a la mitad también:
 * nunca se entrega lo que llegó.
 *
 * Las comparaciones preguntan si cabe (`<= maxBytes`) y cortan si la respuesta no es que sí: con
 * un tope que no es un número ninguna comparación da verdadero, y preguntando si se pasó
 * (`> maxBytes`) se leería el cuerpo entero, sin tope.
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

/** El cuerpo como JSON, o `undefined` si no lo es. Nunca lanza con el contenido. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
