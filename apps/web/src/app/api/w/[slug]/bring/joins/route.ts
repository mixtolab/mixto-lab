import { joinProposalsDto, joinProposalsInput } from "@/lib/bring/api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { getBringDeps } from "@/server/bring-deps";
import { joinProposals } from "@/server/joins";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** With which table one joins, by how many of its rows are found in it. It saves nothing. */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, joinProposalsInput);
    const found = await joinProposals(getBringDeps(requestIdOf(request)), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
      signal: request.signal,
    });
    return respond(joinProposalsDto, found);
  });
}
