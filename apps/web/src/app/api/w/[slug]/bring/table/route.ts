import { seenTableDto, seenTableInput } from "@/lib/bring/api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { seeTable } from "@/server/bring";
import { getBringDeps } from "@/server/bring-deps";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** The first rows of a table, before bringing it or joining it. It saves nothing. */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, seenTableInput);
    const seen = await seeTable(getBringDeps(requestIdOf(request)), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
      signal: request.signal,
    });
    return respond(seenTableDto, seen);
  });
}
