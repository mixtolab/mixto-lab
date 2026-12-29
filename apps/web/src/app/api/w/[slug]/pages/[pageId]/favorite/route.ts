import { NextResponse } from "next/server";
import { handleApi } from "@/server/api";
import { getPageDeps } from "@/server/page-api";
import { setPageFavorite } from "@/server/page-favorites";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/** Marks (`POST`) or unmarks (`DELETE`) the page as the person's favorite (ADR 0299). */
async function mark(request: Request, { params }: Params, favorite: boolean) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) => {
    await setPageFavorite(
      getPageDeps(),
      ctx.actor,
      { workspaceId: ctx.workspaceId, pageId },
      favorite,
    );
    return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
  });
}

export const POST = (request: Request, params: Params) => mark(request, params, true);
export const DELETE = (request: Request, params: Params) => mark(request, params, false);
