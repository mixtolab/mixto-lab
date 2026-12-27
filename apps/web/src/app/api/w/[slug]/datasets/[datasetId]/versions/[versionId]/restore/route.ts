import { draftDto, restoreInput } from "@/lib/dataset-api";
import { handleApi, readOptionalBody, respond } from "@/server/api";
import { getDatasetDeps, versionRestore } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string; versionId: string }> };

/** Pone una versión en el borrador de quien pide. Con cambios sin guardar pide `force`. */
export async function POST(request: Request, { params }: Params) {
  const { slug, datasetId, versionId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { force } = await readOptionalBody(request, restoreInput, {});
    return respond(
      draftDto,
      await versionRestore(getDatasetDeps(), ctx, datasetId, versionId, force === true),
    );
  });
}
