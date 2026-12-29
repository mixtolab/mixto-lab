import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { jobViewSchema, runBodySchema, targetOf } from "@/server/query-api";
import { submitQueryJob } from "@/server/query-jobs";
import { getQueryJobDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/**
 * Asks for a long query: the same as `queries/run`, but it runs through the queue and answers at
 * once (202) with its number. The state and the result are asked through `queries/jobs/[jobId]`. It
 * checks the permission, the parameters and the read-only filter before accepting it.
 *
 * The connection's warning threshold (ADR 0090) is looked at on running, with the estimate of that
 * moment: without `confirmRead`, a query whose estimate reaches it ends failed with
 * `read_confirmation_required` and does not run.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, runBodySchema);
    const job = await submitQueryJob(
      getQueryJobDeps(requestIdOf(request)),
      ctx.actor,
      ctx.workspaceId,
      {
        target: targetOf(body),
        params: body.params,
        limits: body.limits,
        confirmRead: body.confirmRead,
        origin: "editor",
      },
    );
    return respond(jobViewSchema, job, 202);
  });
}
