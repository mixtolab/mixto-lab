import { dataModelVersionDetailDto } from "@/lib/data-model-api";
import { handleApi, respond } from "@/server/api";
import { dataModelVersionDtoOf, getDataModelDeps } from "@/server/data-model-api";
import { getDataModelVersion } from "@/server/data-models";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string; versionId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { slug, modelId, versionId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const version = await getDataModelVersion(getDataModelDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      modelId,
      versionId,
    });
    return respond(dataModelVersionDetailDto, dataModelVersionDtoOf(version));
  });
}
