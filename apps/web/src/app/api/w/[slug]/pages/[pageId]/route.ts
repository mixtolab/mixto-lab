import { NextResponse } from "next/server";
import { pageDto, pageRenamedDto, pageRenameInput } from "@/lib/page-api";
import { handleApi, readBody, respond } from "@/server/api";
import { getPageDeps } from "@/server/page-api";
import { deletePage, getPage, renamePage } from "@/server/pages";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/** La página con su documento publicado. */
export async function GET(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      pageDto,
      await getPage(getPageDeps(), ctx.actor, { workspaceId: ctx.workspaceId, pageId }),
    ),
  );
}

/** Cambia el nombre y la carpeta de la página. */
export async function PATCH(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, pageRenameInput);
    const renamed = await renamePage(getPageDeps(), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
      pageId,
      signal: request.signal,
    });
    return respond(pageRenamedDto, renamed);
  });
}

/** Borra la página. Se puede restaurar (ADR 0252). */
export async function DELETE(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) => {
    await deletePage(getPageDeps(), ctx.actor, { workspaceId: ctx.workspaceId, pageId });
    return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
  });
}
