import { z } from "zod";
import {
  connectionDetailDto,
  connectionSummaryDto,
  createConnectionBody,
} from "@/lib/connection-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { createConnection, listConnections } from "@/server/connections";
import { getConnectionDeps } from "@/server/connectors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/**
 * The connections of the workspace, without a single secret: of each one only that it is saved is
 * said.
 */
export async function GET(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const deps = getConnectionDeps(requestIdOf(request));
    const connections = await listConnections(deps, ctx.actor, ctx.workspaceId);
    return respond(z.object({ connections: z.array(connectionSummaryDto) }), { connections });
  });
}

export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, createConnectionBody);
    const connection = await createConnection(getConnectionDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      ...body,
    });
    return respond(z.object({ connection: connectionDetailDto }), { connection }, 201);
  });
}
