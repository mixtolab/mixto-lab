/**
 * API family: a read-only HTTP service that delivers the tables by pages, as the API connector
 * reads them (`GET /v1/tablas/<table>?page=1&limit=1000`, with the records in `datos`). The base
 * address of the connection ends in `/v1`. It asks for a token. It keeps in memory the tables it
 * serves, with a row cap: if they pass it, it does not start. The sales of a large size are loaded
 * into a database or into files.
 */
import { timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Config } from "./config";
import { generate, type Manifest } from "./generate";
import { type Row, TABLES, type TableName } from "./schema";

export const DEFAULT_API_TABLES: readonly TableName[] = ["trafico", "dotacion", "presupuestos"];
export const DEFAULT_API_MAX_ROWS = 600_000;
const MAX_PAGE_SIZE = 10_000;
/** Where the service starts: it is part of the base address of the connection. */
export const API_BASE_PATH = "/v1";

export interface ApiServiceOptions {
  readonly token: string;
  readonly tables?: readonly TableName[];
  readonly maxRows?: number;
}

export interface ApiService {
  readonly manifest: Manifest;
  handle(request: Request): Response;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function wholeNumber(text: string | null, fallback: number): number | null {
  if (text === null) return fallback;
  return /^[1-9]\d{0,8}$/.test(text) ? Number(text) : null;
}

export async function createApiService(
  config: Config,
  options: ApiServiceOptions,
): Promise<ApiService> {
  if (options.token === "") throw new Error("El servicio pide una ficha: no puede ir vacía");
  const maxRows = options.maxRows ?? DEFAULT_API_MAX_ROWS;
  const served = new Map<string, Row[]>(
    (options.tables ?? DEFAULT_API_TABLES).map((name) => [name, []]),
  );
  let held = 0;
  const manifest = await generate(config, {
    async write(table, rows) {
      const kept = served.get(table);
      if (kept === undefined) return;
      held += rows.length;
      if (held > maxRows) {
        throw new Error(
          `Las tablas pedidas pasan de ${maxRows} filas: sirve menos tablas o un tamaño menor`,
        );
      }
      for (const row of rows) kept.push(row);
    },
  });

  const handle = (request: Request): Response => {
    if (!sameText(request.headers.get("authorization") ?? "", `Bearer ${options.token}`)) {
      return json(401, { error: "ficha" });
    }
    if (request.method !== "GET") return json(405, { error: "solo lectura" });
    const url = new URL(request.url);
    if (url.pathname === API_BASE_PATH || url.pathname === `${API_BASE_PATH}/`) {
      return json(200, { tablas: [...served.keys()] });
    }
    const prefix = `${API_BASE_PATH}/tablas/`;
    const name = url.pathname.slice(prefix.length);
    const rows = url.pathname.startsWith(prefix) ? served.get(name) : undefined;
    if (rows === undefined) return json(404, { error: "no existe" });
    const page = wholeNumber(url.searchParams.get("page"), 1);
    const limit = wholeNumber(url.searchParams.get("limit"), 100);
    if (page === null || limit === null || limit > MAX_PAGE_SIZE) {
      return json(400, { error: "page o limit no sirven" });
    }
    const { columns } = TABLES[name as TableName];
    const records = rows
      .slice((page - 1) * limit, page * limit)
      .map((row) => Object.fromEntries(columns.map((column, i) => [column.name, row[i]])));
    return json(200, { datos: records, total: rows.length });
  };
  return { manifest, handle };
}

/** Serves over HTTP on this machine. `host` is the loopback one unless another is asked for. */
export async function listen(
  service: ApiService,
  port: number,
  host = "127.0.0.1",
): Promise<Server> {
  const server = createServer((incoming, outgoing) => {
    const headers = new Headers();
    const { authorization } = incoming.headers;
    if (authorization !== undefined) headers.set("authorization", authorization);
    let response: Response;
    try {
      response = service.handle(
        new Request(new URL(incoming.url ?? "/", "http://servicio.invalid"), {
          method: incoming.method ?? "GET",
          headers,
        }),
      );
    } catch {
      response = json(400, { error: "petición no válida" });
    }
    void response.text().then((body) => {
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(body);
    });
  });
  // A request that does not finish arriving is cut.
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  await new Promise<void>((ready, failed) => {
    server.once("error", failed);
    server.listen(port, host, ready);
  });
  return server;
}
