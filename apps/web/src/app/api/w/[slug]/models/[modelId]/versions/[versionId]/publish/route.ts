import { dataModelVersionDto } from "@/lib/data-model-api";
import { handleApi, respond } from "@/server/api";
import { dataModelVersionDtoOf, getDataModelDeps } from "@/server/data-model-api";
import { publishDataModelVersion } from "@/server/data-models";

// Cada petición lee la base y la sesión: nunca se guarda una respuesta.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string; versionId: string }> };

/** Publica la versión; si es anterior a la publicada, se vuelve a ella. */
export async function POST(request: Request, { params }: Params) {
  const { slug, modelId, versionId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const version = await publishDataModelVersion(getDataModelDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      modelId,
      versionId,
    });
    return respond(dataModelVersionDto, dataModelVersionDtoOf(version));
  });
}
