import { handleApi, requestIdOf, respond } from "@/server/api";
import { jobViewSchema } from "@/server/query-api";
import { getQueryJob } from "@/server/query-jobs";
import { getQueryJobDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; jobId: string }> };

/** El estado de una consulta larga y, si terminó bien, su resultado. Solo para quien la pidió. */
export async function GET(request: Request, { params }: Params) {
  const { slug, jobId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      jobViewSchema,
      await getQueryJob(getQueryJobDeps(requestIdOf(request)), ctx.actor, ctx.workspaceId, jobId),
    ),
  );
}
