import { cacheSettingsDto, prewarmInput } from "@/lib/cache-api";
import { handleApi, readBody, respond } from "@/server/api";
import { setDatasetPrewarm } from "@/server/cache-settings";
import { getCacheSettingsDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/**
 * Turns the prewarming of the dataset on or off. On, the queue recalculates its published version,
 * with the default values, as soon as what was saved expires, with the permissions of whoever
 * turned it on.
 */
export async function PUT(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { enabled } = await readBody(request, prewarmInput);
    return respond(
      cacheSettingsDto,
      await setDatasetPrewarm(
        getCacheSettingsDeps(),
        ctx.actor,
        { workspaceId: ctx.workspaceId, datasetId },
        enabled,
      ),
    );
  });
}
