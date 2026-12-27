import { NextResponse } from "next/server";
import { pageStateInput } from "@/lib/page-api";
import { handleApi, readBody } from "@/server/api";
import { getPageDeps } from "@/server/page-api";
import { rememberPageVariables } from "@/server/page-preference";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/** Lo que la persona eligió en las variables que se recuerdan (ADR 0178). Solo la suya. */
export async function PATCH(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, pageStateInput);
    await rememberPageVariables(
      getPageDeps(),
      ctx.actor,
      { workspaceId: ctx.workspaceId, pageId },
      input,
    );
    return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
  });
}
