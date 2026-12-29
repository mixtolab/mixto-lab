import { estimateDto } from "@/lib/run-history-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { estimateBodySchema, targetOf } from "@/server/query-api";
import { estimateQuery } from "@/server/query-run";
import { getQueryRunDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/**
 * Estimates what a query would cost without running it: the same body as `queries/run` (without
 * `confirmRead`: here there is nothing to confirm), with the same permissions and the same data
 * access, and the source only answers its estimate. A source that cannot estimate says so
 * (`unsupported`); one that reported nothing too (`unknown`): no number is invented (ADR 0090). It
 * leaves no row in the history.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, estimateBodySchema);
    const deps = getQueryRunDeps(requestIdOf(request));
    const estimate = await estimateQuery(deps, ctx.actor, ctx.workspaceId, {
      target: targetOf(body),
      params: body.params,
      limits: body.limits,
      signal: request.signal,
    });
    return respond(estimateDto, estimate);
  });
}
