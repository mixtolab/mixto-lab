/**
 * Hablar con el servicio: pedir una dirección por la puerta a la red del contexto, esperar
 * cuando el servicio pide ir más despacio, leer el cuerpo con tope y traducir cada falla a una de
 * las siete clases.
 *
 * Reglas:
 * - Toda petición sale por `context.network.fetch`, que revisa el destino de cada salto. Aquí no
 *   se abre ningún otro camino a la red.
 * - Una redirección se sigue solo dentro del origen del servicio. El servicio no elige otro
 *   servidor: ni uno interno que la instalación deja alcanzar, ni uno de metadatos, ni el mismo
 *   por `http` cuando la conexión pide cifrado. Así la credencial tampoco sale de ese origen.
 * - Un mensaje de error es fijo: no trae la ruta, los parámetros ni nada de lo que respondió el
 *   servicio. El mensaje de la fuente trae el estado y la ruta que escribió la persona (nunca
 *   una dirección que dio el servicio), y nunca el cuerpo de la respuesta ni la credencial.
 * - Una petición cancelada termina con el motivo de quien canceló, también mientras espera.
 * - Cada falla `unavailable` al pedir o al leer deja una línea en el registro con lo que se sabe
 *   de fondo: la etapa y el código del error o el estado HTTP. Nada más: ni bytes del servidor, ni
 *   direcciones, ni el error entero (ADR 0145).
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

/** Tope de lo que se lee de una sola respuesta. Una página más grande es un error, no un corte. */
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** Cuántas veces se vuelve a pedir una página cuando el servicio pide esperar. */
export const MAX_RETRIES = 3;
/** Lo más que se espera por una petición. Si el servicio pide más, la lectura se detiene. */
export const MAX_RETRY_WAIT_MS = 10_000;
/** Cuántas redirecciones seguidas se siguen dentro del servicio. */
export const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const USER_AGENT = "mixto-connector-api/1.0";

export type ServiceMethod = "GET" | "OPTIONS";

export interface Service {
  readonly settings: ApiSettings;
  readonly network: ConnectorNetwork;
  readonly log: ConnectorLog;
}

/** Dónde apareció una falla `unavailable`. */
export type UnavailableStage = "request" | "redirect" | "status" | "body";

/** Lo único de la falla de fondo que se guarda. */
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

/** La forma de un código de error (`ECONNRESET`, `HPE_INVALID_STATUS`, `ABORT_ERR`). */
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
/** Cuántas causas encadenadas se miran, contando el error mismo. */
const MAX_CAUSES = 5;

/**
 * El código de fondo de un error: el de la causa más honda que traiga uno. Solo sale algo con
 * forma de código, así que un texto que viniera del servidor no pasa.
 */
export function underlyingCode(error: unknown): string | undefined {
  let found: string | undefined;
  let current = error;
  for (let depth = 0; depth < MAX_CAUSES; depth += 1) {
    if (current === null || typeof current !== "object") break;
    const code: unknown = "code" in current ? current.code : undefined;
    // `source_error` es el código de `SourceError`, y no calza con la forma: está en minúsculas.
    if (typeof code === "string" && ERROR_CODE.test(code)) found = code;
    current = "cause" in current ? current.cause : undefined;
  }
  return found;
}

/**
 * Lo que se sabe de una falla `unavailable` de la puerta a la red. Casi siempre trae como causa el
 * error con su código. Cuando no guarda la causa (una respuesta que no se pudo leer trae pegados
 * los bytes del servidor) o no la hay (un estado imposible), su mensaje de la fuente empieza con
 * el código (`HPE_... servidor`) o con el estado (`status 600 from servidor`). De ese mensaje se
 * toma solo eso.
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
 * Espera algo que no se puede cancelar (preguntar por un nombre), pero no más allá de la
 * cancelación: al cancelarse, falla con el motivo y lo que llegue después se descarta.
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

/** Cuánto pide esperar el servicio, en milisegundos, o `null` si no lo dice. */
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
    // Ya no importa lo que traía.
  }
}

/**
 * El servicio pide ir más despacio: un 429, o un 503 con `Retry-After`. Una sola regla para los
 * dos: `send` decide con ella si espera y `errorForStatus` si el error es `limit_exceeded`. Un 503
 * sin `Retry-After` es una caída, no un pedido de esperar.
 */
export function isThrottled(status: number, headers: Headers): boolean {
  if (status === 429) return true;
  return status === 503 && headers.has("retry-after");
}

/**
 * Pide una dirección del servicio y sigue sus redirecciones, de a una y solo dentro del origen
 * del servicio. Cada salto vuelve a pasar por la puerta a la red, que revisa su destino.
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
      // El error sigue igual: ya trae su clase y su mensaje. Aquí solo se anota.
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
    // No se nombra la dirección: puede traer una credencial.
    if (next.origin !== base.origin) {
      throw new SourceError("configuration", "The service redirected to another server");
    }
    current = next;
  }
}

/**
 * Pide una dirección. Si el servicio pide ir más despacio (429, o 503 con `Retry-After`) espera
 * lo que dice, hasta tres veces y sin pasar de diez segundos cada vez, y vuelve a pedir. Si sigue
 * pidiendo, o pide esperar más de lo permitido, devuelve esa respuesta para que quien llama la
 * traduzca a `limit_exceeded`.
 *
 * Devuelve la respuesta sin mirar su estado, con el cuerpo sin leer: quien llama lo lee o lo
 * descarta con `discardBody`.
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
 * El error que corresponde a un estado que no es de éxito. `what` dice qué se pidió con lo que
 * escribió la persona (la ruta del recurso o la de prueba): una dirección que dio el servicio
 * puede traer una firma o una clave en la ruta, y no se repite. Las cabeceras hacen falta para
 * distinguir un 503 que pide esperar (`Retry-After`, `limit_exceeded`) de una caída
 * (`unavailable`).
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

/** `errorForStatus` para una respuesta del servicio: si es `unavailable`, anota su estado. */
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

/** El error de un cuerpo que pasa su tope. Quien lee puede dar el suyo (el del presupuesto). */
export type OverLimit = (maxBytes: number) => SourceError;

const answerOverLimit: OverLimit = (maxBytes) =>
  new SourceError("limit_exceeded", "The answer is bigger than the limit", {
    sourceMessage: `the answer went over ${maxBytes} bytes`,
  });

/**
 * Lee el cuerpo entero, sin pasar de `maxBytes`. Un cuerpo más grande no se corta a medias:
 * es un error, porque el JSON cortado no se puede leer.
 *
 * El tope cuenta dos cosas. Lo que viaja por la red: si `Content-Length` anuncia más que el tope,
 * se descarta sin leer nada, venga o no codificado el cuerpo. Y lo que entrega `response.body`,
 * trozo a trozo, que si la puerta a la red descomprimiera sería lo que sale de descomprimir (lo
 * que ocupa memoria; cada trozo se copia al llegar, ver `ByteCollector`): se corta en el primer trozo que pasa el tope, así que se leen a lo más
 * `maxBytes` más ese trozo y el resto no se pide.
 *
 * Las dos comparaciones preguntan si cabe (`<= maxBytes`) y cortan si la respuesta no es que sí:
 * con un tope que no es un número ninguna comparación da verdadero, y preguntando si se pasó
 * (`> maxBytes`) se leería el cuerpo entero, sin tope.
 *
 * Si la lectura falla por otra cosa, el error es `unavailable` y su mensaje de la fuente dice solo
 * el código de fondo, que también recibe `onCut` para el registro.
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
