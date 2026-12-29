import { catalogHintsQuery, catalogHintsResponse } from "@/lib/catalog-api";
import { handleApi, readQuery, requestIdOf, respond } from "@/server/api";
import { getCatalogHints } from "@/server/catalog";
import { getConnectionDeps } from "@/server/connectors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * The names the dataset editor offers: tables that match `q` and the columns of the paths in
 * `tables`. It reads only the saved snapshot. It asks for `query.edit` and seeing the whole
 * connection: a connection with a row rule or a protected column gives no names to whoever does not
 * see it whole.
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
