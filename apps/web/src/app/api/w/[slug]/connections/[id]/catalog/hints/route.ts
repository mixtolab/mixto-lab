import { catalogHintsQuery, catalogHintsResponse } from "@/lib/catalog-api";
import { handleApi, readQuery, requestIdOf, respond } from "@/server/api";
import { getCatalogHints } from "@/server/catalog";
import { getConnectionDeps } from "@/server/connectors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * Los nombres que ofrece el editor de datasets: tablas que calzan con `q` y las columnas de las
 * rutas de `tables`. Lee solo la foto guardada. Pide `query.edit` y ver toda la conexión: una
 * conexión con una regla de fila o una columna protegida no da nombres a quien no la ve entera.
 */
export async function GET(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const query = readQuery(request, catalogHintsQuery);
    const hints = await getCatalogHints(getConnectionDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      q: query.q,
      tables: query.tables,
    });
    return respond(catalogHintsResponse, { hints });
  });
}
