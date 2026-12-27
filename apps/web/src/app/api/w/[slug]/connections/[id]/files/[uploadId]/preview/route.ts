import { previewBody, previewResponse } from "@/lib/file-api";
import { handleApi, readOptionalBody, requestIdOf, respond, withSourceDetail } from "@/server/api";
import { getFileDeps } from "@/server/file-deps";
import { previewUpload } from "@/server/files";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string; uploadId: string }> };

/**
 * La vista previa del archivo con las opciones que se pidan: las columnas con el tipo que infiere
 * el conector, mirando todo el archivo, y las primeras filas. No carga nada.
 *
 * Un archivo que no se lee lleva, además del código, lo que dijo el conector (en qué línea o en qué
 * columna está la falla), como la última línea de una carga: quien pide ya puede ver el archivo.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, id, uploadId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readOptionalBody(request, previewBody, {});
    return withSourceDetail(async () =>
      respond(
        previewResponse,
        await previewUpload(getFileDeps(requestIdOf(request)), ctx.actor, {
          workspaceId: ctx.workspaceId,
          connectionId: id,
          uploadId,
          options: body.options ?? {},
          signal: request.signal,
        }),
      ),
    );
  });
}
