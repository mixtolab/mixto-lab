/**
 * Hablar con una fuente por HTTP: pedir por la puerta a la red del contexto, esperar cuando la
 * fuente pide ir más despacio, leer el cuerpo con tope (entero o por trozos) y llevar cada estado a
 * una de las siete clases de error.
 *
 * Es lo esencial del cliente que ya tenían el conector de API y el de planilla en línea (ADR 0095,
 * "Cliente HTTP común"), en un solo lugar para los conectores que vengan. Lo usa el de archivo
 * remoto (tarea 22, ADR 0108); los otros dos siguen con el suyo hasta que se pasen a este.
 *
 * Reglas:
 * - Toda petición sale por `network.fetch`, que revisa el destino. Aquí no hay otro camino.
 * - Una redirección no se sigue aquí (`redirect: "manual"`): quien llama decide si la sigue, con
 *   otra petición que vuelve a pasar por la puerta. Una que lleva una credencial en una cabecera no
 *   la sigue nunca, para que la credencial no salga del servidor elegido.
 * - Un mensaje de error es fijo, en inglés, y no trae nada de la respuesta ni de la petición. Lo
 *   que sí va en `sourceMessage` es el estado y qué se pedía, nunca una dirección ni el cuerpo.
 * - Una petición cancelada termina con el motivo de quien canceló.
 */
import {
  ByteCollector,
  type ConnectorNetwork,
  SourceError,
  type SourceErrorClass,
} from "@mixto/connectors";

/** Cuántas veces se vuelve a pedir cuando la fuente pide esperar. */
export const MAX_RETRIES = 3;
/** Lo más que se espera por una petición. Si la fuente pide más, se devuelve esa respuesta. */
export const MAX_RETRY_WAIT_MS = 10_000;

export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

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

/** Cuánto pide esperar la fuente, en milisegundos, o `null` si no lo dice. */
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

/** Un 429, o un 503 con `Retry-After`: la fuente pide ir más despacio. */
export function isThrottled(status: number, headers: Headers): boolean {
  return status === 429 || (status === 503 && headers.has("retry-after"));
}

export interface RequestInit {
  readonly method: "GET" | "HEAD" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Lo que se manda como `user-agent`: el nombre del conector, nunca el de la persona. */
  readonly userAgent: string;
}

/**
 * Hace una petición. Si la fuente pide ir más despacio espera lo que dice, hasta tres veces y sin
 * pasar de diez segundos cada una, y vuelve a pedir. Devuelve la respuesta sin mirar su estado y
 * con el cuerpo sin leer: quien llama lo lee o lo descarta con `discardBody`. Una redirección se
 * devuelve como cualquier otra respuesta: no se sigue.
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
      // El error de `fetch` puede repetir la dirección o lo que se mandó: no se guarda.
      throw new SourceError("unavailable", "The service could not be reached");
    }
    if (!isThrottled(response.status, response.headers) || attempt >= MAX_RETRIES) return response;
    const asked = retryAfterMs(response.headers) ?? 1000 * (attempt + 1);
    if (asked > MAX_RETRY_WAIT_MS) return response;
    await discardBody(response);
    await pause(asked, signal);
  }
}

/** El error de una redirección que no se sigue. */
export function redirectNotFollowed(status: number): SourceError {
  return new SourceError("configuration", "The service answered with a redirection", {
    sourceMessage: `HTTP ${status}: redirections are not followed`,
  });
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

/** El error de un cuerpo que pasa su tope. */
export type OverLimit = (maxBytes: number) => SourceError;

export const answerOverLimit: OverLimit = (maxBytes) =>
  new SourceError("limit_exceeded", "The answer is bigger than the limit", {
    sourceMessage: `the answer went over ${maxBytes} bytes`,
  });

/** El tamaño que declara la respuesta, o `null` si no lo dice o no se entiende. */
export function declaredLength(response: Response): number | null {
  const header = response.headers.get("content-length");
  if (header === null || !/^\s*\d+\s*$/.test(header)) return null;
  const value = Number(header);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Una respuesta comprimida se rechaza: la puerta a la red no la descomprime y no pide compresión,
 * así que lo que llegue comprimido se leería como si fuera el contenido. Solo vale `identity` o
 * ninguna.
 */
export function assertNotEncoded(response: Response): void {
  const encoding = response.headers.get("content-encoding")?.trim().toLowerCase();
  if (encoding === undefined || encoding === "" || encoding === "identity") return;
  throw new SourceError("configuration", "The service answered compressed content", {
    sourceMessage: "the answer came with a content encoding, which is not read",
  });
}

/**
 * El cuerpo por trozos, sin pasar de `maxBytes` (sin tope si es `undefined`). Pasarse es un error,
 * nunca un corte: quien lee no recibe un contenido a medias como si fuera entero. Un cuerpo que la
 * red corta a la mitad también es un error. Dejar de leer (o cancelar) suelta la respuesta.
 *
 * Las comparaciones preguntan si cabe (`<= maxBytes`) y cortan si la respuesta no es que sí: con un
 * tope que no es un número ninguna comparación da verdadero, y preguntando si se pasó se leería el
 * cuerpo entero.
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
    // Un tamaño declarado que no calza con lo que llegó: la respuesta no está entera.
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
 * Lee el cuerpo entero como texto UTF-8, sin pasar de `maxBytes`. Un cuerpo más grande no se corta
 * a medias: es un error, porque un texto cortado no se puede leer.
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

/** El cuerpo como JSON, o `undefined` si no lo es. Nunca lanza con el contenido. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
