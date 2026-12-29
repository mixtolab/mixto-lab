/**
 * What the screen deduces from the dataset chain (ADR 0275): which ones can be read from, what the
 * table of each is called and what is refreshed along with a dataset. It does not talk to the
 * server.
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

/** The datasets this one can read from: saved, in view, and that do not depend on it. */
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

/** The datasets that can be declared as the detail of a summary. */
export function detailCandidates(
  chain: readonly ChainDatasetDto[],
  datasetId: string,
): ChainDatasetDto[] {
  return chain.filter(
    (item) => item.datasetId !== datasetId && item.published && item.name !== null,
  );
}

/** What fits of a text in a number of bytes, without splitting a letter. */
function fitted(text: string, bytes: number): string {
  const encoder = new TextEncoder();
  let found = "";
  for (const letter of text) {
    if (encoder.encode(found + letter).length > bytes) break;
    found += letter;
  }
  return found;
}

/** A table name that starts from the dataset name and does not repeat those there already are. */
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

/** What is refreshed, in order: of what the scope asks, what is in saved mode. */
export function refreshPlan(
  chain: readonly ChainDatasetDto[],
  datasetId: string,
  scope: RefreshScope,
): string[] {
  const saved = new Set(chain.filter((item) => item.saved).map((item) => item.datasetId));
  return refreshOrder(dependencyMap(chain), datasetId, scope).filter((id) => saved.has(id));
}

/** The tables and columns the editor offers to whoever writes over other datasets. */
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
