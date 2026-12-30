/**
 * A fake file-by-link server with made-up data: an HTTP server on a port asked from the system
 * (never a fixed one). It answers like any server that shares files with whoever has the link:
 *
 * - `GET /compartido/{key}/{name}`: the file, with `content-type` and `content-length` (or in
 *   chunks, without length, if the file asks). The key is what makes the link secret: with another,
 *   the server answers 404, like one that does not want to say whether the file exists. A file that is not
 *   there, 404 too.
 * - `GET /compartido/{key}/`: the folder; it is not listed, 403.
 * - `GET /salto/{n}`: a redirect built by the test (`redirect`), to the destination it says.
 *
 * Any method that is not `GET` answers 405 and is counted as a write: the connector should never
 * cause any. Each request is noted (without the key, which is replaced by `***`) so the tests look
 * at what was asked.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface SimLinkFile {
  readonly bytes: Uint8Array;
  /** The type announced. By default, `text/csv`. */
  readonly contentType?: string;
  /** Deliver in chunks of this size, waiting `delayMs` between one and the other. */
  readonly chunkBytes?: number;
  readonly delayMs?: number;
  /** Do not announce the length (`transfer-encoding: chunked`). */
  readonly unsized?: boolean;
  /** Announce an encoding of the body (`content-encoding`), without applying it. */
  readonly contentEncoding?: string;
}

export interface LoggedLinkRequest {
  readonly method: string;
  /** The path asked, with the key replaced by `***`. */
  readonly path: string;
  readonly status: number;
}

export interface LinkStats {
  readonly requests: LoggedLinkRequest[];
  /** Requests still in progress (slow downloads count while delivering). */
  inFlight: number;
  /** Requests that were not `GET`. */
  writes: number;
  /** How many times each file was delivered, by name. */
  readonly downloads: Map<string, number>;
}

export interface SimulatedLinks {
  /** `http://127.0.0.1:{port}`. */
  readonly origin: string;
  /** The key of the shared folder: the link's secret. */
  readonly key: string;
  /** The link to the folder, ending in `/`. With `key` one with another key is built. */
  folderLink(key?: string): string;
  /** The link to a file of the folder. */
  fileLink(name: string, key?: string): string;
  /** Puts or replaces a file of the folder. */
  put(name: string, file: SimLinkFile | string): void;
  /** Builds `/salto/{n}`, which redirects to `location` with `status`, and returns its address. */
  redirect(location: string, status?: number): string;
  /** Called before delivering each file, with how many times it was already delivered. */
  onDownload: ((name: string, delivered: number) => void) | null;
  readonly stats: LinkStats;
  close(): Promise<void>;
}

const encoder = new TextEncoder();

function asFile(file: SimLinkFile | string): SimLinkFile {
  return typeof file === "string" ? { bytes: encoder.encode(file) } : file;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startSimulatedLinks(): Promise<SimulatedLinks> {
  // A key made up on each startup, long like those of a shared link.
  const key = randomBytes(18).toString("base64url");
  const files = new Map<string, SimLinkFile>();
  const redirects: { location: string; status: number }[] = [];
  const stats: LinkStats = { requests: [], inFlight: 0, writes: 0, downloads: new Map() };
  let origin = "";

  const sim: SimulatedLinks = {
    get origin() {
      return origin;
    },
    key,
    folderLink: (other = key) => `${origin}/compartido/${other}/`,
    fileLink: (name, other = key) =>
      `${origin}/compartido/${other}/${name.split("/").map(encodeURIComponent).join("/")}`,
    put(name, file) {
      files.set(name, asFile(file));
    },
    redirect(location, status = 302) {
      redirects.push({ location, status });
      return `${origin}/salto/${redirects.length - 1}`;
    },
    onDownload: null,
    stats,
    close: () => close(),
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<number> {
    const url = new URL(request.url ?? "/", "http://sim.invalid");
    if (request.method !== "GET") {
      stats.writes += 1;
      response.writeHead(405, { allow: "GET" }).end();
      return 405;
    }
    const jump = /^\/salto\/(\d+)$/.exec(url.pathname);
    if (jump) {
      const target = redirects[Number(jump[1])];
      if (target === undefined) {
        response.writeHead(404).end();
        return 404;
      }
      response.writeHead(target.status, { location: target.location }).end();
      return target.status;
    }
    const shared = /^\/compartido\/([^/]+)\/(.*)$/.exec(url.pathname);
    if (!shared || shared[1] !== key) {
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return 404;
    }
    const rest = shared[2] ?? "";
    if (rest === "" || rest.endsWith("/")) {
      response.writeHead(403, { "content-type": "text/plain" }).end("Listing is not allowed");
      return 403;
    }
    let name: string;
    try {
      name = rest.split("/").map(decodeURIComponent).join("/");
    } catch {
      response.writeHead(400).end();
      return 400;
    }
    const delivered = stats.downloads.get(name) ?? 0;
    sim.onDownload?.(name, delivered);
    const file = files.get(name);
    if (file === undefined) {
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return 404;
    }
    stats.downloads.set(name, delivered + 1);
    const headers: Record<string, string> = {
      "content-type": file.contentType ?? "text/csv; charset=utf-8",
    };
    if (file.unsized !== true) headers["content-length"] = String(file.bytes.byteLength);
    if (file.contentEncoding !== undefined) headers["content-encoding"] = file.contentEncoding;
    response.writeHead(200, headers);
    const size = Math.max(1, file.chunkBytes ?? file.bytes.byteLength);
    for (let from = 0; from < file.bytes.byteLength; from += size) {
      if (response.destroyed) return 200;
      if (from > 0 && file.delayMs !== undefined) await wait(file.delayMs);
      if (response.destroyed) return 200;
      response.write(file.bytes.subarray(from, from + size));
    }
    response.end();
    return 200;
  }

  const server: Server = createServer((request, response) => {
    stats.inFlight += 1;
    let counted = true;
    const done = () => {
      if (!counted) return;
      counted = false;
      stats.inFlight -= 1;
    };
    response.on("close", done);
    const path = (request.url ?? "/").split("?")[0]?.replaceAll(key, "***") ?? "/";
    handle(request, response)
      .then((status) => stats.requests.push({ method: request.method ?? "", path, status }))
      .catch(() => {
        if (!response.headersSent) response.writeHead(500).end();
        else response.destroy();
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  origin = `http://127.0.0.1:${address.port}`;

  function close(): Promise<void> {
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  return sim;
}
