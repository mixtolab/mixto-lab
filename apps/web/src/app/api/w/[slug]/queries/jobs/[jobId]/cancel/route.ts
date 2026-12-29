import { handleApi, requestIdOf, respond } from "@/server/api";
import { jobViewSchema } from "@/server/query-api";
import { cancelQueryJob } from "@/server/query-jobs";
import { getQueryJobDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; jobId: string }> };

/**
 * Asks to cancel a long query. If it had not started, it is left cancelled at once; if it is
 * running, it is cut in the source as soon as whoever runs it sees the mark. Cancelling one that
 * already finished does nothing. It answers its state.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, jobId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      jobViewSchema,
      await cancelQueryJob(
        getQueryJobDeps(requestIdOf(request)),
        ctx.actor,
        ctx.workspaceId,
        jobId,
      ),
    ),
  );
}
