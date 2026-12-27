import { pageVersionDto } from "@/lib/page-api";
import { handleApi, respond } from "@/server/api";
import { getPageDeps, pageVersionDtoOf } from "@/server/page-api";
import { getPageVersion } from "@/server/pages";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string; versionId: string }> };

/** Una versión con su documento, para quien edita páginas. */
export async function GET(request: Request, { params }: Params) {
  const { slug, pageId, versionId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const version = await getPageVersion(getPageDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      pageId,
      versionId,
    });
    return respond(pageVersionDto, pageVersionDtoOf(version));
  });
}
