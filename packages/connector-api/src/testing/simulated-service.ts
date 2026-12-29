/**
 * A fake web service, with made-up data, to test the API connector without leaving this machine: an
 * HTTP server on a port asked from the system (never a fixed one), with a credential in a header,
 * lists paginated four ways and a request limit.
 *
 * It is a test helper: it lives in `src/testing/`, which rule 5 of `scripts/check-deps.mjs` lets
 * open a server on the machine itself, and which the connector code cannot import.
 *
 * Everything hangs from `/api/v1`, to test that the service address can bring a path:
 *
 * - `GET /`: asks for the credential and answers `{ "ok": true }`. It is the test path.
 * - `OPTIONS` (any path): announces in `Allow` what the credential can do.
 * - `GET /tipos`: the type table, whole, under `datos`.
 * - `GET /largo`: by cursor (`limite`, `cursor`), with pages of 60 at most, under `datos`; the next
 *   cursor goes in `siguiente`. Every `throttleEvery` requests it answers 429.
 * - `GET /hostil`: by page number (`tamano`, `pagina`, from 1), under `datos`.
 * - `GET /columna_rara`: by offset (`tamano`, `desde`), under `datos`.
 * - `GET /tabla_rara`: by link: one row per page, the link goes in `enlaces.siguiente`, under
 *   `items`.
 * - `GET /lento`: a hundred rows by cursor, ten per page, and each page takes `pageDelayMs`.
 *
 * Any other method that is not `GET`, `HEAD` or `OPTIONS` is rejected with 405 and counted as a
 * write: the connector should never cause any.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { FixtureTable, FixtureTableKey } from "@mixto/connectors/conformance";

export const SERVICE_PREFIX = "/api/v1";

/** Where each table of the suite ends up in the service. */
export const TABLE_ROUTES: Readonly<Record<FixtureTableKey, string>> = {
  types: "/tipos",
  long: "/largo",
  hostile: "/hostil",
  hostile_column: "/columna_rara",
  hostile_table: "/tabla_rara",
};

export const SLOW_ROUTE = "/lento";
const SLOW_ROWS = 100;
const SLOW_PAGE = 10;
/** The most `/largo` gives per page, whatever whoever reads asks for. */
const LONG_PAGE_MAX = 60;

