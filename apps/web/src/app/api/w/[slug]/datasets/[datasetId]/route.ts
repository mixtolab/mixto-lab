import { NextResponse } from "next/server";
import { datasetChangeInput, datasetSummaryDto, deleteInput, editorDto } from "@/lib/dataset-api";
import { handleApi, NO_STORE, readBody, readOptionalBody, respond } from "@/server/api";
import { datasetDelete, datasetEditor, datasetUpdate, getDatasetDeps } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** Everything the editor needs: the sheet, the draft of whoever asks, the versions and the connections. */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(editorDto, await datasetEditor(getDatasetDeps(), ctx, datasetId)),
  );
}

/** Changes name, folder, description or connection. */
export async function PATCH(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const change = await readBody(request, datasetChangeInput);
    return respond(
      datasetSummaryDto,
      await datasetUpdate(getDatasetDeps(), ctx, datasetId, change),
    );
  });
}

/** Deletes the dataset. If something uses it, it has to be confirmed: `{"confirm": true}`. */
export async function DELETE(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { confirm } = await readOptionalBody(request, deleteInput, {});
    await datasetDelete(getDatasetDeps(), ctx, datasetId, confirm === true);
    return new NextResponse(null, { status: 204, headers: NO_STORE });
  });
}
