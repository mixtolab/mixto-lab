import { savedDatasetDto, savedSettingsInput } from "@/lib/saved-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { getSavedDatasetDeps } from "@/server/query-run-deps";
import { getSavedDataset, setSavedDataset } from "@/server/saved-datasets";
import { savedDatasetView } from "@/server/saved-view";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** How the dataset is saved, the copy it has and how its refresh is going (ADR 0269). */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      savedDatasetDto,
      savedDatasetView(
        await getSavedDataset(getSavedDatasetDeps(requestIdOf(request)), ctx.actor, {
          workspaceId: ctx.workspaceId,
          datasetId,
        }),
      ),
    ),
  );
}

/**
 * Chooses whether it is queried live or saved, with which limits and how often it is expected up to
 * date.
 */
export async function PUT(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const settings = await readBody(request, savedSettingsInput);
    return respond(
      savedDatasetDto,
      savedDatasetView(
        await setSavedDataset(
          getSavedDatasetDeps(requestIdOf(request)),
          ctx.actor,
          { workspaceId: ctx.workspaceId, datasetId },
          settings,
        ),
      ),
    );
  });
}
