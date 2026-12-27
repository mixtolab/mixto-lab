import { catalogResourceQuery, catalogResourceResponse } from "@/lib/catalog-api";
import { handleApi, readQuery, requestIdOf, respond } from "@/server/api";
import { getCatalogResource } from "@/server/catalog";
import { getConnectionDeps } from "@/server/connectors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * Un recurso de la foto guardada con todas sus columnas. La ruta del recurso va en `path`, como
 * una lista en JSON: `?path=["ventas","pedidos"]`.
 */
export async function GET(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { path } = readQuery(request, catalogResourceQuery);
    const found = await getCatalogResource(getConnectionDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      path,
    });
    return respond(catalogResourceResponse, { catalog: found.summary, resource: found.resource });
  });
}
