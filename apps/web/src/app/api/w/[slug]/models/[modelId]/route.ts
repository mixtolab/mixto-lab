import { NextResponse } from "next/server";
import { dataModelChangeInput, dataModelDto } from "@/lib/data-model-api";
import { handleApi, NO_STORE, readBody, respond } from "@/server/api";
import { dataModelDtoOf, getDataModelDeps } from "@/server/data-model-api";
import { deleteDataModel, getDataModel, updateDataModel } from "@/server/data-models";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const target = { workspaceId: ctx.workspaceId, modelId };
    const model = await getDataModel(getDataModelDeps(), ctx.actor, target);
    return respond(dataModelDto, dataModelDtoOf(model));
  });
}

/** Changes the name or the description. */
export async function PATCH(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, dataModelChangeInput);
    const model = await updateDataModel(getDataModelDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      modelId,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.description === undefined ? {} : { description: input.description }),
    });
    return respond(dataModelDto, dataModelDtoOf(model));
  });
}

export async function DELETE(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    await deleteDataModel(getDataModelDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      modelId,
    });
    return new NextResponse(null, { status: 204, headers: NO_STORE });
  });
}
