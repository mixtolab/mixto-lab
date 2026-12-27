import { NextResponse } from "next/server";
import { measureVerificationInput } from "@/lib/data-model-api";
import { handleApi, NO_STORE, readBody } from "@/server/api";
import { getDataModelDeps } from "@/server/data-model-api";
import { unverifyDataModelMeasure, verifyDataModelMeasure } from "@/server/data-models";

// Cada petición lee la base y la sesión: nunca se guarda una respuesta.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string; measure: string }> };

/** Marca la medida como verificada, sobre la versión publicada que se tiene a la vista. */
export async function PUT(request: Request, { params }: Params) {
  const { slug, modelId, measure } = await params;
  return handleApi(request, slug, async (ctx) => {
    const seen = await readBody(request, measureVerificationInput);
    await verifyDataModelMeasure(getDataModelDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      modelId,
      measure,
      ...seen,
    });
    return new NextResponse(null, { status: 204, headers: NO_STORE });
  });
}

export async function DELETE(request: Request, { params }: Params) {
  const { slug, modelId, measure } = await params;
  return handleApi(request, slug, async (ctx) => {
    await unverifyDataModelMeasure(getDataModelDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      modelId,
      measure,
    });
    return new NextResponse(null, { status: 204, headers: NO_STORE });
  });
}
