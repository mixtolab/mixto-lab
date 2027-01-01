/**
 * What the dataset routes do, without the HTTP part: they take whoever asks and the already
 * validated body, call the service and return the shape `lib/dataset-api` says. That way they are
 * tested with the database, and the routes stay in a few lines.
 */

import { AppError, type DatasetComparison } from "@mixto/core";
import type {
  ComparisonDto,
  ConnectionChoiceDto,
  DatasetSummaryDto,
  DraftDto,
  EditorDto,
  VersionSummaryDto,
} from "@/lib/dataset-api";
import type { ApiContext } from "./api";
import { comparisonRuleDatasetUsages } from "./comparison-rules";
import { getConnectorRegistry } from "./connectors";
import { dataModelDatasetUsages } from "./data-models";
import { chainDatasetUsages } from "./dataset-chain";
import {
  type CompareRef,
  type ConnectionChoice,
  compareVersions,
  createDataset,
  type DatasetDeps,
  type DatasetSummary,
  type DatasetUsage,
  type DraftState,
  deleteDataset,
  getDataset,
  getDatasetUsages,
  getVersion,
  listConnectionChoices,
  listDatasets,
  listVersions,
  openDraft,
  publishVersion,
  restoreVersionToDraft,
  type SaveVersionResult,
  saveDraft,
  saveVersion,
  updateDataset,
  type VersionSummary,
} from "./datasets";
import { getDb } from "./db";
import { pageDatasetUsages } from "./pages";

/** Who uses a dataset: pages, rules, data models and other datasets. */
const usageProviders: NonNullable<DatasetDeps["usageProviders"]> = [
  pageDatasetUsages,
  comparisonRuleDatasetUsages,
  dataModelDatasetUsages,
  chainDatasetUsages,
];

export function getDatasetDeps(): DatasetDeps {
  return { db: getDb(), registry: getConnectorRegistry(), usageProviders };
}

// ── From service to route shape ────────────────────────────────────────────────────────

const iso = (date: Date): string => date.toISOString();

export function summaryDto(s: DatasetSummary): DatasetSummaryDto {
  return {
    ...s,
    published: s.published ? { ...s.published, at: iso(s.published.at) } : null,
    createdAt: iso(s.createdAt),
    updatedAt: iso(s.updatedAt),
  };
}

export function draftToDto(d: DraftState): DraftDto {
  return { ...d, updatedAt: iso(d.updatedAt) };
}

export function versionDto(v: VersionSummary): VersionSummaryDto {
  return { ...v, createdAt: iso(v.createdAt) };
}

/**
 * The comparison comes out field by field, not like the service object: if the service adds a piece
 * of data, this does not compile until it is decided whether the route delivers it (the output
 * schema is strict).
 */
const comparisonDtoOf = (c: DatasetComparison): ComparisonDto => ({
  identical: c.identical,
  query: { changed: c.query.changed, lines: c.query.lines },
  parameters: {
    added: c.parameters.added,
    removed: c.parameters.removed,
    changed: c.parameters.changed,
    reordered: c.parameters.reordered,
  },
  columns: {
    added: c.columns.added,
    removed: c.columns.removed,
    changed: c.columns.changed,
    adjusted: c.columns.adjusted,
    reordered: c.columns.reordered,
  },
});

const choiceDto = (c: ConnectionChoice): ConnectionChoiceDto => c;

// ── Comparison references: `published`, `draft` or `v:<id>` ────────────────────────

export function parseCompareRef(text: string | null): CompareRef {
  if (text === "published") return { kind: "published" };
  if (text === "draft") return { kind: "draft" };
  if (text?.startsWith("v:") && text.length > 2) {
    return { kind: "version", id: text.slice(2) };
  }
  throw new AppError("validation_failed", "The request is not valid", {
    details: {
      reason: "invalid_fields",
      problems: [{ field: "from,to", problem: "invalid_reference" }],
    },
  });
}

// ── Operations ────────────────────────────────────────────────────────────────────────

export async function datasetList(
  deps: DatasetDeps,
  ctx: ApiContext,
  filter: { search?: string | undefined; folder?: string | undefined },
): Promise<DatasetSummaryDto[]> {
  const found = await listDatasets(deps, ctx.actor, ctx.workspaceId, {
    ...(filter.search === undefined ? {} : { search: filter.search }),
    ...(filter.folder === undefined ? {} : { folder: filter.folder }),
  });
  return found.map(summaryDto);
}

export async function datasetCreate(
  deps: DatasetDeps,
  ctx: ApiContext,
  input: {
    connectionId: string | null;
    name: string;
    description?: string | null | undefined;
    folder?: string | null | undefined;
    query?: string | undefined;
  },
): Promise<DatasetSummaryDto> {
  const created = await createDataset(deps, ctx.actor, {
    workspaceId: ctx.workspaceId,
    connectionId: input.connectionId,
    name: input.name,
    description: input.description ?? null,
    folder: input.folder ?? null,
    ...(input.query === undefined ? {} : { query: input.query }),
  });
  return summaryDto(created);
}

