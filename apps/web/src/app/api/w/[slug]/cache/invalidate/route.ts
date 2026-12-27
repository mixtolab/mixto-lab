import { cacheInvalidationDto } from "@/lib/cache-api";
import { handleApi, respond } from "@/server/api";
import { invalidateCache } from "@/server/cache-invalidation";
import { getCacheInvalidationDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** Invalida todo lo guardado de las consultas del espacio. Deja una fila en la auditoría. */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const done = await invalidateCache(getCacheInvalidationDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      scope: { kind: "all" },
    });
    return respond(cacheInvalidationDto, {
      scope: done.scope.kind,
      invalidatedAt: done.invalidatedAt.toISOString(),
    });
  });
}
