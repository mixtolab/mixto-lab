/**
 * Lo que la pantalla deduce de la cadena de datasets (ADR 0275): de cuáles se puede leer, cómo se
 * llama la tabla de cada uno y qué se refresca junto con un dataset. No habla con el servidor.
 */
import {
  DATASET_REFERENCE_NAME_MAX_BYTES,
  type DependencyMap,
  downstreamOf,
  type RefreshScope,
  refreshOrder,
} from "@mixto/core";
import type { ChainDatasetDto } from "./dataset-api";
import type { CatalogLookup } from "./sql-autocomplete";

export const dependencyMap = (chain: readonly ChainDatasetDto[]): DependencyMap =>
  new Map(chain.map((item) => [item.datasetId, item.reads]));

/** Los datasets de los que este puede leer: guardados, a la vista, y que no dependen de él. */
export function sourceCandidates(
  chain: readonly ChainDatasetDto[],
  datasetId: string,
): ChainDatasetDto[] {
  const readers = new Set(downstreamOf(dependencyMap(chain), datasetId));
  return chain.filter(
    (item) =>
      item.datasetId !== datasetId &&
      !readers.has(item.datasetId) &&
      item.published &&
      item.saved &&
      item.name !== null,
  );
}

/** Los datasets que se pueden declarar como el detalle de un resumen. */
export function detailCandidates(
  chain: readonly ChainDatasetDto[],
  datasetId: string,
): ChainDatasetDto[] {
  return chain.filter(
    (item) => item.datasetId !== datasetId && item.published && item.name !== null,
  );
}

/** Lo que entra de un texto en un número de bytes, sin partir una letra. */
function fitted(text: string, bytes: number): string {
  const encoder = new TextEncoder();
  let found = "";
  for (const letter of text) {
    if (encoder.encode(found + letter).length > bytes) break;
    found += letter;
  }
  return found;
}

/** Un nombre de tabla que parte del nombre del dataset y no repite los que ya hay. */
export function tableNameFor(name: string, used: readonly string[], fallback: string): string {
  const plain = (text: string) =>
    text
      .normalize("NFC")
      .toLowerCase()
      .replace(/[^\p{Ll}\p{Lm}\p{Lo}\p{M}\p{Nd}]+/gu, "_")
      .replace(/^[_\p{M}]+|_+$/gu, "");
  let base = plain(name) || plain(fallback) || "t";
  if (/^\p{Nd}/u.test(base)) base = `_${base}`;
  base = fitted(base, DATASET_REFERENCE_NAME_MAX_BYTES);
  let found = base;
  for (let n = 2; used.includes(found); n += 1) {
    const end = `_${n}`;
    found = `${fitted(base, DATASET_REFERENCE_NAME_MAX_BYTES - end.length)}${end}`;
  }
  return found;
}

/** Lo que se refresca, en orden: de lo que pide el alcance, lo que está en modo guardado. */
export function refreshPlan(
  chain: readonly ChainDatasetDto[],
  datasetId: string,
  scope: RefreshScope,
): string[] {
  const saved = new Set(chain.filter((item) => item.saved).map((item) => item.datasetId));
  return refreshOrder(dependencyMap(chain), datasetId, scope).filter((id) => saved.has(id));
}

/** Las tablas y columnas que ofrece el editor a quien escribe sobre otros datasets. */
export function referenceCatalog(
  references: readonly { name: string; datasetId: string }[],
  chain: readonly ChainDatasetDto[],
): CatalogLookup {
  const columnsOf = new Map(chain.map((item) => [item.datasetId, item.columns]));
  const byName = new Map(references.map((r) => [r.name, columnsOf.get(r.datasetId) ?? []]));
  return {
    async tables(query) {
      const wanted = query.toLowerCase();
      return references
        .filter((r) => r.name.includes(wanted))
        .map((r) => ({ path: [r.name], kind: "table" as const }));
    },
    async columns(paths) {
      return paths.flatMap((path) => {
        const columns = byName.get(path.at(-1)?.toLowerCase() ?? "");
        return columns === undefined ? [] : [{ path, columns }];
      });
    },
  };
}
