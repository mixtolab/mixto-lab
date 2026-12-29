import { comparisonDto } from "@/lib/dataset-api";
import { handleApi, respond } from "@/server/api";
import { getDatasetDeps, versionsCompare } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** Compares two ends: `?from=v:<id>&to=published` (each one `published`, `draft` or `v:<id>`). */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { searchParams } = new URL(request.url);
    return respond(
      comparisonDto,
      await versionsCompare(
        getDatasetDeps(),
        ctx,
        datasetId,
        searchParams.get("from"),
        searchParams.get("to"),
      ),
    );
  });
}
