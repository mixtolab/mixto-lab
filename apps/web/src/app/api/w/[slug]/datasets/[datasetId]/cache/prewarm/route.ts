import { cacheSettingsDto, prewarmInput } from "@/lib/cache-api";
import { handleApi, readBody, respond } from "@/server/api";
import { setDatasetPrewarm } from "@/server/cache-settings";
import { getCacheSettingsDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/**
 * Enciende o apaga el precalentado del dataset. Encendido, la cola recalcula su versión
 * publicada, con los valores por defecto, apenas vence lo guardado, con los permisos de quien lo
 * encendió.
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
