import { AppError, assertCan, isUuid } from "@mixto/core";
import { notePageOpen } from "@mixto/db";
import { NextResponse } from "next/server";
import { pageOpenInput } from "@/lib/page-api";
import { handleApi, readBody } from "@/server/api";
import { getDb } from "@/server/db";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/**
 * Notes that the person opened the page (ADR 0401). It is asked by the page already on screen: the
 * server also draws pages nobody opens, when a link to them comes into view.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async ({ actor, workspaceId }) => {
    assertCan(actor, "page.view", { type: "page", workspaceId, id: pageId });
    const { readyMs } = await readBody(request, pageOpenInput);
    const open = { workspaceId, pageId, userId: actor.userId, readyMs };
    if (!isUuid(pageId) || !(await notePageOpen(getDb(), open))) {
      throw new AppError("not_found", "Page not found");
    }
    return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
  });
}
