/**
 * Lo que el explorador del catálogo hace en el navegador, sin pantalla: armar las direcciones de
 * la API y leer sus respuestas. Las respuestas llegan por la red y no se dan por buenas: lo que
 * no tiene la forma esperada se descarta.
 */
import { z } from "zod";
import {
  catalogHintsDto,
  catalogPageDto,
  catalogResourceDto,
  catalogSummaryDto,
} from "./catalog-api";
import type { CatalogColumnsHint, CatalogLookup, CatalogTableHint } from "./sql-autocomplete";

/** Cuántos recursos pide el explorador por página. */
export const EXPLORER_PAGE_SIZE = 50;

/** Cuánto espera el explorador, tras la última tecla, para buscar. */
export const SEARCH_DEBOUNCE_MS = 250;

function base(slug: string, connectionId: string): string {
  return `/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connectionId)}/catalog`;
}

export interface CatalogListRequest {
  q: string;
  group: string | null;
  offset: number;
  limit?: number;
}

export function catalogListUrl(slug: string, connectionId: string, req: CatalogListRequest) {
  const params = new URLSearchParams();
  const q = req.q.trim();
  if (q !== "") params.set("q", q);
  if (req.group !== null) params.set("group", req.group);
  if (req.offset > 0) params.set("offset", String(req.offset));
  params.set("limit", String(req.limit ?? EXPLORER_PAGE_SIZE));
  return `${base(slug, connectionId)}?${params}`;
}

export function catalogResourceUrl(slug: string, connectionId: string, path: readonly string[]) {
  return `${base(slug, connectionId)}/resource?${new URLSearchParams({ path: JSON.stringify(path) })}`;
}

export function catalogRefreshUrl(slug: string, connectionId: string) {
  return `${base(slug, connectionId)}/refresh`;
}

/** Una clave estable para una ruta de recurso. Sirve para recordar cuáles están abiertos. */
export function pathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

/** El nombre que se muestra de un recurso: su ruta con puntos. */
export function pathLabel(path: readonly string[]): string {
  return path.join(".");
}

// Por la red las fechas llegan como texto.
const pageSchema = catalogPageDto.extend({ readAt: z.coerce.date() });
const summarySchema = catalogSummaryDto.extend({ readAt: z.coerce.date() });

export type CatalogPageView = z.output<typeof pageSchema>;
export type CatalogSummaryView = z.output<typeof summarySchema>;
export type CatalogResourceView = z.output<typeof catalogResourceDto>;

/** `undefined` si la respuesta no tiene la forma esperada; `null` si el catálogo no se leyó. */
export function readCatalogPage(body: unknown): CatalogPageView | null | undefined {
  const parsed = z.object({ catalog: pageSchema.nullable() }).safeParse(body);
  return parsed.success ? parsed.data.catalog : undefined;
}

export function readCatalogSummary(body: unknown): CatalogSummaryView | undefined {
  const parsed = z.object({ catalog: summarySchema }).safeParse(body);
  return parsed.success ? parsed.data.catalog : undefined;
}

export function readCatalogResource(body: unknown): CatalogResourceView | undefined {
  const parsed = z.object({ resource: catalogResourceDto }).safeParse(body);
  return parsed.success ? parsed.data.resource : undefined;
}

/** Junta una página nueva a lo que ya se mostraba, sin repetir recursos si la fuente cambió. */
export function appendPage<T extends { path: readonly string[] }>(
  shown: readonly T[],
  next: readonly T[],
): T[] {
  const seen = new Set(shown.map((item) => pathKey(item.path)));
  return [...shown, ...next.filter((item) => !seen.has(pathKey(item.path)))];
}

// ── Los nombres del editor de datasets (tarea 31) ───────────────────────────────────────────────

const hintsSchema = catalogHintsDto.extend({ readAt: z.coerce.date() });
export type CatalogHintsView = z.output<typeof hintsSchema>;

export function catalogHintsUrl(
  slug: string,
  connectionId: string,
  request: { q?: string; tables?: readonly (readonly string[])[] },
): string {
  const params = new URLSearchParams();
  const q = request.q?.trim() ?? "";
  if (q !== "") params.set("q", q);
  if (request.tables !== undefined && request.tables.length > 0) {
    params.set("tables", JSON.stringify(request.tables));
  }
  return `${base(slug, connectionId)}/hints?${params}`;
}

/** `undefined` si la respuesta no tiene la forma esperada; `null` si el catálogo no se leyó. */
export function readCatalogHints(body: unknown): CatalogHintsView | null | undefined {
  const parsed = z.object({ hints: hintsSchema.nullable() }).safeParse(body);
  return parsed.success ? parsed.data.hints : undefined;
}

/** Cuánto se recuerda lo que respondió el servidor: el catálogo es una foto y cambia poco. */
export const HINTS_MEMORY_MS = 60_000;

/**
 * De dónde saca el editor los nombres del catálogo. Pregunta al servidor lo mínimo (las tablas que
 * calzan con lo escrito, y las columnas de las tablas que la consulta ya nombra) y recuerda la
 * respuesta un rato. Si el servidor se niega (la persona no ve toda la conexión, o ya no puede
 * editar) deja de preguntar y no ofrece ningún nombre; un fallo de red tampoco ofrece nada ni se
 * lo muestra a nadie: completar es una ayuda, no una función de la que dependa guardar.
 */
export function createCatalogLookup(
  slug: string,
  connectionId: string,
  options: { fetcher?: typeof fetch; now?: () => number } = {},
): CatalogLookup {
  const fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => Date.now());
  let denied = false;
  const tablesMemory = new Map<string, { at: number; tables: CatalogTableHint[] }>();
  const columnsMemory = new Map<string, { at: number; columns: CatalogColumnsHint }>();

  async function ask(request: Parameters<typeof catalogHintsUrl>[2]) {
    if (denied) return null;
    try {
      const response = await fetcher(catalogHintsUrl(slug, connectionId, request), {
        headers: { accept: "application/json" },
      });
      if (response.status === 403 || response.status === 404) {
        denied = true;
        return null;
      }
      if (!response.ok) return null;
      return readCatalogHints(await response.json()) ?? null;
    } catch {
      return null;
    }
  }

  return {
    async tables(query) {
      const key = query.trim().toLowerCase();
      const known = tablesMemory.get(key);
      if (known && now() - known.at < HINTS_MEMORY_MS) return known.tables;
      const hints = await ask({ q: query });
      if (hints === null) return [];
      tablesMemory.set(key, { at: now(), tables: hints.tables });
      return hints.tables;
    },
    async columns(paths) {
      const keyOf = (path: readonly string[]) => pathKey(path);
      const missing = paths.filter((path) => {
        const known = columnsMemory.get(keyOf(path));
        return !known || now() - known.at >= HINTS_MEMORY_MS;
      });
      if (missing.length > 0) {
        const hints = await ask({ tables: missing });
        if (hints !== null) {
          for (const resource of hints.resources) {
            columnsMemory.set(keyOf(resource.path), { at: now(), columns: resource });
          }
        }
      }
      return paths.flatMap((path) => {
        const known = columnsMemory.get(keyOf(path));
        return known ? [known.columns] : [];
      });
    },
  };
}
