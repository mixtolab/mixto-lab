/**
 * Traer una imagen de otro origen por el servidor (ADR 0212). Lo que promete:
 *
 * - Solo `https` al puerto 443, sin usuario ni contraseña, en cada salto (redirecciones incluidas,
 *   a lo más 3).
 * - Sale por una puerta a la red propia (`imageNetworkOptions`), más cerrada que la de los
 *   conectores: las redes privadas y esta máquina no se alcanzan nunca.
 * - La petición no lleva nada de quien mira: solo `accept` y un `user-agent` fijo.
 * - Solo PNG, JPEG, GIF o WebP, reconocidos por sus primeros bytes. SVG no.
 * - Tope de tamaño (se corta al pasar) y de tiempo (para todo, redirecciones incluidas).
 * - Tope de píxeles, leído de la cabecera de la imagen antes de guardarla o servirla.
 *
 * Ningún error lleva la dirección: a lo más el servidor.
 */
import type { ConnectorNetwork } from "@mixto/connectors";
import {
  createGuardedNetwork,
  type GuardedNetworkOptions,
  type NetworkPolicy,
} from "@mixto/connectors/network";
import { type AppConfig, AppError, isAppError, type Logger } from "@mixto/core";
import { connectorInstallation, connectorNetworkPolicy } from "./connector-network";

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_TIMEOUT_MS = 10_000;
export const IMAGE_MAX_REDIRECTS = 3;
export const IMAGE_URL_MAX_CHARS = 2048;
/**
 * Lo más que puede medir una imagen, ancho por alto. Lo que pesa al navegador de quien mira es la
 * imagen abierta (unos 4 bytes por píxel), no el archivo: un PNG de pocos KiB puede abrirse en
 * cientos de MiB. 40 millones es una foto grande de teléfono.
 */
export const IMAGE_MAX_PIXELS = 40_000_000;

/** Por qué no se trajo una imagen. Viaja en `details.reason` de un `source_error`. */
export const IMAGE_FAILURES = [
  "not_https",
  "bad_port",
  "blocked_destination",
  "not_an_image",
  "too_large",
  "too_many_pixels",
  "timeout",
  "unreachable",
  "bad_status",
] as const;
export type ImageFailure = (typeof IMAGE_FAILURES)[number];

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

/** Ancho y alto en píxeles, como los dice la cabecera de la imagen. */
export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

export interface FetchedImage {
  readonly type: ImageType;
  readonly body: Uint8Array;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const REQUEST_HEADERS = {
  accept: "image/png,image/jpeg,image/gif,image/webp;q=0.9",
  "user-agent": "MixtoLab-imagenes/1",
} as const;

export function imageFailure(reason: ImageFailure, host?: string): AppError {
  return new AppError("source_error", "The image could not be fetched", {
    details: { reason, ...(host === undefined ? {} : { host }) },
  });
}

/**
 * La dirección como se va a pedir, o el rechazo. Revisa solo la forma: el destino lo revisa la
 * puerta, después de resolver el nombre.
 *
 * Solo el puerto de `https` (443), sin excepciones: quien escribe la dirección (un autor, o
 * cualquier fila de una fuente) recibe el porqué de un rechazo (`unreachable`, `timeout`,
 * `bad_status`), y con otros puertos podría usar la app para tantear qué servicios tiene abiertos
 * un servidor público, desde la IP de la instalación. Las imágenes públicas se sirven en el 443.
 */
export function imageUrlOf(raw: string): URL {
  if (raw.length > IMAGE_URL_MAX_CHARS) throw imageFailure("not_https");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // El error de `URL` trae la dirección entera: no se guarda como causa (ADR 0025).
    throw imageFailure("not_https");
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    throw imageFailure("not_https", url.hostname);
  }
  // `URL` deja vacío el puerto por defecto: `https://x:443/` llega aquí como `""`.
  if (url.port !== "") throw imageFailure("bad_port", url.hostname);
  return url;
}

