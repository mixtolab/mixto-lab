import { resourcesResponse } from "@/lib/file-api";
import { handleApi, requestIdOf, respond } from "@/server/api";
import { getResourceDeps } from "@/server/file-deps";
import { listResourceTables } from "@/server/resource-load";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * The tables loaded from the resources of the connection, with how each one was read (ADR 0091).
 */
export async function GET(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      resourcesResponse,
      await listResourceTables(getResourceDeps(requestIdOf(request)), ctx.actor, {
        workspaceId: ctx.workspaceId,
        connectionId: id,
      }),
    ),
  );
}
