/**
 * What there is to work with in a workspace (ADR 0389), for the one place that shows it: the
 * sources, the tables and the models. It joins what each list already answers, with the permissions
 * of each one, and asks no source for anything: the figures are asked by the screen.
 */
import { type Actor, can } from "@mixto/core";
import { dataModelDatasetIds } from "@mixto/core/data-model";
import type { Place, PlaceModel, PlaceSource, PlaceTable } from "@/lib/data-place/place";
import { type ConnectionDeps, listConnections } from "./connections";
import { toFormDefinition } from "./connector-form";
import { connectionsOf, type DataModelDeps, datasetsOf, seenDataModels } from "./data-models";
import {
  type DatasetDeps,
  type DatasetSummary,
  listConnectionChoices,
  listDatasets,
  MAX_LIST_LIMIT,
} from "./datasets";
import { getHomeDatasets } from "./home";
import { editorDatasets } from "./page-editor";
import { pagesByModel } from "./page-models";
import { lastRowsReceived } from "./query-history";

export interface DataPlaceDeps {
  readonly datasets: DatasetDeps;
  readonly models: DataModelDeps;
  readonly connections: ConnectionDeps;
}

async function sourcesFor(
  { datasets, connections }: DataPlaceDeps,
  actor: Actor,
  workspaceId: string,
  locale: string,
  mayUse: boolean,
): Promise<PlaceSource[]> {
  const manages = can(actor, "connection.manage", { type: "connection", workspaceId });
  // Whoever uses the data sees where a table comes from, and not how its source is.
  const found = manages
    ? await listConnections(connections, actor, workspaceId)
    : mayUse
      ? (await listConnectionChoices(datasets, actor, workspaceId)).map((one) => ({
          ...one,
          lastTest: null,
        }))
      : [];
  return found.map(({ id, name, connectorId, installed, lastTest }) => {
    const manifest = datasets.registry?.get(connectorId)?.manifest;
    return {
      id,
      name,
      kind: manifest === undefined ? connectorId : toFormDefinition(manifest, locale).name,
      family: manifest?.family ?? null,
      icon: manifest?.icon ?? null,
      installed,
      test: lastTest === null ? null : { at: lastTest.at.toISOString(), ok: lastTest.ok },
    };
  });
}

/** Where each table comes from. One that is made from others comes from the sources of those. */
async function originsOf(
  { models }: DataPlaceDeps,
  workspaceId: string,
  tables: readonly DatasetSummary[],
): Promise<Map<string, readonly string[]>> {
  const made = tables.filter((one) => one.connectionId === null).map((one) => one.id);
  const rows = await datasetsOf(models.db, workspaceId, made);
  const origins = await Promise.all(
    [...rows.values()].map(
      async (row) => [row.id, (await connectionsOf(models.db, workspaceId, row)) ?? []] as const,
    ),
  );
  const found = new Map<string, readonly string[]>(origins);
  for (const { id, connectionId } of tables)
    if (connectionId !== null) found.set(id, [connectionId]);
  return found;
}

export async function dataPlace(
  deps: DataPlaceDeps,
  actor: Actor,
  workspaceId: string,
  locale: string,
  now: Date,
): Promise<Place> {
  const mayUse = can(actor, "query.use", { type: "query", workspaceId });
  const sources = await sourcesFor(deps, actor, workspaceId, locale, mayUse);
  if (!mayUse) return { sources, tables: [], models: [] };
  const { db } = deps.datasets;
  const [listed, readable, models, asked, health] = await Promise.all([
    listDatasets(deps.datasets, actor, workspaceId, { limit: MAX_LIST_LIMIT }),
    editorDatasets(deps.datasets, actor, workspaceId),
    seenDataModels(deps.models, actor, workspaceId),
    pagesByModel(deps.models, actor, workspaceId),
    // The same the home says of each one.
    getHomeDatasets(db, actor, workspaceId, now),
  ]);
  const used = new Set(
    models.flatMap(({ document }) => (document === null ? [] : dataModelDatasetIds(document))),
  );
  // Those of a model are counted by the screen, with what the model says of each one.
  const loose = listed.filter((one) => !used.has(one.id.toLowerCase())).map((one) => one.id);
  const [origins, rows] = await Promise.all([
    originsOf(deps, workspaceId, listed),
    lastRowsReceived(db, actor, workspaceId, loose),
  ]);
  const stands = new Map(health.map((one) => [one.id, one]));
  const read = new Map(readable.map((one) => [one.id, one]));
  return {
    sources,
    tables: listed.map((one): PlaceTable => {
      const found = read.get(one.id);
      const stand = stands.get(one.id);
      return {
        id: one.id,
        name: one.name,
        description: one.description,
        folder: one.folder,
        published: one.published !== null,
        sources: origins.get(one.id) ?? [],
        source:
          one.connectionName === null || one.connectorId === null
            ? null
            : {
                name: one.connectionName,
                connector: one.connectorId,
                family: deps.datasets.registry?.get(one.connectorId)?.manifest.family ?? null,
              },
        // One that was published before it was ever read brings none: they are not known.
        columns: found?.columns.length ? found.columns : null,
        lost:
          one.schemaChange?.changes.flatMap((change) =>
            change.kind === "removed"
              ? [
                  {
                    name: change.column,
                    label:
                      found?.columns.find((column) => column.name === change.column)?.label ??
                      change.column,
                  },
                ]
              : [],
          ) ?? [],
        saved: stand?.saved === true,
        readAt: stand?.readAt?.toISOString() ?? null,
        state: stand?.state ?? "ok",
        rows: rows.get(one.id) ?? null,
      };
    }),
    models: models.map(({ id, name, published, document }): PlaceModel => {
      const pages = asked.get(id);
      return {
        id,
        name,
        published: published !== null,
        document,
        pages: { seen: pages?.seen ?? [], total: pages?.total ?? 0 },
        asked: pages?.measures ?? {},
      };
    }),
  };
}
