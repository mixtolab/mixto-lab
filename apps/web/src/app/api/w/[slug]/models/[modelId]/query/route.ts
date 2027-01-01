import { dataModelAnswerDto, dataModelQueryInput } from "@/lib/data-model-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { dataModelAnswerDtoOf } from "@/server/data-model-api";
import { askDataModel } from "@/server/model-query";
import { getQueryRunDeps } from "@/server/query-run-deps";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string }> };

/** A question to what is published of the model, with the permissions of whoever asks. */
export async function POST(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { confirmRead, ...question } = await readBody(request, dataModelQueryInput);
    const result = await askDataModel(
      getQueryRunDeps(requestIdOf(request)),
      ctx.actor,
      ctx.workspaceId,
      {
        modelId,
        question,
        origin: "editor",
        ...(confirmRead === undefined ? {} : { confirmRead }),
        signal: request.signal,
      },
    );
    return respond(dataModelAnswerDto, dataModelAnswerDtoOf(result));
  });
}
