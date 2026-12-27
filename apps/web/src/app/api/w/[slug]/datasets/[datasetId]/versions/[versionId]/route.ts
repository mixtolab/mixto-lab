import { versionDetailDto } from "@/lib/dataset-api";
import { handleApi, respond } from "@/server/api";
import { getDatasetDeps, versionGet } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string; versionId: string }> };

/** Una versión guardada, con su texto y su definición. */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId, versionId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(versionDetailDto, await versionGet(getDatasetDeps(), ctx, datasetId, versionId)),
  );
}
