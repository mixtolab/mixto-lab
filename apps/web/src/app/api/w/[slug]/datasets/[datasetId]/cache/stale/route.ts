import { cacheSettingsDto, staleInput } from "@/lib/cache-api";
import { handleApi, readBody, respond } from "@/server/api";
import { setDatasetStale } from "@/server/cache-settings";
import { getCacheSettingsDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/**
 * Enciende o apaga "servir y refrescar" del dataset (ADR 0111): con `{"seconds": n}`, lo guardado
 * ya vencido se entrega, marcado, hasta `n` segundos después de su vencimiento mientras la cola lo
 * recalcula; con `{"seconds": null}`, lo vencido nunca se entrega.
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
