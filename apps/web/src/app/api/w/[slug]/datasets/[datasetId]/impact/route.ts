import { z } from "zod";
import { publishImpactDto } from "@/lib/publish-impact";
import { handleApi, readQuery, respond } from "@/server/api";
import { getPageDeps } from "@/server/page-api";
import { datasetPublishImpact } from "@/server/publish-impact";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

const query = z.object({ version: z.uuid().optional() });

/** What publishing that version, or the draft of whoever asks, would stop working. */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { version } = readQuery(request, query);
    const target = { workspaceId: ctx.workspaceId, datasetId, versionId: version };
    const impact = await datasetPublishImpact(getPageDeps(), ctx.actor, target, {
      signal: request.signal,
    });
    return respond(publishImpactDto, impact);
  });
}
