import { cachePolicyInput, cacheSettingsDto } from "@/lib/cache-api";
import { handleApi, readBody, respond } from "@/server/api";
import { getConnectionCacheSettings, setConnectionCachePolicy } from "@/server/cache-settings";
import { getCacheSettingsDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * The default cache policy of a connection: the one its datasets without a policy of their own inherit.
 */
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

/** Chooses the default policy of the connection. `{"policy": null}` removes it. */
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
