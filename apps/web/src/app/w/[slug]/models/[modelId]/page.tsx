import { isAppError } from "@mixto/core";
import { notFound } from "next/navigation";
import { Forbidden } from "@/components/forbidden";
import { ModelEditor } from "@/components/models/model-editor";
import { dataLocale } from "@/lib/format";
import { modelPlaceOf } from "@/lib/model-map/address";
import { getWorkspaceContext } from "@/server/access";
import {
  dataModelDraftDtoOf,
  dataModelDtoOf,
  dataModelVersionDtoOf,
  getDataModelDeps,
} from "@/server/data-model-api";
import {
  getDataModel,
  getDataModelVersion,
  listDataModelVersions,
  openDataModelDraft,
} from "@/server/data-models";
import { getDatasetDeps } from "@/server/dataset-api";
import { datasetsOfModel, listModelDatasets } from "@/server/model-datasets";
import { editorDatasets } from "@/server/page-editor";
import { pagesOfModel } from "@/server/page-models";

/**
 * The screen of a model. For whoever changes it, their draft is ensured on opening it; whoever only
 * uses the data sees what is published of it, and asks for what should change (ADR 0393).
 */
export default async function ModelEditorPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; modelId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug, modelId } = await params;
  const place = modelPlaceOf(await searchParams);
  const ctx = await getWorkspaceContext(slug);
  if (!ctx.allowed("query.use")) return <Forbidden ctx={ctx} permission="query.use" />;
  const canEdit = ctx.allowed("query.edit");
  const { actor, workspace } = ctx;
  const deps = getDataModelDeps();
  const target = { workspaceId: workspace.id, modelId };
  const edited = async () => {
    const draft = await openDataModelDraft(deps, actor, target);
    const [versions, modelDatasets] = await Promise.all([
      listDataModelVersions(deps, actor, target),
      listModelDatasets(deps, actor, workspace.id),
    ]);
    return { draft, versions, modelDatasets };
  };
  const published = async () => {
    const model = await getDataModel(deps, actor, target);
    const versionId = model.published?.versionId ?? "";
    const { document, createdAt } = await getDataModelVersion(deps, actor, {
      ...target,
      versionId,
    });
    return {
      draft: {
        modelId,
        document,
        baseVersionId: versionId,
        revision: 0,
        dirty: false,
        problems: [],
        updatedAt: createdAt,
      },
      versions: [],
      modelDatasets: await datasetsOfModel(getDatasetDeps(), actor, workspace.id, document),
    };
  };
  const read = async () => {
    const { draft, versions, modelDatasets } = await (canEdit ? edited() : published());
    const [model, datasets, used] = await Promise.all([
      getDataModel(deps, actor, target),
      editorDatasets(getDatasetDeps(), actor, workspace.id),
      pagesOfModel(deps, actor, target),
    ]);
    return { draft, model, versions, modelDatasets, datasets, used };
  };
  let data: Awaited<ReturnType<typeof read>>;
  try {
    data = await read();
  } catch (error) {
    if (isAppError(error) && error.code === "not_found") notFound();
    throw error;
  }
  const { draft, model, versions, modelDatasets, datasets, used } = data;
  return (
    <ModelEditor
      key={modelId}
      slug={slug}
      initial={{
        model: dataModelDtoOf(model),
        draft: dataModelDraftDtoOf(draft),
        versions: versions.map(dataModelVersionDtoOf),
      }}
      datasets={datasets}
      modelDatasets={modelDatasets}
      pages={used.pages}
      place={place}
      environment={{
        locale: dataLocale(workspace),
        timeZone: workspace.timezone,
        currency: workspace.currency,
        weekStart: workspace.weekStart,
      }}
      fallbackLocale={workspace.locale}
      canEdit={canEdit}
      canVerify={canEdit && ctx.allowed("content.verify")}
      now={new Date().toISOString()}
    />
  );
}
