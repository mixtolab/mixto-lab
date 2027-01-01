import { isAppError } from "@mixto/core";
import { notFound } from "next/navigation";
import { DatasetEditor } from "@/components/datasets/dataset-editor";
import { DatasetView } from "@/components/datasets/dataset-view";
import { Forbidden } from "@/components/forbidden";
import { dataLocale } from "@/lib/format";
import { getWorkspaceContext } from "@/server/access";
import { getDataModelDeps } from "@/server/data-model-api";
import { datasetEditor, getDatasetDeps, summaryDto } from "@/server/dataset-api";
import { getDataset, publishedDefinition } from "@/server/datasets";
import { editorDatasets, editorModels } from "@/server/page-editor";

/**
 * A table (ADR 0359). For whoever changes it, their draft is ensured on opening it; whoever only uses
 * the data sees what is published of it (ADR 0393). The address may bring the column whoever arrives
 * came for.
 */
export default async function DatasetEditorPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; datasetId: string }>;
  searchParams: Promise<{ column?: string | string[] }>;
}) {
  const { slug, datasetId } = await params;
  const { column } = await searchParams;
  const ctx = await getWorkspaceContext(slug);
  if (!ctx.allowed("query.use")) return <Forbidden ctx={ctx} permission="query.use" />;
  const { actor, workspace } = ctx;
  const environment = {
    locale: dataLocale(workspace),
    timeZone: workspace.timezone,
    currency: workspace.currency,
    weekStart: workspace.weekStart,
  };
  const startColumn = typeof column === "string" ? column : null;
  try {
    if (!ctx.allowed("query.edit")) {
      const target = { workspaceId: workspace.id, datasetId };
      const [dataset, { columns, parameters }, datasets, models] = await Promise.all([
        getDataset(getDatasetDeps(), actor, target),
        publishedDefinition(getDatasetDeps(), actor, target),
        editorDatasets(getDatasetDeps(), actor, workspace.id),
        editorModels(getDataModelDeps(), actor, workspace.id),
      ]);
      return (
        <DatasetView
          key={dataset.id}
          slug={slug}
          dataset={summaryDto(dataset)}
          definition={{ columns, parameters }}
          datasets={datasets}
          models={models}
          environment={environment}
          startColumn={startColumn}
        />
      );
    }
    const [initial, datasets, models] = await Promise.all([
      datasetEditor(getDatasetDeps(), { actor, workspaceId: workspace.id }, datasetId),
      editorDatasets(getDatasetDeps(), actor, workspace.id),
      editorModels(getDataModelDeps(), actor, workspace.id),
    ]);
    return (
      <DatasetEditor
        // Another table is another screen: nothing of the one before stays.
        key={initial.dataset.id}
        slug={slug}
        initial={initial}
        currentUserId={actor.userId}
        cutDefaults={{ timezone: workspace.timezone, weekStart: workspace.weekStart }}
        canManageAccess={ctx.allowed("data_access.manage")}
        datasets={datasets}
        models={models}
        environment={environment}
        startColumn={startColumn}
      />
    );
  } catch (error) {
    if (isAppError(error) && error.code === "not_found") notFound();
    throw error;
  }
}
