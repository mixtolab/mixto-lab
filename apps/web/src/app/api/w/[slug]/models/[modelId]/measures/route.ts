import { dataModelMeasuresDto } from "@/lib/data-model-api";
import { handleApi, respond } from "@/server/api";
import { getDataModelDeps } from "@/server/data-model-api";
import { listDataModelMeasures } from "@/server/data-models";

// Cada petición lee la base y la sesión: nunca se guarda una respuesta.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string }> };

/** Las medidas de lo publicado, cada una con su marca de verificada. */
export async function GET(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const target = { workspaceId: ctx.workspaceId, modelId };
    const found = await listDataModelMeasures(getDataModelDeps(), ctx.actor, target);
    return respond(dataModelMeasuresDto, {
      versionId: found.versionId,
      measures: found.measures.map((one) => ({
        ...one,
        verification: one.verification && {
          ...one.verification,
          verifiedAt: one.verification.verifiedAt.toISOString(),
        },
      })),
    });
  });
}
