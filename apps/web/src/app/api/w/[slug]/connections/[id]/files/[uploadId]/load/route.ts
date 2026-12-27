import { loadBody } from "@/lib/file-api";
import { handleApi, readBody, requestIdOf } from "@/server/api";
import { getFileDeps } from "@/server/file-deps";
import { loadAsStream } from "@/server/file-load-stream";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string; uploadId: string }> };

/**
 * Carga el archivo en una tabla del almacén, con las opciones y los tipos que la persona
 * confirmó. Una tabla que ya existe se reemplaza, de una vez, solo si el cuerpo dice cuál
 * (`replaces`); si no, responde `conflict` con motivo `table_exists`. La respuesta va contando el avance, una
 * línea de JSON por vez, y termina con `done` (la tabla) o `error`. Si quien pide corta la
 * petición, la carga se cancela y la tabla anterior queda.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, id, uploadId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, loadBody);
    return loadAsStream(getFileDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      uploadId,
      table: body.table,
      options: body.options ?? {},
      typeOverrides: body.typeOverrides ?? {},
      ...(body.replaces === undefined ? {} : { replaces: body.replaces }),
      signal: request.signal,
    });
  });
}
