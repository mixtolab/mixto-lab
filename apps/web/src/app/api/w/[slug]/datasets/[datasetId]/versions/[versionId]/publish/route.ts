import { versionSummaryDto } from "@/lib/dataset-api";
import { handleApi, respond } from "@/server/api";
import { getDatasetDeps, versionPublish } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string; versionId: string }> };

/** Publishes a version. Publishing one older than the current one is going back to it. */
export async function POST(request: Request, { params }: Params) {
  const { slug, datasetId, versionId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(versionSummaryDto, await versionPublish(getDatasetDeps(), ctx, datasetId, versionId)),
  );
}
