import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { runWithDateReview } from "@/server/dataset-dates";
import { editorRunResultSchema, runBodySchema, targetOf } from "@/server/query-api";
import { getQueryRunDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/**
 * Runs a query: a dataset (its published version or the draft of whoever asks) or a loose query
 * over a connection. It answers the rows, already with the limits applied. It waits for the answer
 * inside the request: what goes past the maximum time is asked through `queries/jobs`. If whoever
 * asks cuts the connection, the query is cancelled in the source.
 *
 * If the connection has a warning threshold and what the source estimates reaches it, it answers
 * 409 with `read_confirmation_required`, what was estimated and the threshold, without running:
 * whoever asks calls again with `confirmRead`, what they accepted to read (ADR 0090).
 */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, runBodySchema);
    const deps = getQueryRunDeps(requestIdOf(request));
    const result = await runWithDateReview(
      deps,
      ctx.actor,
      ctx.workspaceId,
      {
        target: targetOf(body),
        params: body.params,
        limits: body.limits,
        confirmRead: body.confirmRead,
        origin: "editor",
        signal: request.signal,
      },
      "skipDateReview" in body && body.skipDateReview === true,
    );
    return respond(editorRunResultSchema, result);
  });
}
