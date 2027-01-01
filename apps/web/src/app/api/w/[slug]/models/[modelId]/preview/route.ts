import {
  DATA_MODEL_MAX_BODY_BYTES,
  dataModelPreviewDto,
  dataModelPreviewInput,
} from "@/lib/data-model-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { dataModelPreviewDtoOf } from "@/server/data-model-api";
import { askDataModel } from "@/server/model-query";
import { getQueryRunDeps } from "@/server/query-run-deps";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string }> };

/** A question to the model as whoever edits it has it on screen, without saving it (ADR 0360). */
export async function POST(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { document, unasked, confirmRead, ...question } = await readBody(
      request,
      dataModelPreviewInput,
      DATA_MODEL_MAX_BODY_BYTES,
    );
    const result = await askDataModel(
      getQueryRunDeps(requestIdOf(request)),
      ctx.actor,
      ctx.workspaceId,
      {
        modelId,
        question,
        document,
        unasked,
        origin: "editor",
        ...(confirmRead === undefined ? {} : { confirmRead }),
        signal: request.signal,
      },
    );
    return respond(dataModelPreviewDto, dataModelPreviewDtoOf(result));
  });
}
