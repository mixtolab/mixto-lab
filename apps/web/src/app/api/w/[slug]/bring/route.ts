import { bringInput, bringSourcesDto, broughtDto } from "@/lib/bring/api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { bringTable } from "@/server/bring";
import { getBringDeps } from "@/server/bring-deps";
import { listSourceTables } from "@/server/source-tables";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** What each source has to bring, or what it has of what is looked for (ADR 0391). */
export async function GET(request: Request, { params }: Params) {
  const { slug } = await params;
  const q = new URL(request.url).searchParams.get("q") ?? "";
  return handleApi(request, slug, async (ctx) => {
    const { sources } = getBringDeps(requestIdOf(request));
    return respond(
      bringSourcesDto,
      await listSourceTables(sources, ctx.actor, { workspaceId: ctx.workspaceId, q }),
    );
  });
}

/** Leaves a table as a published dataset, joins it with another one, or both. */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, bringInput);
    const brought = await bringTable(getBringDeps(requestIdOf(request)), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
      signal: request.signal,
    });
    return respond(broughtDto, brought, 201);
  });
}
