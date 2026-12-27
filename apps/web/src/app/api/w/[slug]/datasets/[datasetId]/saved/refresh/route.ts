import { savedDatasetDto, savedRefreshInput } from "@/lib/saved-api";
import { handleApi, readOptionalBody, requestIdOf } from "@/server/api";
import { streamProgress } from "@/server/file-load-stream";
import { getSavedDatasetDeps } from "@/server/query-run-deps";
import { refreshSavedDataset, type SavedProgress } from "@/server/saved-datasets";
import { savedDatasetView } from "@/server/saved-view";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/**
 * Refresca a mano un dataset guardado (ADR 0269): lee entera su versión publicada y cambia la
 * copia de una vez. Si falla, o quien pide corta la petición, la copia anterior sigue sirviendo. La
 * respuesta cuenta el avance, una línea de JSON por vez.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { confirmRead } = await readOptionalBody(request, savedRefreshInput, {});
    const deps = getSavedDatasetDeps(requestIdOf(request));
    return streamProgress<SavedProgress>(async (onProgress) => ({
      saved: savedDatasetDto.parse(
        savedDatasetView(
          await refreshSavedDataset(deps, ctx.actor, {
            workspaceId: ctx.workspaceId,
            datasetId,
            confirmRead,
            signal: request.signal,
            onProgress,
          }),
        ),
      ),
    }));
  });
}
