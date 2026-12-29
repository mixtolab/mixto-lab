/**
 * Searching and paginating in a catalog snapshot. It is pure logic, without database or network:
 * the catalog service (`catalog.ts`) uses it over the saved snapshot, and that is why the interface
 * and the agent receive the same.
 *
 * A search is one or more words separated by spaces; a resource matches if each word appears in its
 * name, its path, the comment it has in the source or the name of some column. It does not
 * distinguish capitals or accents. Those that match come out by closeness: first the exact name,
 * then the one that starts with the word, then the one that contains it, and at the end those that
 * match through their columns or their comment. Within each group, by path.
 */
import type { CatalogColumn, CatalogResourceEntry, CatalogSnapshot } from "@mixto/core";

/** How many results a page returns, if nothing else is asked, and the most allowed. */
export const CATALOG_PAGE_DEFAULT = 50;
export const CATALOG_PAGE_MAX = 200;
/** How many groups are listed at most (a group is the first level of the path). */
export const CATALOG_GROUPS_MAX = 500;
/** How many matched columns are named per result. */
const MATCHED_COLUMNS_SHOWN = 3;

/** Text without accents or capitals, to compare. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** A catalog resource without its columns: what is needed to list it. */
export interface CatalogListItem {
  path: string[];
  kind: CatalogResourceEntry["kind"];
  description: string | null;
  rowCount: number | null;
  columnCount: number;
  /** Names of columns that matched the search and are not the resource name. */
  matchedColumns: string[];
}

export interface CatalogGroup {
  name: string;
  count: number;
}

export interface CatalogSearch {
  q?: string;
  /** Only the resources whose first path level is this one. */
  group?: string;
  offset?: number;
  limit?: number;
}

export interface CatalogSearchResult {
  /** How many resources match (without counting the group filter or the page). */
  matched: number;
  /** How many match with the group filter: the total that can be walked through by pages. */
  total: number;
  offset: number;
  limit: number;
  /** The groups of what matches the search, with how many each one has. */
  groups: CatalogGroup[];
  resources: CatalogListItem[];
}

interface Entry {
  resource: CatalogResourceEntry;
  /** The resource name: the last level of its path. */
  name: string;
  /** The full path, with dots. */
  path: string;
  description: string;
  columns: string[];
  group: string | null;
}

/** The snapshot ready to search. It is built once per snapshot. */
export interface CatalogIndex {
  entries: readonly Entry[];
}

function pathOrder(a: Entry, b: Entry): number {
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return 0;
}

export function buildCatalogIndex(snapshot: CatalogSnapshot): CatalogIndex {
  const entries = snapshot.resources.map((resource): Entry => {
    const segments = resource.path.map(fold);
    return {
      resource,
      name: segments.at(-1) ?? "",
      path: segments.join("."),
      description: fold(resource.description ?? ""),
      columns: resource.columns.map((column) => fold(column.name)),
      group: resource.path.length > 1 ? (resource.path[0] ?? null) : null,
    };
  });
  entries.sort(pathOrder);
  return { entries };
}

/** How closely a word matches a resource: lower is better, `null` if it does not match. */
function closeness(entry: Entry, term: string): number | null {
  if (entry.name === term) return 0;
  if (entry.name.startsWith(term)) return 1;
  if (entry.name.includes(term)) return 2;
  if (entry.path.includes(term)) return 3;
  if (entry.columns.some((column) => column.includes(term))) return 4;
  if (entry.description.includes(term)) return 5;
  return null;
}

function matchedColumnsOf(entry: Entry, terms: readonly string[]): string[] {
  if (terms.length === 0) return [];
  const found: string[] = [];
  for (const [i, folded] of entry.columns.entries()) {
    const column: CatalogColumn | undefined = entry.resource.columns[i];
    if (column && terms.some((term) => folded.includes(term))) found.push(column.name);
    if (found.length === MATCHED_COLUMNS_SHOWN) break;
  }
  // If it already matched by the resource name, naming columns adds nothing.
  return terms.every((term) => entry.path.includes(term)) ? [] : found;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function searchCatalog(index: CatalogIndex, search: CatalogSearch): CatalogSearchResult {
  const terms = fold(search.q ?? "")
    .split(/\s+/)
    .filter((term) => term !== "");
  const offset = clampInt(search.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = clampInt(search.limit, CATALOG_PAGE_DEFAULT, 1, CATALOG_PAGE_MAX);

  // Those that match, with their closeness. Without words all match, in path order.
  const found: { entry: Entry; score: number; order: number }[] = [];
  for (const [order, entry] of index.entries.entries()) {
    let score = 0;
    let all = true;
    for (const term of terms) {
      const near = closeness(entry, term);
      if (near === null) {
        all = false;
        break;
      }
      score += near;
    }
    if (all) found.push({ entry, score, order });
  }
  if (terms.length > 0) found.sort((a, b) => a.score - b.score || a.order - b.order);

  const counts = new Map<string, number>();
  for (const { entry } of found) {
    if (entry.group !== null) counts.set(entry.group, (counts.get(entry.group) ?? 0) + 1);
  }
  const groups = [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, CATALOG_GROUPS_MAX)
    .map(([name, count]) => ({ name, count }));

  const inGroup =
    search.group === undefined ? found : found.filter(({ entry }) => entry.group === search.group);
  const resources = inGroup.slice(offset, offset + limit).map(({ entry }): CatalogListItem => {
    const { resource } = entry;
    return {
      path: [...resource.path],
      kind: resource.kind,
      description: resource.description,
      rowCount: resource.rowCount,
      columnCount: resource.columnCount,
      matchedColumns: matchedColumnsOf(entry, terms),
    };
  });
  return { matched: found.length, total: inGroup.length, offset, limit, groups, resources };
}

/** A resource by its exact path, with its columns. */
export function findResource(
  index: CatalogIndex,
  path: readonly string[],
): CatalogResourceEntry | null {
  for (const { resource } of index.entries) {
    if (
      resource.path.length === path.length &&
      resource.path.every((segment, i) => segment === path[i])
    ) {
      return resource;
    }
  }
  return null;
}
