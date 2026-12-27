import { z } from "zod";
import { dataModelDto, newDataModelInput } from "@/lib/data-model-api";
import { handleApi, readBody, respond } from "@/server/api";
import { dataModelDtoOf, getDataModelDeps } from "@/server/data-model-api";
import { createDataModel, listDataModels } from "@/server/data-models";

// Cada petición lee la base y la sesión: nunca se guarda una respuesta.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** Los modelos de datos del espacio. */
export async function GET(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const models = await listDataModels(getDataModelDeps(), ctx.actor, ctx.workspaceId);
    return respond(z.array(dataModelDto), models.map(dataModelDtoOf));
  });
}

/** Crea un modelo vacío. */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, newDataModelInput);
    const model = await createDataModel(getDataModelDeps(), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
    });
    return respond(dataModelDto, dataModelDtoOf(model), 201);
  });
}
