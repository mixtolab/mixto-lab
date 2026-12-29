import { pagePublishInput, pageVersionSummaryDto } from "@/lib/page-api";
import { handleApi, readOptionalBody, respond } from "@/server/api";
import { getPageDeps, pageVersionDtoOf } from "@/server/page-api";
import { publishPageVersion } from "@/server/pages";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string; versionId: string }> };

/** Publishes a version. Publishing one older than the current one is going back to it. */
export async function POST(request: Request, { params }: Params) {
  const { slug, pageId, versionId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readOptionalBody(request, pagePublishInput, {});
    const version = await publishPageVersion(getPageDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      pageId,
      versionId,
      ...input,
      signal: request.signal,
    });
    return respond(pageVersionSummaryDto, pageVersionDtoOf(version));
  });
}
