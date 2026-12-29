import { catalogSummaryResponse } from "@/lib/catalog-api";
import { handleApi, requestIdOf, respond } from "@/server/api";
import { refreshCatalog } from "@/server/catalog";
import { getConnectionDeps } from "@/server/connectors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * Reads the catalog of the source through its connector and replaces the saved snapshot. It is the
 * only thing that goes to the source. It answers what was saved, without the list: the list is
 * asked with `GET catalog`.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const catalog = await refreshCatalog(getConnectionDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      signal: request.signal,
    });
    return respond(catalogSummaryResponse, { catalog });
  });
}
