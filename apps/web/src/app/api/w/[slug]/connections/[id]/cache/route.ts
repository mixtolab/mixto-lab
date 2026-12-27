import { cachePolicyInput, cacheSettingsDto } from "@/lib/cache-api";
import { handleApi, readBody, respond } from "@/server/api";
import { getConnectionCacheSettings, setConnectionCachePolicy } from "@/server/cache-settings";
import { getCacheSettingsDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/** La política de caché por defecto de una conexión: la que heredan sus datasets sin política propia. */
export async function GET(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      cacheSettingsDto,
      await getConnectionCacheSettings(getCacheSettingsDeps(), ctx.actor, {
        workspaceId: ctx.workspaceId,
        connectionId: id,
      }),
    ),
  );
}

/** Elige la política por defecto de la conexión. `{"policy": null}` la quita. */
export async function PUT(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { policy } = await readBody(request, cachePolicyInput);
    return respond(
      cacheSettingsDto,
      await setConnectionCachePolicy(
        getCacheSettingsDeps(),
        ctx.actor,
        { workspaceId: ctx.workspaceId, connectionId: id },
        policy,
      ),
    );
  });
}
