import { handleApi, requestIdOf } from "@/server/api";
import { getResourceDeps } from "@/server/file-deps";
import { streamLoad } from "@/server/file-load-stream";
import { refreshResource } from "@/server/resource-load";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string; tableId: string }> };

/**
 * Refreshes by hand a table loaded from a resource: reads it again with the options and types it
 * was loaded with (ADR 0091). It receives nothing else. It replaces the table at once, and if it
 * fails (or whoever asks cuts the request) the previous table stays whole. The response counts the
 * progress, like that of loading.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, id, tableId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const deps = getResourceDeps(requestIdOf(request));
    return streamLoad((onProgress) =>
      refreshResource(deps, ctx.actor, {
        workspaceId: ctx.workspaceId,
        connectionId: id,
        materializationId: tableId,
        signal: request.signal,
        onProgress,
      }),
    );
  });
}
