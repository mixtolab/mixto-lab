/**
 * What would stop working if a version of a dataset or of a model were published (ADR 0358). It
 * publishes nothing and prevents nothing: whoever publishes reads it before deciding.
 *
 * It is answered with the checks that already exist, with what there is today and with what there
 * would be: that of a model against its datasets and that of a page before publishing it. Only what
 * works today and would stop is said.
 */
import { isDeepStrictEqual } from "node:util";
import { type Actor, can, type DatasetDefinition } from "@mixto/core";
import { type DataModel, dataModelDatasetIds, dataModelLosses } from "@mixto/core/data-model";
import { workspace } from "@mixto/db";
import { eq } from "drizzle-orm";
import type { PublishImpactDto } from "@/lib/publish-impact";
import {
  datasetsOf,
  getDataModel,
  getDataModelVersion,
  modelsReading,
  openDataModelDraft,
  publishedDataModel,
} from "./data-models";
import { chainDatasetUsages } from "./dataset-chain";
import { getVersion, openDraft } from "./datasets";
import {
  type BrokenPage,
  type Cancellable,
  type PageDeps,
  type PublishedChange,
  pagesBrokenBy,
} from "./pages";

type Broken = PublishImpactDto["broken"][number];

const NOTHING: PublishImpactDto = { complete: true, broken: [], readers: [] };

async function brokenPages(
  deps: PageDeps,
  actor: Actor,
  workspaceId: string,
  change: PublishedChange,
  options: Cancellable,
): Promise<{ broken: Broken[]; complete: boolean }> {
  const { pages, complete } = await pagesBrokenBy(deps, actor, workspaceId, change, options);
  const piece = ({ title, type, missing }: BrokenPage["widgets"][number]) => ({
    title,
    type: deps.widgets.get(type)?.manifest.name ?? { es: type, en: type },
    missing: [...missing],
  });
  return {
    complete,
    broken: pages.map(({ id, name, widgets }) => ({
      kind: "page",
      id,
      name,
      pieces: widgets.map(piece),
    })),
  };
}

/** The metrics and cuts of a model that work today and would not with that definition. */
function lostPieces(
  model: DataModel,
  today: ReadonlyMap<string, DatasetDefinition>,
  then: ReadonlyMap<string, DatasetDefinition>,
  currency: string | null,
): Broken["pieces"] {
  const before = dataModelLosses(model, today, currency);
  const after = dataModelLosses(model, then, currency);
  const pieces: Broken["pieces"] = [];
  for (const kind of ["measures", "dimensions", "relations"] as const) {
    for (const [name, column] of after[kind]) {
      if (before[kind].has(name)) continue;
      const found = Object.hasOwn(model[kind], name) ? model[kind][name] : undefined;
      // A relationship has no name a person gave it: it is known by the tables it joins.
      const title =
        found === undefined
          ? name
          : "from" in found
            ? [found.from, found.to].map((table) => model.tables[table]?.label ?? table).join(" – ")
            : (found.label ?? name);
      pieces.push({ title, type: null, missing: column === null ? [] : [column] });
    }
  }
  return pieces;
}

/** What a reader of the dataset could notice: a column that leaves or that changes its type. */
const losesColumns = (today: DatasetDefinition, then: DatasetDefinition): boolean => {
  const types = new Map(then.columns.map((column) => [column.name, column.type]));
  return today.columns.some((column) => types.get(column.name) !== column.type);
};

/** Of a version, or of the draft of whoever asks if none is named. */
export async function datasetPublishImpact(
  deps: PageDeps,
  actor: Actor,
  target: { workspaceId: string; datasetId: string; versionId?: string | undefined },
  options: Cancellable = {},
): Promise<PublishImpactDto> {
  const { workspaceId, versionId } = target;
  // Both look at `query.edit` on the dataset, like publishing.
  const { definition } =
    versionId === undefined
      ? await openDraft(deps, actor, target)
      : await getVersion(deps, actor, { ...target, versionId });
  const datasetId = target.datasetId.toLowerCase();
  const published = (await datasetsOf(deps.db, workspaceId, [datasetId])).get(datasetId)?.published;
  // Without anything published nothing works yet, and with the same nothing changes.
  if (!published || isDeepStrictEqual(published.definition, definition)) return NOTHING;

  const [space] = await deps.db
    .select({ currency: workspace.currency })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  const models = await modelsReading(deps.db, workspaceId, datasetId);
  const read = await datasetsOf(
    deps.db,
    workspaceId,
    models.flatMap(({ model }) => dataModelDatasetIds(model)),
  );
  const today = new Map(
    [...read].flatMap(([id, one]) =>
      one.published ? [[id, one.published.definition] as const] : [],
    ),
  );
  const then = new Map(today).set(datasetId, definition);
  const editsQueries = can(actor, "query.edit", { type: "query", workspaceId });
  const broken = models.flatMap(({ id, name, model }): Broken[] => {
    const pieces = lostPieces(model, today, then, space?.currency ?? null);
    if (pieces.length === 0) return [];
    return [
      editsQueries
        ? { kind: "data_model", id, name, pieces }
        : { kind: "data_model", id: "", name: "", pieces: [] },
    ];
  });
  const change = { datasets: new Map([[datasetId, definition]]) };
  const pages = await brokenPages(deps, actor, workspaceId, change, options);
  const readers = losesColumns(published.definition, definition)
    ? await chainDatasetUsages(deps.db, { workspaceId, datasetId, actor })
    : [];
  return {
    complete: pages.complete,
    broken: [...broken, ...pages.broken],
    readers: readers.map(({ id, name }) => ({ id, name })),
  };
}

/** Of a version, or of the draft of whoever asks if none is named. */
export async function dataModelPublishImpact(
  deps: PageDeps,
  actor: Actor,
  target: { workspaceId: string; modelId: string; versionId?: string | undefined },
  options: Cancellable = {},
): Promise<PublishImpactDto> {
  const { workspaceId, versionId } = target;
  // They ask for the same as publishing: editing the model and reading each of its datasets.
  const { document } =
    versionId === undefined
      ? await openDataModelDraft(deps, actor, target)
      : await getDataModelVersion(deps, actor, { ...target, versionId });
  const { id } = await getDataModel(deps, actor, target);
  const today = await publishedDataModel(deps.db, target);
  if (today === null || isDeepStrictEqual(today.model, document)) return NOTHING;
  const change = { models: new Map([[id, document]]) };
  return { ...(await brokenPages(deps, actor, workspaceId, change, options)), readers: [] };
}
