import { savedDatasetDto, savedSettingsInput } from "@/lib/saved-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { getSavedDatasetDeps } from "@/server/query-run-deps";
import { getSavedDataset, setSavedDataset } from "@/server/saved-datasets";
import { savedDatasetView } from "@/server/saved-view";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** Cómo se guarda el dataset, la copia que tiene y cómo va su refresco (ADR 0269). */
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

/** Elige si se consulta en vivo o guardado, con qué límites y cada cuánto se espera al día. */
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
