import { draftDto, draftInput } from "@/lib/dataset-api";
import { handleApi, readBody, respond } from "@/server/api";
import { draftGet, draftSave, getDatasetDeps } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** The draft of whoever asks. If they have none yet, it is built from what is published. */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(draftDto, await draftGet(getDatasetDeps(), ctx, datasetId)),
  );
}

/** Saves the draft of whoever asks. It does not create a version. */
export async function PUT(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, draftInput);
    return respond(draftDto, await draftSave(getDatasetDeps(), ctx, datasetId, input));
  });
}
