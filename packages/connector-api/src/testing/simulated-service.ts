/**
 * Un servicio web de mentira, con datos inventados, para probar el conector de API sin salir de
 * esta máquina: un servidor HTTP en un puerto que pide el sistema (nunca uno fijo), con una
 * credencial en una cabecera, listas paginadas de cuatro maneras y un límite de peticiones.
 *
 * Es una ayuda de prueba: vive en `src/testing/`, que la regla 5 de `scripts/check-deps.mjs`
 * deja abrir un servidor en la propia máquina, y que el código del conector no puede importar.
 *
 * Todo cuelga de `/api/v1`, para probar que la dirección del servicio puede traer una ruta:
 *
 * - `GET /`: pide la credencial y responde `{ "ok": true }`. Es la ruta de prueba.
 * - `OPTIONS` (cualquier ruta): anuncia en `Allow` lo que la credencial puede hacer.
 * - `GET /tipos`: la tabla de tipos, entera, bajo `datos`.
 * - `GET /largo`: por cursor (`limite`, `cursor`), con páginas de 60 como mucho, bajo `datos`; el
 *   cursor de la siguiente va en `siguiente`. Cada `throttleEvery` peticiones responde 429.
 * - `GET /hostil`: por número de página (`tamano`, `pagina`, desde 1), bajo `datos`.
 * - `GET /columna_rara`: por desplazamiento (`tamano`, `desde`), bajo `datos`.
 * - `GET /tabla_rara`: por enlace: una fila por página, el enlace va en `enlaces.siguiente`, bajo
 *   `items`.
 * - `GET /lento`: cien filas por cursor, diez por página, y cada página tarda `pageDelayMs`.
 *
 * Cualquier otro método que no sea `GET`, `HEAD` u `OPTIONS` se rechaza con 405 y se cuenta como
 * una escritura: el conector nunca debería provocar ninguna.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { FixtureTable, FixtureTableKey } from "@mixto/connectors/conformance";

export const SERVICE_PREFIX = "/api/v1";

/** Dónde queda cada tabla de la suite en el servicio. */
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
/** Lo más que da `/largo` por página, pida lo que pida quien lee. */
const LONG_PAGE_MAX = 60;

export interface LoggedRequest {
  readonly method: string;
  /** La ruta con sus parámetros, sin el prefijo. */
  readonly target: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface ServiceStats {
  /** Todas las peticiones recibidas. */
  requests: number;
  /** Páginas de datos entregadas. */
  pages: number;
  /** Peticiones rechazadas con 429. */
  throttled: number;
  /** Peticiones de escritura recibidas (siempre se rechazan). */
  writes: number;
  /** Peticiones que el servicio sigue atendiendo, sin que quien pidió haya cortado. */
  inFlight: number;
}

export type Handler = (
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
) => void | Promise<void>;

export interface SimulatedServiceOptions {
  readonly tables: readonly FixtureTable[];
  /** Con `header`, la clave viaja en esa cabecera y no en `Authorization: Bearer`. */
  readonly header?: string;
  /** Cada cuántas peticiones a `/largo` responde 429. Sin esto, nunca. */
  readonly throttleEvery?: number;
  /** Lo que tarda cada página de `/lento`. */
  readonly pageDelayMs?: number;
}

export interface SimulatedService {
  /** `http://127.0.0.1:<puerto>`. */
  readonly origin: string;
  readonly port: number;
  /** La dirección del servicio, con su ruta. */
  readonly baseUrl: string;
  readonly tokens: { readonly reader: string; readonly writer: string; readonly nobody: string };
  readonly stats: ServiceStats;
  readonly log: LoggedRequest[];
  /** Suma una ruta, bajo `/api/v1`, antes que las demás. No pide credencial. */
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

/** Espera `ms` o hasta que quien pidió corte la conexión. Devuelve si la espera se cumplió. */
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
    // Puerto 0: lo elige el sistema, y no choca con los puertos fijos de otros recorridos.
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
        // Las conexiones que el conector deja abiertas (keep-alive) no dejan cerrar solas.
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}
