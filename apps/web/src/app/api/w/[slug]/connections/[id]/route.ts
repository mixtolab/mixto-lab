import { z } from "zod";
import { connectionDetailDto, updateConnectionBody } from "@/lib/connection-api";
import { handleApi, NO_STORE, readBody, requestIdOf, respond } from "@/server/api";
import { deleteConnection, getConnection, updateConnection } from "@/server/connections";
import { getConnectionDeps } from "@/server/connectors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

const detailResponse = z.object({ connection: connectionDetailDto });

/** A connection with its readable data of today. Secrets: only whether they are saved. */
export async function GET(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const connection = await getConnection(getConnectionDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
    });
    return respond(detailResponse, { connection });
  });
}

export async function PATCH(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, updateConnectionBody);
    const connection = await updateConnection(getConnectionDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.config === undefined ? {} : { config: body.config }),
      ...(body.clearSecrets === undefined ? {} : { clearSecrets: body.clearSecrets }),
      ...(body.queryLimits === undefined ? {} : { queryLimits: body.queryLimits }),
      ...(body.agentOutput === undefined ? {} : { agentOutput: body.agentOutput }),
      ...(body.agentSummary === undefined ? {} : { agentSummary: body.agentSummary }),
    });
    return respond(detailResponse, { connection });
  });
}

/** Deleting a connection datasets use answers 409 with `in_use` and how many use it. */
export async function DELETE(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    await deleteConnection(getConnectionDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
    });
    return new Response(null, { status: 204, headers: NO_STORE });
  });
}
