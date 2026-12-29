import { handleApi } from "@/server/api";
import { getPageDeps } from "@/server/page-api";
import { pageDataResponse } from "@/server/page-data-response";
import { servePageData } from "@/server/page-viewer";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/**
 * The data of the widgets of a published page (F2 task 8, ADR 0183): a response in parts, one JSON
 * line per widget as soon as it is ready (`lib/viewer/protocol.ts`).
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
