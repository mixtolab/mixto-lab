import { draftDto, draftInput } from "@/lib/dataset-api";
import { handleApi, readBody, respond } from "@/server/api";
import { draftGet, draftSave, getDatasetDeps } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** El borrador de quien pide. Si todavía no tiene, se le arma con lo publicado. */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(draftDto, await draftGet(getDatasetDeps(), ctx, datasetId)),
  );
}

/** Guarda el borrador de quien pide. No crea una versión. */
export async function PUT(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, draftInput);
    return respond(draftDto, await draftSave(getDatasetDeps(), ctx, datasetId, input));
  });
}
