import { catalogSummaryResponse } from "@/lib/catalog-api";
import { handleApi, requestIdOf, respond } from "@/server/api";
import { refreshCatalog } from "@/server/catalog";
import { getConnectionDeps } from "@/server/connectors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * Lee el catálogo de la fuente por su conector y reemplaza la foto guardada. Es lo único que va
 * a la fuente. Responde lo que se guardó, sin la lista: la lista se pide con `GET catalog`.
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
