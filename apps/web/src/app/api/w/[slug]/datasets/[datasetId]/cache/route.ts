import { cachePolicyInput, cacheSettingsDto } from "@/lib/cache-api";
import { handleApi, readBody, respond } from "@/server/api";
import { getDatasetCacheSettings, setDatasetCachePolicy } from "@/server/cache-settings";
import { getCacheSettingsDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** La política de caché de un dataset y la que rige hoy (la suya, la de su conexión o la de la instalación). */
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

/** Elige la política del dataset. `{"policy": null}` la quita y vuelve a heredar. */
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
