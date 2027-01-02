/**
 * What the screen needs to choose which datasets to read from, declare a summary and refresh a
 * chain (F4 task 4, ADR 0275). Of a dataset whoever asks does not see whole, only its number and
 * what it reads is delivered: neither its name nor its columns.
 */
import {
  type Actor,
  type DatasetColumnType,
  datasetDefinitionDocument,
  upstreamOf,
} from "@mixto/core";
import { dataset, datasetSaved, datasetVersion } from "@mixto/db";
import { eq } from "drizzle-orm";
import { hiddenColumns, sourceAccess } from "./dataset-chain";
import { assertChangesDataset, type DatasetDeps, type DatasetTarget, getDataset } from "./datasets";

export interface ChainDataset {
  datasetId: string;
  /** `null`: whoever asks does not see it whole. */
  name: string | null;
  published: boolean;
  /** It is in saved mode: it can be read from and it can be refreshed. */
  saved: boolean;
  /** What its published version reads. */
  reads: string[];
  /** The published columns another dataset can read. */
  columns: { name: string; type: DatasetColumnType }[];
}

export async function datasetChain(
  deps: Pick<DatasetDeps, "db" | "registry">,
  actor: Actor,
  target: DatasetTarget,
): Promise<ChainDataset[]> {
  // How they are made one from another: it is for changing them.
  await assertChangesDataset(deps, actor, target);
  await getDataset(deps, actor, target);
  const { workspaceId } = target;
  const rows = await deps.db
    .select({
      id: dataset.id,
      name: dataset.name,
      saved: datasetSaved.enabled,
      definition: datasetVersion.definition,
    })
    .from(dataset)
    .leftJoin(datasetSaved, eq(datasetSaved.datasetId, dataset.id))
    .leftJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(eq(dataset.workspaceId, workspaceId));
  const definitions = new Map(
    rows.map((row) => [
      row.id,
      row.definition === null ? null : datasetDefinitionDocument.parse(row.definition).value,
    ]),
  );
  const reads = new Map(
    [...definitions].map(([id, definition]) => [
      id,
      (definition?.references ?? []).map((reference) => reference.datasetId),
    ]),
  );

  // Each dataset is decided once, even if many read from it.
  const own = new Map<string, boolean>();
  const ownWhole = async (datasetId: string): Promise<boolean> => {
    const known = own.get(datasetId);
    if (known !== undefined) return known;
    const definition = definitions.get(datasetId);
    const whole =
      definition != null &&
      (await sourceAccess(deps.db, actor, { workspaceId, datasetId }, definition)).whole;
    own.set(datasetId, whole);
    return whole;
  };
  const seesWhole = async (datasetId: string): Promise<boolean> => {
    for (const id of [...upstreamOf(reads, datasetId), datasetId]) {
      if (!(await ownWhole(id))) return false;
    }
    return true;
  };

  const found: ChainDataset[] = [];
  for (const row of rows) {
    const definition = definitions.get(row.id) ?? null;
    const isTarget = row.id === target.datasetId;
    if (definition === null && !isTarget) continue;
    const visible = definition !== null && (await seesWhole(row.id));
    let columns: ChainDataset["columns"] = [];
    if (visible && definition !== null) {
      const hidden = new Set(
        await hiddenColumns(deps.db, actor, { workspaceId, datasetId: row.id }, definition.columns),
      );
      columns = definition.columns
        .filter((column) => !hidden.has(column.name))
        .map((column) => ({ name: column.name, type: column.type }));
    }
    found.push({
      datasetId: row.id,
      name: visible || isTarget ? row.name : null,
      published: definition !== null,
      saved: row.saved === true,
      reads: reads.get(row.id) ?? [],
      columns,
    });
  }
  return found.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || 0);
}
