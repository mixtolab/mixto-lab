import { chainDto } from "@/lib/dataset-api";
import { handleApi, respond } from "@/server/api";
import { datasetChain } from "@/server/chain-view";
import { getDatasetDeps } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/**
 * Which datasets this one can read from, which it can summarize and what is refreshed with it (ADR
 * 0275).
 */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      chainDto,
      await datasetChain(getDatasetDeps(), ctx.actor, {
        workspaceId: ctx.workspaceId,
        datasetId,
      }),
    ),
  );
}
