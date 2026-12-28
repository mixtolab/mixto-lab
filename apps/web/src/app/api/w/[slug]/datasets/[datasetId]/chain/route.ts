import { chainDto } from "@/lib/dataset-api";
import { handleApi, respond } from "@/server/api";
import { datasetChain } from "@/server/chain-view";
import { getDatasetDeps } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** De qué datasets puede leer este, cuáles resumir y qué se refresca con él (ADR 0275). */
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
