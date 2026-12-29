import { savedDatasetDto, savedRefreshInput } from "@/lib/saved-api";
import { handleApi, readOptionalBody, requestIdOf } from "@/server/api";
import { streamProgress } from "@/server/file-load-stream";
import { getSavedDatasetDeps } from "@/server/query-run-deps";
import { refreshSavedDataset, type SavedProgress } from "@/server/saved-datasets";
import { savedDatasetView } from "@/server/saved-view";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/**
 * Refreshes a saved dataset by hand (ADR 0269): reads its published version whole and changes the
 * copy at once. If it fails, or whoever asks cuts the request, the previous copy goes on serving.
 * The response counts the progress, one line of JSON at a time.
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
