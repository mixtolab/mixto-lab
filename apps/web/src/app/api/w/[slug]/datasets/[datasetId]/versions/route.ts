import { z } from "zod";
import { saveVersionDto, saveVersionInput, versionSummaryDto } from "@/lib/dataset-api";
import { handleApi, readOptionalBody, respond } from "@/server/api";
import { getDatasetDeps, versionSave, versionsList } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** The saved versions, from newest to oldest. */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(z.array(versionSummaryDto), await versionsList(getDatasetDeps(), ctx, datasetId)),
  );
}

/** Saves the draft of whoever asks as a new version, and if asked, publishes it. */
export async function POST(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readOptionalBody(request, saveVersionInput, {});
    const result = await versionSave(getDatasetDeps(), ctx, datasetId, input);
    return respond(saveVersionDto, result, result.created ? 201 : 200);
  });
}
