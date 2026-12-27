import { resourcePreviewBody, resourcePreviewResponse } from "@/lib/file-api";
import { handleApi, readOptionalBody, requestIdOf, respond, withSourceDetail } from "@/server/api";
import { getResourceDeps } from "@/server/file-deps";
import { previewResource } from "@/server/resource-load";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * Cómo se leería un recurso con las opciones que se pidan: las columnas con el tipo que infiere el
 * conector y las primeras filas. No carga nada (ADR 0091). Un recurso que no se lee dice además lo que
 * dijo el conector, como la vista previa de un archivo subido.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readOptionalBody(request, resourcePreviewBody, {});
    return withSourceDetail(async () =>
      respond(
        resourcePreviewResponse,
        await previewResource(getResourceDeps(requestIdOf(request)), ctx.actor, {
          workspaceId: ctx.workspaceId,
          connectionId: id,
          options: body.options ?? {},
          signal: request.signal,
        }),
      ),
    );
  });
}
