import { handleApi, requestIdOf } from "@/server/api";
import { getResourceDeps } from "@/server/file-deps";
import { streamLoad } from "@/server/file-load-stream";
import { refreshResource } from "@/server/resource-load";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string; tableId: string }> };

/**
 * Refresca a mano una tabla cargada desde un recurso: vuelve a leerlo con las opciones y los tipos
 * con que se cargó (ADR 0091). No recibe nada más. Reemplaza la tabla de una vez, y si falla (o
 * quien pide corta la petición) la tabla anterior queda entera. La respuesta cuenta el avance,
 * como la de cargar.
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
