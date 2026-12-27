import { z } from "zod";
import { saveVersionDto, saveVersionInput, versionSummaryDto } from "@/lib/dataset-api";
import { handleApi, readOptionalBody, respond } from "@/server/api";
import { getDatasetDeps, versionSave, versionsList } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** Las versiones guardadas, de la más nueva a la más vieja. */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(z.array(versionSummaryDto), await versionsList(getDatasetDeps(), ctx, datasetId)),
  );
}

/** Guarda el borrador de quien pide como una versión nueva, y si se pide, la publica. */
export async function POST(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readOptionalBody(request, saveVersionInput, {});
    const result = await versionSave(getDatasetDeps(), ctx, datasetId, input);
    return respond(saveVersionDto, result, result.created ? 201 : 200);
  });
}
