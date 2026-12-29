import { dataModelDraftDto, dataModelRestoreInput } from "@/lib/data-model-api";
import { handleApi, readOptionalBody, respond } from "@/server/api";
import { dataModelDraftDtoOf, getDataModelDeps } from "@/server/data-model-api";
import { restoreDataModelVersion } from "@/server/data-models";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string; versionId: string }> };

/** Puts the version, or a single measure of it, in the draft of whoever asks. */
export async function POST(request: Request, { params }: Params) {
  const { slug, modelId, versionId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readOptionalBody(request, dataModelRestoreInput, {});
    const draft = await restoreDataModelVersion(getDataModelDeps(), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
      modelId,
      versionId,
    });
    return respond(dataModelDraftDto, dataModelDraftDtoOf(draft));
  });
}
