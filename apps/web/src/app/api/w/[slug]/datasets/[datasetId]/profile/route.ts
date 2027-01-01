import { datasetProfileDto, datasetProfileInput } from "@/lib/column-profile/profile";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { datasetProfile } from "@/server/column-profile";
import { getQueryRunDeps } from "@/server/query-run-deps";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** What each column of the published dataset brings, worked out once per reading (ADR 0371). */
export async function POST(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { asked, again, confirmRead } = await readBody(request, datasetProfileInput);
    const deps = getQueryRunDeps(requestIdOf(request));
    const profile = await datasetProfile(deps, ctx.actor, ctx.workspaceId, {
      datasetId,
      asked,
      again,
      ...(confirmRead === undefined ? {} : { confirmRead }),
      signal: request.signal,
    });
    return respond(datasetProfileDto, profile);
  });
}
