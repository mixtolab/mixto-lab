import { cacheSettingsDto, staleInput } from "@/lib/cache-api";
import { handleApi, readBody, respond } from "@/server/api";
import { setDatasetStale } from "@/server/cache-settings";
import { getCacheSettingsDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/**
 * Turns the dataset's "serve and refresh" on or off (ADR 0111): with `{"seconds": n}`, what was
 * saved and already expired is delivered, marked, up to `n` seconds after its expiry while the
 * queue recalculates it; with `{"seconds": null}`, the expired is never delivered.
 */
export async function PUT(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { seconds } = await readBody(request, staleInput);
    return respond(
      cacheSettingsDto,
      await setDatasetStale(
        getCacheSettingsDeps(),
        ctx.actor,
        { workspaceId: ctx.workspaceId, datasetId },
        seconds,
      ),
    );
  });
}
