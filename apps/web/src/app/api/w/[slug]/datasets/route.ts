import { z } from "zod";
import { datasetSummaryDto, listQuery, newDatasetInput } from "@/lib/dataset-api";
import { handleApi, readBody, readQuery, respond } from "@/server/api";
import { datasetCreate, datasetList, getDatasetDeps } from "@/server/dataset-api";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** Lists the datasets of the workspace, with search by name and text, and by folder. */
export async function GET(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const filter = readQuery(request, listQuery);
    return respond(z.array(datasetSummaryDto), await datasetList(getDatasetDeps(), ctx, filter));
  });
}

/** Creates a dataset with a draft for whoever creates it. */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, newDatasetInput);
    return respond(datasetSummaryDto, await datasetCreate(getDatasetDeps(), ctx, input), 201);
  });
}
