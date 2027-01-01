import { handleApi } from "@/server/api";
import { getPageDeps } from "@/server/page-api";
import { pageDataResponse } from "@/server/page-data-response";
import { serveDraftData } from "@/server/page-viewer";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string; versionId: string }> };

/**
 * The data of the preview of a saved version, for whoever edits pages (ADR 0236). The body is that
 * of the published page route; the links come from the saved version.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, pageId, versionId } = await params;
  return handleApi(request, slug, async (ctx) =>
    pageDataResponse(
      request,
      ctx,
      pageId,
      (ask, provide) =>
        serveDraftData(
          getPageDeps(),
          ctx.actor,
          { workspaceId: ctx.workspaceId, pageId, versionId },
          ask,
          provide,
        ),
      { naming: true },
    ),
  );
}
