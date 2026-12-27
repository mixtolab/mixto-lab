import { handleApi } from "@/server/api";
import { getPageDeps } from "@/server/page-api";
import { pageDataResponse } from "@/server/page-data-response";
import { servePageData } from "@/server/page-viewer";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/**
 * Los datos de los widgets de una página publicada (tarea 8 de F2, ADR 0183): una respuesta por
 * partes, una línea JSON por widget apenas está lista (`lib/viewer/protocol.ts`).
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) =>
    pageDataResponse(request, ctx, pageId, (ask, provide) =>
      servePageData(
        getPageDeps(),
        ctx.actor,
        { workspaceId: ctx.workspaceId, pageId },
        ask,
        provide,
      ),
    ),
  );
}
