import {
  DATA_MODEL_MAX_BODY_BYTES,
  dataModelDraftDto,
  dataModelDraftInput,
} from "@/lib/data-model-api";
import { handleApi, readBody, respond } from "@/server/api";
import { dataModelDraftDtoOf, getDataModelDeps } from "@/server/data-model-api";
import { openDataModelDraft, saveDataModelDraft } from "@/server/data-models";

// Cada petición lee la base y la sesión: nunca se guarda una respuesta.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string }> };

/** El borrador de quien pregunta; si no tiene, se arma con lo publicado. */
export async function GET(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const target = { workspaceId: ctx.workspaceId, modelId };
    const draft = await openDataModelDraft(getDataModelDeps(), ctx.actor, target);
    return respond(dataModelDraftDto, dataModelDraftDtoOf(draft));
  });
}

export async function PUT(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, dataModelDraftInput, DATA_MODEL_MAX_BODY_BYTES);
    const draft = await saveDataModelDraft(getDataModelDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      modelId,
      document: input.document,
      expectedRevision: input.expectedRevision,
    });
    return respond(dataModelDraftDto, dataModelDraftDtoOf(draft));
  });
}
