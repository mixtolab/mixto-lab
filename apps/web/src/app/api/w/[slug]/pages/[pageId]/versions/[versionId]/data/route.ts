import { handleApi } from "@/server/api";
import { getPageDeps } from "@/server/page-api";
import { pageDataResponse } from "@/server/page-data-response";
import { serveDraftData } from "@/server/page-viewer";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string; versionId: string }> };

/**
 * Los datos de la vista previa de una versión guardada, para quien edita páginas (ADR 0236). El
 * cuerpo es el de la ruta de la página publicada; los enlaces salen de la versión guardada.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, pageId, versionId } = await params;
  return handleApi(request, slug, async (ctx) =>
    pageDataResponse(request, ctx, pageId, (ask, provide) =>
      serveDraftData(
        getPageDeps(),
        ctx.actor,
        { workspaceId: ctx.workspaceId, pageId, versionId },
        ask,
        provide,
      ),
    ),
  );
}
