import { isAppError } from "@mixto/core";
import { notFound } from "next/navigation";
import { Forbidden } from "@/components/forbidden";
import { ModelEditor } from "@/components/models/model-editor";
import { getWorkspaceContext } from "@/server/access";
import {
  dataModelDraftDtoOf,
  dataModelDtoOf,
  dataModelVersionDtoOf,
  getDataModelDeps,
} from "@/server/data-model-api";
import { getDataModel, listDataModelVersions, openDataModelDraft } from "@/server/data-models";
import { listModelDatasets } from "@/server/model-datasets";

/** The editor of a model. On opening it the draft of whoever opens it is ensured. */
export default async function ModelEditorPage({
  params,
}: {
  params: Promise<{ slug: string; modelId: string }>;
}) {
  const { slug, modelId } = await params;
  const ctx = await getWorkspaceContext(slug);
  if (!ctx.allowed("query.edit")) return <Forbidden ctx={ctx} permission="query.edit" />;
  const deps = getDataModelDeps();
  const target = { workspaceId: ctx.workspace.id, modelId };
  let initial: Parameters<typeof ModelEditor>[0]["initial"];
  try {
    const draft = await openDataModelDraft(deps, ctx.actor, target);
    const [model, versions, datasets] = await Promise.all([
      getDataModel(deps, ctx.actor, target),
      listDataModelVersions(deps, ctx.actor, target),
      listModelDatasets(deps, ctx.actor, ctx.workspace.id),
    ]);
    initial = {
      model: dataModelDtoOf(model),
      draft: dataModelDraftDtoOf(draft),
      versions: versions.map(dataModelVersionDtoOf),
      datasets,
    };
  } catch (error) {
    if (isAppError(error) && error.code === "not_found") notFound();
    throw error;
  }
  const { timezone, weekStart, currency } = ctx.workspace;
  return (
    <ModelEditor slug={slug} initial={initial} workspace={{ timezone, weekStart, currency }} />
  );
}
