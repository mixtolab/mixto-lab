import { dataModelPagesDto } from "@/lib/data-model-api";
import { handleApi, respond } from "@/server/api";
import { getDataModelDeps } from "@/server/data-model-api";
import { getDataModel } from "@/server/data-models";
import { pagesOfModel } from "@/server/page-models";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string }> };

/** The pages that draw something of the model, each with the measures it asks for (ADR 0371). */
export async function GET(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const target = { workspaceId: ctx.workspaceId, modelId };
    // Whoever cannot work with the model does not know which pages use it either.
    await getDataModel(getDataModelDeps(), ctx.actor, target);
    const { pages, complete } = await pagesOfModel(getDataModelDeps(), ctx.actor, target);
    return respond(dataModelPagesDto, {
      pages: pages.map(({ id, name, measures }) => ({ id, name, measures: [...measures] })),
      complete,
    });
  });
}
