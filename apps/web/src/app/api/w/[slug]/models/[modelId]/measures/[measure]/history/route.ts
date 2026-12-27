import { measureHistoryDto } from "@/lib/data-model-api";
import { handleApi, respond } from "@/server/api";
import { getDataModelDeps } from "@/server/data-model-api";
import { dataModelMeasureHistory } from "@/server/data-models";

// Cada petición lee la base y la sesión: nunca se guarda una respuesta.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string; measure: string }> };

/** Las versiones en que cambió lo que calcula la medida. */
export async function GET(request: Request, { params }: Params) {
  const { slug, modelId, measure } = await params;
  return handleApi(request, slug, async (ctx) => {
    const history = await dataModelMeasureHistory(getDataModelDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      modelId,
      measure,
    });
    return respond(
      measureHistoryDto,
      history.map((one) => ({ ...one, createdAt: one.createdAt.toISOString() })),
    );
  });
}
