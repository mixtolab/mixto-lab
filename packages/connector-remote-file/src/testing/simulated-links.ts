/**
 * Un servidor de archivos por enlace, de mentira y con datos inventados: un servidor HTTP en un
 * puerto que pide el sistema (nunca uno fijo). Responde como cualquier servidor que comparte
 * archivos con quien tiene el enlace:
 *
 * - `GET /compartido/{clave}/{nombre}`: el archivo, con `content-type` y `content-length` (o en
 *   trozos, sin largo, si el archivo lo pide). La clave es lo que hace secreto al enlace: con otra,
 *   el servidor responde 404, como uno que no quiere decir si el archivo existe. Un archivo que no
 *   está, también 404.
 * - `GET /compartido/{clave}/`: la carpeta; no se lista, 403.
 * - `GET /salto/{n}`: una redirección armada por la prueba (`redirect`), al destino que diga.
 *
 * Cualquier método que no sea `GET` responde 405 y se cuenta como una escritura: el conector nunca
 * debería provocar ninguna. Cada petición queda anotada (sin la clave, que se reemplaza por `***`)
 * para que las pruebas miren qué se pidió.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface SimLinkFile {
  readonly bytes: Uint8Array;
  /** El tipo que se anuncia. Por defecto, `text/csv`. */
  readonly contentType?: string;
  /** Entregar en trozos de este tamaño, esperando `delayMs` entre uno y otro. */
  readonly chunkBytes?: number;
  readonly delayMs?: number;
  /** No anunciar el largo (`transfer-encoding: chunked`). */
  readonly unsized?: boolean;
  /** Anunciar una codificación del cuerpo (`content-encoding`), sin aplicarla. */
  readonly contentEncoding?: string;
}

export interface LoggedLinkRequest {
  readonly method: string;
  /** La ruta pedida, con la clave reemplazada por `***`. */
  readonly path: string;
  readonly status: number;
}

export interface LinkStats {
  readonly requests: LoggedLinkRequest[];
  /** Peticiones que siguen en curso (las descargas lentas cuentan mientras entregan). */
  inFlight: number;
  /** Peticiones que no fueron `GET`. */
  writes: number;
  /** Cuántas veces se entregó cada archivo, por nombre. */
  readonly downloads: Map<string, number>;
}

export interface SimulatedLinks {
  /** `http://127.0.0.1:{puerto}`. */
  readonly origin: string;
  /** La clave de la carpeta compartida: el secreto del enlace. */
  readonly key: string;
  /** El enlace a la carpeta, terminado en `/`. Con `key` se arma uno con otra clave. */
  folderLink(key?: string): string;
  /** El enlace a un archivo de la carpeta. */
  fileLink(name: string, key?: string): string;
  /** Pone o reemplaza un archivo de la carpeta. */
  put(name: string, file: SimLinkFile | string): void;
  /** Arma `/salto/{n}`, que redirige a `location` con `status`, y devuelve su dirección. */
  redirect(location: string, status?: number): string;
  /** Se llama antes de entregar cada archivo, con cuántas veces se entregó ya. */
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
  // Una clave inventada en cada arranque, larga como las de un enlace compartido.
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
