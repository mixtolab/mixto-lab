/**
 * What the catalog explorer does in the browser, without a screen: build the API addresses and read
 * their answers. Answers arrive over the network and are not taken for granted: what does not have
 * the expected shape is discarded.
 */
import { z } from "zod";
import {
  catalogHintsDto,
  catalogPageDto,
  catalogResourceDto,
  catalogSummaryDto,
} from "./catalog-api";
import type { CatalogColumnsHint, CatalogLookup, CatalogTableHint } from "./sql-autocomplete";

/** How many resources the explorer asks for per page. */
export const EXPLORER_PAGE_SIZE = 50;

/** How long the explorer waits, after the last key, to search. */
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

/** A stable key for a resource path. It serves to remember which are open. */
export function pathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

/** The name shown of a resource: its path with dots. */
export function pathLabel(path: readonly string[]): string {
  return path.join(".");
}

// Over the network dates arrive as text.
const pageSchema = catalogPageDto.extend({ readAt: z.coerce.date() });
const summarySchema = catalogSummaryDto.extend({ readAt: z.coerce.date() });

export type CatalogPageView = z.output<typeof pageSchema>;
export type CatalogSummaryView = z.output<typeof summarySchema>;
export type CatalogResourceView = z.output<typeof catalogResourceDto>;

/**
 * `undefined` if the answer does not have the expected shape; `null` if the catalog was not read.
 */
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

/**
 * Joins a new page to what was already shown, without repeating resources if the source changed.
 */
export function appendPage<T extends { path: readonly string[] }>(
  shown: readonly T[],
  next: readonly T[],
): T[] {
  const seen = new Set(shown.map((item) => pathKey(item.path)));
  return [...shown, ...next.filter((item) => !seen.has(pathKey(item.path)))];
}

// ── The names of the dataset editor (task 31) ───────────────────────────────────────────────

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

/**
 * `undefined` if the answer does not have the expected shape; `null` if the catalog was not read.
 */
export function readCatalogHints(body: unknown): CatalogHintsView | null | undefined {
  const parsed = z.object({ hints: hintsSchema.nullable() }).safeParse(body);
  return parsed.success ? parsed.data.hints : undefined;
}

/**
 * How long what the server answered is remembered: the catalog is a snapshot and changes little.
 */
export const HINTS_MEMORY_MS = 60_000;

/**
 * Where the editor takes the catalog names from. It asks the server the minimum (the tables that
 * match what is typed, and the columns of the tables the query already names) and remembers the
 * answer for a while. If the server refuses (the person does not see the whole connection, or can
 * no longer edit) it stops asking and offers no name; a network failure offers nothing either nor
 * shows it to anyone: completing is a help, not a function saving depends on.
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
