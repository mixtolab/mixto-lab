import { dataModelFiguresInput, dataModelPreviewDto } from "@/lib/data-model-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { modelFigures } from "@/server/model-figures";
import { getQueryRunDeps } from "@/server/query-run-deps";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string }> };

/** A question to what is published of the model, answered once per reading (ADR 0371). */
export async function POST(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { unasked, confirmRead, ...question } = await readBody(request, dataModelFiguresInput);
    const deps = getQueryRunDeps(requestIdOf(request));
    const figures = await modelFigures(deps, ctx.actor, ctx.workspaceId, {
      modelId,
      question,
      unasked,
      ...(confirmRead === undefined ? {} : { confirmRead }),
      signal: request.signal,
    });
    return respond(dataModelPreviewDto, figures);
  });
}
