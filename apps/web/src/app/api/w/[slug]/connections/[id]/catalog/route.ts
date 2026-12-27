import { catalogQuery, catalogResponse } from "@/lib/catalog-api";
import { handleApi, readQuery, requestIdOf, respond } from "@/server/api";
import { getCatalog } from "@/server/catalog";
import { getConnectionDeps } from "@/server/connectors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * Una página de la foto guardada del catálogo, con búsqueda (`q`), filtro por grupo (`group`, el
 * primer nivel de la ruta) y página (`offset`, `limit`). Nunca va a la fuente: si todavía no se
 * leyó, `catalog` viene en `null` y se lee con `POST catalog/refresh`.
 */
export async function GET(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const query = readQuery(request, catalogQuery);
    const catalog = await getCatalog(getConnectionDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      ...(query.q === undefined ? {} : { q: query.q }),
      ...(query.group === undefined ? {} : { group: query.group }),
      ...(query.offset === undefined ? {} : { offset: query.offset }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    });
    return respond(catalogResponse, { catalog });
  });
}
