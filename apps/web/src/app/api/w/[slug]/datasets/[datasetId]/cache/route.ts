import { cachePolicyInput, cacheSettingsDto } from "@/lib/cache-api";
import { handleApi, readBody, respond } from "@/server/api";
import { getDatasetCacheSettings, setDatasetCachePolicy } from "@/server/cache-settings";
import { getCacheSettingsDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/**
 * The cache policy of a dataset and the one that rules today (its own, that of its connection or that of the
 * installation).
 */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      cacheSettingsDto,
      await getDatasetCacheSettings(getCacheSettingsDeps(), ctx.actor, {
        workspaceId: ctx.workspaceId,
        datasetId,
      }),
    ),
  );
}

/** Chooses the dataset policy. `{"policy": null}` removes it and it inherits again. */
export async function PUT(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { policy } = await readBody(request, cachePolicyInput);
    return respond(
      cacheSettingsDto,
      await setDatasetCachePolicy(
        getCacheSettingsDeps(),
        ctx.actor,
        { workspaceId: ctx.workspaceId, datasetId },
        policy,
      ),
    );
  });
}
