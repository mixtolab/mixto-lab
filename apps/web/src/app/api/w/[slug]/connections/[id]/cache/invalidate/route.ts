import { cacheInvalidationDto } from "@/lib/cache-api";
import { handleApi, respond } from "@/server/api";
import { invalidateCache } from "@/server/cache-invalidation";
import { getCacheInvalidationDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/** Invalidates what is saved of all the datasets of a connection. Leaves a row in the audit. */
export async function POST(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const done = await invalidateCache(getCacheInvalidationDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      scope: { kind: "connection", connectionId: id },
    });
    return respond(cacheInvalidationDto, {
      scope: done.scope.kind,
      invalidatedAt: done.invalidatedAt.toISOString(),
    });
  });
}
