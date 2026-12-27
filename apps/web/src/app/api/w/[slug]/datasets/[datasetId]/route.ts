import { NextResponse } from "next/server";
import { datasetChangeInput, datasetSummaryDto, deleteInput, editorDto } from "@/lib/dataset-api";
import { handleApi, NO_STORE, readBody, readOptionalBody, respond } from "@/server/api";
import { datasetDelete, datasetEditor, datasetUpdate, getDatasetDeps } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** Todo lo que necesita el editor: la ficha, el borrador de quien pide, las versiones y las conexiones. */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(editorDto, await datasetEditor(getDatasetDeps(), ctx, datasetId)),
  );
}

/** Cambia nombre, carpeta, descripción o conexión. */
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

/** Borra el dataset. Si algo lo usa, hay que confirmar: `{"confirm": true}`. */
export async function DELETE(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { confirm } = await readOptionalBody(request, deleteInput, {});
    await datasetDelete(getDatasetDeps(), ctx, datasetId, confirm === true);
    return new NextResponse(null, { status: 204, headers: NO_STORE });
  });
}