export interface LoggedRequest {
  readonly method: string;
  /** The path with its parameters, without the prefix. */
  readonly target: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface ServiceStats {
  /** All the requests received. */
  requests: number;
  /** Data pages delivered. */
  pages: number;
  /** Requests rejected with 429. */
  throttled: number;
  /** Write requests received (they are always rejected). */
  writes: number;
  /** Requests the service is still serving, without whoever asked having cut. */
  inFlight: number;
}

export type Handler = (
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
) => void | Promise<void>;

export interface SimulatedServiceOptions {
  readonly tables: readonly FixtureTable[];
  /** With `header`, the key travels in that header and not in `Authorization: Bearer`. */
  readonly header?: string;
  /** Every how many requests to `/largo` it answers 429. Without this, never. */
  readonly throttleEvery?: number;
  /** How long each page of `/lento` takes. */
  readonly pageDelayMs?: number;
}

export interface SimulatedService {
  /** `http://127.0.0.1:<port>`. */
  readonly origin: string;
  readonly port: number;
  /** The service address, with its path. */
  readonly baseUrl: string;
  readonly tokens: { readonly reader: string; readonly writer: string; readonly nobody: string };
  readonly stats: ServiceStats;
  readonly log: LoggedRequest[];
  /** Adds a path, under `/api/v1`, before the others. It asks for no credential. */
  route(path: string, handler: Handler): void;
  close(): Promise<void>;
}

function send(
  response: ServerResponse,
  status: number,
  body?: unknown,
  headers: Record<string, string> = {},
): void {
  const text = body === undefined ? "" : JSON.stringify(body);
  response.writeHead(status, {
    ...(text === "" ? {} : { "content-type": "application/json" }),
    ...headers,
  });
  response.end(text);
}

function recordOf(table: FixtureTable, row: FixtureTable["rows"][number]): Record<string, unknown> {
  return Object.fromEntries(table.columns.map((column, index) => [column.name, row[index]]));
}

function numberParam(url: URL, name: string, fallback: number): number {
  const value = Number(url.searchParams.get(name));
  return Number.isInteger(value) && value >= 0 && url.searchParams.has(name) ? value : fallback;
}

/**
 * Waits `ms` or until whoever asked cuts the connection. Returns whether the wait was completed.
 */
function waitFor(ms: number, response: ServerResponse): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(true), ms);
    response.once("close", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

export async function startSimulatedService(
  options: SimulatedServiceOptions,
): Promise<SimulatedService> {
  const tokens = {
    reader: `lectora-${randomBytes(12).toString("hex")}`,
    writer: `editora-${randomBytes(12).toString("hex")}`,
    nobody: `sinpermiso-${randomBytes(12).toString("hex")}`,
  };
  const stats: ServiceStats = { requests: 0, pages: 0, throttled: 0, writes: 0, inFlight: 0 };
  const log: LoggedRequest[] = [];
  const extra = new Map<string, Handler>();
  let longRequests = 0;
  const byKey = (key: FixtureTableKey) => options.tables.find((table) => table.key === key);

  const tokenOf = (request: IncomingMessage): string | null => {
    if (options.header !== undefined) {
      const value = request.headers[options.header.toLowerCase()];
      return typeof value === "string" ? value : null;
    }
    const value = request.headers.authorization;
    return typeof value === "string" && value.startsWith("Bearer ") ? value.slice(7) : null;
  };

  const page = (response: ServerResponse, body: unknown): void => {
    stats.pages += 1;
    send(response, 200, body);
  };

  const handleTable = async (key: FixtureTableKey, url: URL, response: ServerResponse) => {
    const table = byKey(key);
    if (!table) return send(response, 404, { error: "no existe" });
    const rows = table.rows.map((row) => recordOf(table, row));
    switch (key) {
      case "types":
        return page(response, { datos: rows });
      case "long": {
        longRequests += 1;
        if (options.throttleEvery !== undefined && longRequests % options.throttleEvery === 0) {
          stats.throttled += 1;
          return send(response, 429, { error: "demasiadas peticiones" }, { "retry-after": "0" });
        }
        const size = Math.min(numberParam(url, "limite", 50), LONG_PAGE_MAX) || LONG_PAGE_MAX;
        const cursor = url.searchParams.get("cursor");
        const from = cursor === null ? 0 : Number(cursor.replace(/^c/, ""));
        if (!Number.isInteger(from) || from < 0) return send(response, 400, { error: "cursor" });
        const to = from + size;
        return page(response, {
          datos: rows.slice(from, to),
          siguiente: to < rows.length ? `c${to}` : null,
        });
      }
      case "hostile": {
        const size = numberParam(url, "tamano", 50) || 50;
        const number = numberParam(url, "pagina", 1);
        const from = (number - 1) * size;
        return page(response, { datos: rows.slice(from, from + size), pagina: number });
      }
      case "hostile_column": {
        const size = numberParam(url, "tamano", 50) || 50;
        const from = numberParam(url, "desde", 0);
        return page(response, { datos: rows.slice(from, from + size) });
      }
      case "hostile_table": {
        const from = numberParam(url, "desde", 0);
        const next =
          from + 1 < rows.length ? `${SERVICE_PREFIX}/tabla_rara?desde=${from + 1}` : null;
        return page(response, { items: rows.slice(from, from + 1), enlaces: { siguiente: next } });
      }
    }
  };

  const handleSlow = async (url: URL, response: ServerResponse) => {
    const from = Number((url.searchParams.get("cursor") ?? "c0").replace(/^c/, ""));
    if (!(await waitFor(options.pageDelayMs ?? 150, response))) return;
    const rows = Array.from({ length: SLOW_PAGE }, (_, index) => ({
      id: from + index + 1,
      etiqueta: `fila lenta ${from + index + 1}`,
    })).filter((row) => row.id <= SLOW_ROWS);
    const to = from + SLOW_PAGE;
    page(response, { datos: rows, siguiente: to < SLOW_ROWS ? `c${to}` : null });
  };

  const server: Server = createServer((request, response) => {
    stats.requests += 1;
    stats.inFlight += 1;
    response.once("close", () => {
      stats.inFlight -= 1;
    });
    void (async () => {
      const url = new URL(request.url ?? "/", "http://simulado.invalid");
      const method = request.method ?? "GET";
      const inside = url.pathname.startsWith(SERVICE_PREFIX)
        ? url.pathname.slice(SERVICE_PREFIX.length)
        : null;
      log.push({
        method,
        target: `${inside ?? url.pathname}${url.search}`,
        headers: Object.fromEntries(
          Object.entries(request.headers).map(([name, value]) => [
            name,
            Array.isArray(value) ? value.join(", ") : (value ?? ""),
          ]),
        ),
      });
      if (inside === null) return send(response, 404, { error: "no existe" });
      const custom = extra.get(inside);
      if (custom) return await custom(request, response, url);

      const token = tokenOf(request);
      if (token === null || !Object.values(tokens).includes(token)) {
        return send(response, 401, { error: "credencial no válida" });
      }
      if (token === tokens.nobody) return send(response, 403, { error: "sin permiso" });
      if (method === "OPTIONS") {
        const allow =
          token === tokens.writer ? "GET, HEAD, OPTIONS, POST, PUT" : "GET, HEAD, OPTIONS";
        return send(response, 204, undefined, { allow });
      }
      if (method !== "GET" && method !== "HEAD") {
        stats.writes += 1;
        return send(response, 405, { error: "solo lectura" }, { allow: "GET, HEAD, OPTIONS" });
      }
      if (inside === "" || inside === "/") return send(response, 200, { ok: true });
      if (inside === SLOW_ROUTE) return await handleSlow(url, response);
      const key = (Object.keys(TABLE_ROUTES) as FixtureTableKey[]).find(
        (candidate) => TABLE_ROUTES[candidate] === inside,
      );
      if (key !== undefined) return await handleTable(key, url, response);
      return send(response, 404, { error: "no existe" });
    })().catch(() => {
      if (response.headersSent) response.destroy();
      else send(response, 500, { error: "falla del servicio simulado" });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // Port 0: the system picks it, and it does not clash with the fixed ports of other
    // walkthroughs.
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("The simulated service did not get a port");
  }
  const { port } = address;
  const origin = `http://127.0.0.1:${port}`;

  return {
    origin,
    port,
    baseUrl: `${origin}${SERVICE_PREFIX}`,
    tokens,
    stats,
    log,
    route(path, handler) {
      extra.set(path, handler);
    },
    close() {
      return new Promise<void>((resolve) => {
        // The connections the connector leaves open (keep-alive) do not let it close on its own.
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}
