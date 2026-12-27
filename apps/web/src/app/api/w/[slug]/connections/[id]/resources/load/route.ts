import { loadResourceBody } from "@/lib/file-api";
import { handleApi, readBody, requestIdOf } from "@/server/api";
import { getResourceDeps } from "@/server/file-deps";
import { streamLoad } from "@/server/file-load-stream";
import { loadResource } from "@/server/resource-load";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * Carga un recurso de la fuente en una tabla del almacén, con las opciones y los tipos que la
 * persona confirmó (ADR 0091). Una tabla que ya existe se reemplaza, de una vez, solo si el cuerpo
 * dice cuál (`replaces`); si no, responde `conflict` con motivo `table_exists`. La respuesta va
 * contando el avance, una línea de JSON por vez, y termina con `done` (la tabla) o `error`. Si
 * quien pide corta la petición, la carga se cancela y la tabla anterior queda.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, loadResourceBody);
    const deps = getResourceDeps(requestIdOf(request));
    return streamLoad((onProgress) =>
      loadResource(deps, ctx.actor, {
        workspaceId: ctx.workspaceId,
        connectionId: id,
        table: body.table,
        options: body.options ?? {},
        typeOverrides: body.typeOverrides ?? {},
        ...(body.replaces === undefined ? {} : { replaces: body.replaces }),
        signal: request.signal,
        onProgress,
      }),
    );
  });
}
