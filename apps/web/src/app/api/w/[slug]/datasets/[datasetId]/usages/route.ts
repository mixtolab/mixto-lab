import { z } from "zod";
import { usageDto } from "@/lib/dataset-api";
import { handleApi, respond } from "@/server/api";
import { datasetUsages, getDatasetDeps } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** Dónde se usa el dataset. */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(z.array(usageDto), await datasetUsages(getDatasetDeps(), ctx, datasetId)),
  );
}
