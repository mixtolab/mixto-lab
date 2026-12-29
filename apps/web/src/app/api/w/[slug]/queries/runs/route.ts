import { runHistoryDto, runHistoryQuery } from "@/lib/run-history-api";
import { handleApi, readQuery, respond } from "@/server/api";
import { getDb } from "@/server/db";
import { listQueryRuns, readRunCursor } from "@/server/query-history";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/**
 * The run history, with filters (dataset, connection, who, state, origin and dates) and by pages:
 * the editor tab and the agent use it, with the permissions of whoever asks (ADR 0090). Whoever
 * sees the audit sees those of all people; whoever edits queries, their own.
 */
export async function GET(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { after, from, to, ...rest } = readQuery(request, runHistoryQuery);
    const page = await listQueryRuns({ db: getDb() }, ctx.actor, ctx.workspaceId, {
      ...rest,
      ...(from === undefined ? {} : { from: new Date(from) }),
      ...(to === undefined ? {} : { to: new Date(to) }),
      ...(after === undefined ? {} : { after: readRunCursor(after) }),
    });
    return respond(runHistoryDto, page);
  });
}
