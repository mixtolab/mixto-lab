/**
 * Buscar y paginar en la foto de un catálogo. Es lógica pura, sin base ni red: la usa el servicio
 * del catálogo (`catalog.ts`) sobre la foto guardada, y por eso la interfaz y el agente reciben
 * lo mismo.
 *
 * Una búsqueda son una o más palabras separadas por espacios; un recurso calza si cada palabra
 * aparece en su nombre, su ruta, el comentario que tiene en la fuente o el nombre de alguna
 * columna. No distingue mayúsculas ni tildes. Los que calzan salen por cercanía: primero el
 * nombre exacto, después el que empieza por la palabra, después el que la contiene, y al final
 * los que calzan por sus columnas o su comentario. Dentro de cada grupo, por ruta.
 */
import type { CatalogColumn, CatalogResourceEntry, CatalogSnapshot } from "@mixto/core";

/** Cuántos resultados devuelve una página, si no se pide otra cosa, y lo más que se permite. */
export const CATALOG_PAGE_DEFAULT = 50;
export const CATALOG_PAGE_MAX = 200;
/** Cuántos grupos se listan como máximo (un grupo es el primer nivel de la ruta). */
export const CATALOG_GROUPS_MAX = 500;
/** Cuántas columnas que calzaron se nombran por resultado. */
const MATCHED_COLUMNS_SHOWN = 3;

/** Texto sin tildes ni mayúsculas, para comparar. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Un recurso del catálogo sin sus columnas: lo que hace falta para listarlo. */
export interface CatalogListItem {
  path: string[];
  kind: CatalogResourceEntry["kind"];
  description: string | null;
  rowCount: number | null;
  columnCount: number;
  /** Nombres de columnas que calzaron con la búsqueda y no son el nombre del recurso. */
  matchedColumns: string[];
}

export interface CatalogGroup {
  name: string;
  count: number;
}

export interface CatalogSearch {
  q?: string;
  /** Solo los recursos cuyo primer nivel de ruta es éste. */
  group?: string;
  offset?: number;
  limit?: number;
}

export interface CatalogSearchResult {
  /** Cuántos recursos calzan (sin contar el filtro de grupo ni la página). */
  matched: number;
  /** Cuántos calzan con el filtro de grupo: el total que se puede recorrer por páginas. */
  total: number;
  offset: number;
  limit: number;
  /** Los grupos de lo que calza con la búsqueda, con cuántos tiene cada uno. */
  groups: CatalogGroup[];
  resources: CatalogListItem[];
}

interface Entry {
  resource: CatalogResourceEntry;
  /** El nombre del recurso: el último nivel de su ruta. */
  name: string;
  /** La ruta completa, con puntos. */
  path: string;
  description: string;
  columns: string[];
  group: string | null;
}

/** La foto lista para buscar. Se arma una vez por foto. */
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

/** Qué tan cerca calza una palabra con un recurso: menor es mejor, `null` si no calza. */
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
  // Si ya calzó por el nombre del recurso, nombrar columnas no aporta.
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

  // Los que calzan, con su cercanía. Sin palabras calzan todos, en el orden de la ruta.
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

/** Un recurso por su ruta exacta, con sus columnas. */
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
