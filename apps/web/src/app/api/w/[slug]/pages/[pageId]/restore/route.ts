import { pageRestoredDto } from "@/lib/page-api";
import { handleApi, respond } from "@/server/api";
import { getPageDeps } from "@/server/page-api";
import { restorePage } from "@/server/pages";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/** Trae de vuelta una página borrada (ADR 0252). */
export async function POST(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      pageRestoredDto,
      await restorePage(getPageDeps(), ctx.actor, { workspaceId: ctx.workspaceId, pageId }),
    ),
  );
}
