/**
 * Bringing an image from another origin through the server (ADR 0212). What it promises:
 *
 * - Only `https` to port 443, without user or password, on each hop (redirects included, at most
 *   3).
 * - It goes out through a network gateway of its own (`imageNetworkOptions`), more closed than that
 *   of the connectors: private networks and this machine are never reached.
 * - The request carries nothing of whoever looks: only `accept` and a fixed `user-agent`.
 * - Only PNG, JPEG, GIF or WebP, recognized by their first bytes. Not SVG.
 * - Size cap (it is cut on going over) and time cap (for everything, redirects included).
 * - Pixel cap, read from the image header before saving or serving it.
 *
 * No error carries the address: at most the server.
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
 * The most an image can measure, width by height. What weighs on the browser of whoever looks is
 * the opened image (about 4 bytes per pixel), not the file: a PNG of a few KiB can open into
 * hundreds of MiB. 40 million is a large phone photo.
 */
export const IMAGE_MAX_PIXELS = 40_000_000;

/** Why an image was not fetched. It travels in `details.reason` of a `source_error`. */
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

/** Width and height in pixels, as the image header says them. */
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
 * The address as it is going to be requested, or the rejection. It only checks the shape: the
 * target is checked by the gateway, after resolving the name.
 *
 * Only the `https` port (443), without exceptions: whoever writes the address (an author, or any
 * row of a source) receives the reason for a rejection (`unreachable`, `timeout`, `bad_status`),
 * and with other ports they could use the app to probe which services a public server has open,
 * from the installation's IP. Public images are served on 443.
 */
export function imageUrlOf(raw: string): URL {
  if (raw.length > IMAGE_URL_MAX_CHARS) throw imageFailure("not_https");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // The `URL` error brings the whole address: it is not kept as cause (ADR 0025).
    throw imageFailure("not_https");
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    throw imageFailure("not_https", url.hostname);
  }
  // `URL` leaves the default port empty: `https://x:443/` arrives here as `""`.
  if (url.port !== "") throw imageFailure("bad_port", url.hostname);
  return url;
}

/** The type of an image by its first bytes, or `null` if it is not one of those accepted. */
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

/** The JPEG markers that open a frame (SOF0…SOF15) and bring its width and height. */
const JPEG_FRAMES = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function jpegSize(b: Uint8Array): ImageSize | null {
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1] ?? 0;
    // Padding bytes between markers.
    if (marker === 0xff) {
      at++;
      continue;
    }
    // Before the frame there is nothing else: `FF 00` is for libjpeg (the one the browser uses)
    // garbage that it skips looking for the next `FF`, and codes 02 to BF are unknown to it.
    // Reading them as a chunk with length let the real size be hidden behind a fake one (review).
    if (marker < 0xc0 && marker !== 0x01) return null;
    // Markers without length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    // The image starts or the file ends without having said its size.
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
 * The canvas of a GIF, counting its first frame: the browser enlarges the canvas if that frame does
 * not fit, so a file that says 1×1 can open as 65535×65535 (review). The following frames are
 * clipped to the canvas. At anything a decoder could read differently before the first frame,
 * `null`.
 */
function gifSize(b: Uint8Array): ImageSize | null {
  if (b.length < 13) return null;
  const flags = b[10] ?? 0;
  // The header, and the common palette if there is one.
  let at = 13 + (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);
  // Extensions (21) up to the descriptor of the first frame (2C).
  while (b[at] === 0x21) {
    // The graphic control measures 4 and no more: Firefox reads 4 even if it says less.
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
  // RIFF <length> WEBP <4-letter chunk> <length> …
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
 * The width and height of the image according to its header, or `null` if the header is not
 * understood. In a GIF it is the canvas, enlarged by its first frame (`gifSize`); in an animated
 * PNG or WebP, the canvas: a frame that does not fit makes the browser not open the image.
 */
export function imageSizeOf(type: ImageType, b: Uint8Array): ImageSize | null {
  switch (type) {
    case "image/png":
      // The signature, and the first chunk has to be IHDR: width and height in bytes 16 to 23.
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

/** Whether the header says image and not SVG. It is a second barrier: the content rules. */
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
  // Each chunk is copied as soon as it arrives into a single block that grows: keeping the chunks
  // cost more than 1 GiB of memory per image when the other server sends it one byte at a time.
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
  // Without the leftover: the image may stay in memory while it is waited for.
  return body.slice(0, size);
}

/** How an error of the gateway (a `SourceError`) comes out as `ImageFailure`. */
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
 * Brings the image of `raw` through `network`. `signal` is that of whoever asks; the time cap is
 * added here and holds for the whole way.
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
    // Before saving or serving it: an image without a readable size is not served, and one that
    // measures too much would hang the tab of whoever looks on opening it.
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
 * The rule of the image gateway: that of the connectors, but with private networks and this machine
 * always closed, without looking at `CONNECTOR_PRIVATE_NETWORKS` (ADR 0212). The public address of
 * the machine itself is closed by `denyThisMachine`, in `imageNetworkOptions`.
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
 * The image network, one per process. If there is already one in the process, that one is used: the
 * end-to-end walkthrough leaves it built before the app starts (`e2e/origen-de-imagenes.ts`), with
 * a single test origin, as it does with the connector registry. The app brings no other way out:
 * without that harness, this is the production gateway, closed to this machine and to the private
 * network.
 */
export function getImageNetwork(config: AppConfig, logger: Logger): ConnectorNetwork {
  if (holder.__mixtoImageNetwork === undefined) {
    holder.__mixtoImageNetwork = createGuardedNetwork(imageNetworkOptions(config, logger));
  }
  return holder.__mixtoImageNetwork;
}