/**
 * Everything the editor needs to open, and at the same time it creates the draft of whoever enters.
 */
export async function datasetEditor(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
): Promise<EditorDto> {
  const target = { workspaceId: ctx.workspaceId, datasetId };
  const draft = await openDraft(deps, ctx.actor, target);
  const [summary, versions, connections] = await Promise.all([
    getDataset(deps, ctx.actor, target),
    listVersions(deps, ctx.actor, target),
    listConnectionChoices(deps, ctx.actor, ctx.workspaceId),
  ]);
  return {
    dataset: summaryDto(summary),
    draft: draftToDto(draft),
    versions: versions.map(versionDto),
    connections: connections.map(choiceDto),
  };
}

export async function datasetUpdate(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
  change: {
    name?: string | undefined;
    description?: string | null | undefined;
    folder?: string | null | undefined;
    connectionId?: string | undefined;
  },
): Promise<DatasetSummaryDto> {
  const updated = await updateDataset(deps, ctx.actor, {
    workspaceId: ctx.workspaceId,
    datasetId,
    ...(change.name === undefined ? {} : { name: change.name }),
    ...(change.description === undefined ? {} : { description: change.description }),
    ...(change.folder === undefined ? {} : { folder: change.folder }),
    ...(change.connectionId === undefined ? {} : { connectionId: change.connectionId }),
  });
  return summaryDto(updated);
}

export function datasetDelete(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
  confirm: boolean,
): Promise<void> {
  return deleteDataset(deps, ctx.actor, { workspaceId: ctx.workspaceId, datasetId, confirm });
}

export function datasetUsages(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
): Promise<DatasetUsage[]> {
  return getDatasetUsages(deps, ctx.actor, { workspaceId: ctx.workspaceId, datasetId });
}

export async function draftGet(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
): Promise<DraftDto> {
  return draftToDto(await openDraft(deps, ctx.actor, { workspaceId: ctx.workspaceId, datasetId }));
}

export async function draftSave(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
  input: Omit<Parameters<typeof saveDraft>[2], "workspaceId" | "datasetId">,
): Promise<DraftDto> {
  const saved = await saveDraft(deps, ctx.actor, {
    workspaceId: ctx.workspaceId,
    datasetId,
    ...input,
  });
  return draftToDto(saved);
}

export async function versionsList(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
): Promise<VersionSummaryDto[]> {
  const list = await listVersions(deps, ctx.actor, { workspaceId: ctx.workspaceId, datasetId });
  return list.map(versionDto);
}

export async function versionGet(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
  versionId: string,
) {
  const v = await getVersion(deps, ctx.actor, {
    workspaceId: ctx.workspaceId,
    datasetId,
    versionId,
  });
  return { ...versionDto(v), query: v.query, definition: v.definition };
}

export async function versionSave(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
  input: {
    note?: string | null | undefined;
    publish?: boolean | undefined;
    expectedRevision?: number | undefined;
  },
): Promise<{ version: VersionSummaryDto; created: boolean; published: boolean }> {
  const result: SaveVersionResult = await saveVersion(deps, ctx.actor, {
    workspaceId: ctx.workspaceId,
    datasetId,
    note: input.note ?? null,
    ...(input.publish === undefined ? {} : { publish: input.publish }),
    ...(input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }),
  });
  return { ...result, version: versionDto(result.version) };
}

export async function versionPublish(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
  versionId: string,
): Promise<VersionSummaryDto> {
  return versionDto(
    await publishVersion(deps, ctx.actor, { workspaceId: ctx.workspaceId, datasetId, versionId }),
  );
}

export async function versionRestore(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
  versionId: string,
  force: boolean,
): Promise<DraftDto> {
  return draftToDto(
    await restoreVersionToDraft(deps, ctx.actor, {
      workspaceId: ctx.workspaceId,
      datasetId,
      versionId,
      force,
    }),
  );
}

export async function versionsCompare(
  deps: DatasetDeps,
  ctx: ApiContext,
  datasetId: string,
  from: string | null,
  to: string | null,
): Promise<ComparisonDto> {
  return comparisonDtoOf(
    await compareVersions(deps, ctx.actor, {
      workspaceId: ctx.workspaceId,
      datasetId,
      from: parseCompareRef(from),
      to: parseCompareRef(to),
    }),
  );
}

export async function connectionChoices(
  deps: DatasetDeps,
  ctx: ApiContext,
): Promise<ConnectionChoiceDto[]> {
  return (await listConnectionChoices(deps, ctx.actor, ctx.workspaceId)).map(choiceDto);
}