/** El tipo de una imagen por sus primeros bytes, o `null` si no es de las que se aceptan. */
export function sniffImageType(head: Uint8Array): ImageType | null {
  const starts = (bytes: readonly number[], at = 0) =>
    head.length >= at + bytes.length && bytes.every((b, i) => head[at + i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (
    starts([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    starts([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return "image/gif";
  }
  // RIFF....WEBP
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

const u16be = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u16le = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, at: number) => u16le(b, at) | ((b[at + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, at: number) => u16be(b, at) * 0x10000 + u16be(b, at + 2);
const ascii = (b: Uint8Array, at: number, text: string) =>
  b.length >= at + text.length && [...text].every((c, i) => b[at + i] === c.charCodeAt(0));

/** Los marcadores de JPEG que abren un cuadro (SOF0…SOF15) y traen su ancho y alto. */
const JPEG_FRAMES = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function jpegSize(b: Uint8Array): ImageSize | null {
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1] ?? 0;
    // Bytes de relleno entre marcadores.
    if (marker === 0xff) {
      at++;
      continue;
    }
    // Antes del cuadro no hay otra cosa: `FF 00` es para libjpeg (el que usa el navegador) basura
    // que salta buscando el `FF` siguiente, y los códigos 02 a BF le son desconocidos. Leerlos como
    // un trozo con largo dejaba esconder el tamaño de verdad detrás de uno de mentira (revisión).
    if (marker < 0xc0 && marker !== 0x01) return null;
    // Marcadores sin largo.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    // Empieza la imagen o termina el archivo sin haber dicho su tamaño.
    if (marker === 0xda || marker === 0xd9) return null;
    const length = u16be(b, at + 2);
    if (length < 2) return null;
    if (JPEG_FRAMES.has(marker)) {
      if (at + 9 > b.length) return null;
      return { height: u16be(b, at + 5), width: u16be(b, at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

/**
 * El lienzo de un GIF, contando su primer cuadro: el navegador agranda el lienzo si ese cuadro no
 * cabe, así que un archivo que dice 1×1 puede abrirse de 65535×65535 (revisión). Los cuadros
 * siguientes se recortan al lienzo. Ante cualquier cosa que un decodificador pueda leer de otra
 * forma antes del primer cuadro, `null`.
 */
function gifSize(b: Uint8Array): ImageSize | null {
  if (b.length < 13) return null;
  const flags = b[10] ?? 0;
  // La cabecera, y la paleta común si la hay.
  let at = 13 + (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);
  // Extensiones (21) hasta el descriptor del primer cuadro (2C).
  while (b[at] === 0x21) {
    // El control gráfico mide 4 y nada más: Firefox lee 4 aunque diga menos.
    if (b[at + 1] === 0xf9 && (b[at + 2] !== 4 || b[at + 7] !== 0)) return null;
    at += 2;
    let length = b[at];
    while (length !== undefined && length !== 0) {
      at += 1 + length;
      length = b[at];
    }
    if (length === undefined) return null;
    at++;
  }
  if (b[at] !== 0x2c || at + 9 > b.length) return null;
  return {
    width: Math.max(u16le(b, 6), u16le(b, at + 1) + u16le(b, at + 5)),
    height: Math.max(u16le(b, 8), u16le(b, at + 3) + u16le(b, at + 7)),
  };
}

function webpSize(b: Uint8Array): ImageSize | null {
  // RIFF <largo> WEBP <trozo de 4 letras> <largo> …
  if (ascii(b, 12, "VP8X") && b.length >= 30) {
    return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  }
  if (ascii(b, 12, "VP8L") && b.length >= 25 && b[20] === 0x2f) {
    const bits = (b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (
    ascii(b, 12, "VP8 ") &&
    b.length >= 30 &&
    b[23] === 0x9d &&
    b[24] === 0x01 &&
    b[25] === 0x2a
  ) {
    return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  return null;
}

/**
 * El ancho y alto de la imagen según su cabecera, o `null` si la cabecera no se entiende. En un GIF
 * es el lienzo, agrandado por su primer cuadro (`gifSize`); en un PNG o un WebP animado, el lienzo:
 * un cuadro que no cabe hace que el navegador no abra la imagen.
 */
export function imageSizeOf(type: ImageType, b: Uint8Array): ImageSize | null {
  switch (type) {
    case "image/png":
      // La firma, y el primer trozo tiene que ser IHDR: ancho y alto en los bytes 16 a 23.
      return ascii(b, 12, "IHDR") && b.length >= 24
        ? { width: u32be(b, 16), height: u32be(b, 20) }
        : null;
    case "image/gif":
      return gifSize(b);
    case "image/jpeg":
      return jpegSize(b);
    case "image/webp":
      return webpSize(b);
  }
}

/** Si la cabecera dice imagen y no SVG. Es una segunda barrera: manda el contenido. */
function headerSaysImage(value: string | null): boolean {
  if (value === null) return false;
  const type = value.split(";")[0]?.trim().toLowerCase() ?? "";
  return type.startsWith("image/") && !type.includes("svg");
}

async function readCapped(
  response: Response,
  host: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > IMAGE_MAX_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw imageFailure("too_large", host);
  }
  const reader = response.body?.getReader();
  if (reader === undefined) throw imageFailure("not_an_image", host);
  // Cada trozo se copia apenas llega a un solo bloque que crece: guardar los trozos costaba más de
  // 1 GiB de memoria por imagen cuando el otro servidor la manda de a un byte.
  let body = new Uint8Array(64 * 1024);
  let size = 0;
  const stop = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", stop, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw imageFailure("timeout", host);
      if (done) break;
      const needed = size + value.byteLength;
      if (needed > IMAGE_MAX_BYTES) {
        stop();
        throw imageFailure("too_large", host);
      }
      if (needed > body.byteLength) {
        const grown = new Uint8Array(
          Math.min(Math.max(needed, body.byteLength * 2), IMAGE_MAX_BYTES),
        );
        grown.set(body.subarray(0, size));
        body = grown;
      }
      body.set(value, size);
      size = needed;
    }
  } catch (error) {
    if (isAppError(error)) throw error;
    throw imageFailure(signal.aborted ? "timeout" : "unreachable", host);
  } finally {
    signal.removeEventListener("abort", stop);
  }
  // Sin el sobrante: la imagen puede quedar en memoria mientras la esperan.
  return body.slice(0, size);
}

/** Cómo sale como `ImageFailure` un error de la puerta (un `SourceError`). */
function failureOfNetwork(error: unknown, host: string, signal: AbortSignal): AppError {
  if (signal.aborted) return imageFailure("timeout", host);
  if (isAppError(error) && error.code === "source_error") {
    const errorClass = error.details.errorClass;
    if (errorClass === "configuration") return imageFailure("blocked_destination", host);
    if (errorClass === "timeout") return imageFailure("timeout", host);
  }
  return imageFailure("unreachable", host);
}

/**
 * Trae la imagen de `raw` por `network`. `signal` es la de quien pide; el tope de tiempo se suma
 * aquí y vale para todo el camino.
 */
export async function fetchImage(
  network: ConnectorNetwork,
  raw: string,
  options: { readonly signal?: AbortSignal | undefined; readonly timeoutMs?: number } = {},
): Promise<FetchedImage> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? IMAGE_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let url = imageUrlOf(raw);
  for (let hop = 0; ; hop++) {
    const host = url.hostname;
    let response: Response;
    try {
      response = await network.fetch(url, {
        method: "GET",
        headers: REQUEST_HEADERS,
        redirect: "manual",
        signal,
      });
    } catch (error) {
      throw failureOfNetwork(error, host, signal);
    }
    if (REDIRECTS.has(response.status)) {
      await response.body?.cancel().catch(() => {});
      const location = response.headers.get("location");
      if (hop >= IMAGE_MAX_REDIRECTS || location === null) throw imageFailure("bad_status", host);
      let next: string;
      try {
        next = new URL(location, url).href;
      } catch {
        throw imageFailure("bad_status", host);
      }
      url = imageUrlOf(next);
      continue;
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      throw imageFailure("bad_status", host);
    }
    if (!headerSaysImage(response.headers.get("content-type"))) {
      await response.body?.cancel().catch(() => {});
      throw imageFailure("not_an_image", host);
    }
    const body = await readCapped(response, host, signal);
    const type = sniffImageType(body.subarray(0, 16));
    if (type === null) throw imageFailure("not_an_image", host);
    // Antes de guardarla o servirla: una imagen sin tamaño legible no se sirve, y una que mide de
    // más colgaría la pestaña de quien mira al abrirla.
    const size = imageSizeOf(type, body);
    if (size === null || size.width === 0 || size.height === 0) {
      throw imageFailure("not_an_image", host);
    }
    if (size.width * size.height > IMAGE_MAX_PIXELS) throw imageFailure("too_many_pixels", host);
    return { type, body };
  }
}

type ImageNetworkSettings = Parameters<typeof connectorNetworkPolicy>[0] &
  Parameters<typeof connectorInstallation>[0];

/**
 * La regla de la puerta de las imágenes: la de los conectores, pero con las redes privadas y esta
 * máquina cerradas siempre, sin mirar `CONNECTOR_PRIVATE_NETWORKS` (ADR 0212). La dirección pública
 * de la propia máquina la cierra `denyThisMachine`, en `imageNetworkOptions`.
 */
export function imageNetworkPolicy(config: ImageNetworkSettings): NetworkPolicy {
  const { blocked } = connectorNetworkPolicy(config);
  return Object.freeze({ privateNetworks: "deny", blocked });
}

export function imageNetworkOptions(
  config: ImageNetworkSettings,
  logger: Logger,
): GuardedNetworkOptions {
  return {
    policy: imageNetworkPolicy(config),
    installation: connectorInstallation(config),
    onInstallationUnresolved: (problem) =>
      logger.warn("image.installation_unresolved", { ...problem }),
    timeoutMs: IMAGE_TIMEOUT_MS,
    maxRedirects: 0,
    denyThisMachine: true,
  };
}

const holder = globalThis as typeof globalThis & { __mixtoImageNetwork?: ConnectorNetwork };

/**
 * La red de las imágenes, una por proceso. Si ya hay una en el proceso, se usa esa: el recorrido de
 * punta a punta la deja armada antes de que arranque la app (`e2e/origen-de-imagenes.ts`), con un
 * solo origen de prueba, como hace con el registro de conectores. La app no trae otra salida: sin
 * ese arnés, esta es la puerta de producción, cerrada a esta máquina y a la red privada.
 */
export function getImageNetwork(config: AppConfig, logger: Logger): ConnectorNetwork {
  if (holder.__mixtoImageNetwork === undefined) {
    holder.__mixtoImageNetwork = createGuardedNetwork(imageNetworkOptions(config, logger));
  }
  return holder.__mixtoImageNetwork;
}
