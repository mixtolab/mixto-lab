import { resourcePreviewBody, resourcePreviewResponse } from "@/lib/file-api";
import { handleApi, readOptionalBody, requestIdOf, respond, withSourceDetail } from "@/server/api";
import { getResourceDeps } from "@/server/file-deps";
import { previewResource } from "@/server/resource-load";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * How a resource would be read with the options asked for: the columns with the type the connector
 * infers and the first rows. It loads nothing (ADR 0091). A resource that cannot be read also says
 * what the connector said, like the preview of an uploaded file.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readOptionalBody(request, resourcePreviewBody, {});
    return withSourceDetail(async () =>
      respond(
        resourcePreviewResponse,
        await previewResource(getResourceDeps(requestIdOf(request)), ctx.actor, {
          workspaceId: ctx.workspaceId,
          connectionId: id,
          options: body.options ?? {},
          signal: request.signal,
        }),
      ),
    );
  });
}
