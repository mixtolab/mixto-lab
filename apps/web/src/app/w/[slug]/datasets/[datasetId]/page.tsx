import { isAppError } from "@mixto/core";
import { notFound } from "next/navigation";
import { DatasetEditor } from "@/components/datasets/dataset-editor";
import { Forbidden } from "@/components/forbidden";
import { getWorkspaceContext } from "@/server/access";
import { datasetEditor, getDatasetDeps } from "@/server/dataset-api";

/** The editor of a dataset. On opening it the draft of whoever opens it is ensured. */
export default async function DatasetEditorPage({
  params,
}: {
  params: Promise<{ slug: string; datasetId: string }>;
}) {
  const { slug, datasetId } = await params;
  const ctx = await getWorkspaceContext(slug);
  if (!ctx.allowed("query.edit")) return <Forbidden ctx={ctx} permission="query.edit" />;
  try {
    const initial = await datasetEditor(
      getDatasetDeps(),
      { actor: ctx.actor, workspaceId: ctx.workspace.id },
      datasetId,
    );
    return (
      <DatasetEditor
        slug={slug}
        initial={initial}
        currentUserId={ctx.actor.userId}
        cutDefaults={{ timezone: ctx.workspace.timezone, weekStart: ctx.workspace.weekStart }}
        canManageAccess={ctx.allowed("data_access.manage")}
      />
    );
  } catch (error) {
    if (isAppError(error) && error.code === "not_found") notFound();
    throw error;
  }
}
