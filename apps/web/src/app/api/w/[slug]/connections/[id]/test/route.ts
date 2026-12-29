import { z } from "zod";
import { testReportDto } from "@/lib/connection-api";
import { handleApi, requestIdOf, respond } from "@/server/api";
import { testConnection } from "@/server/connections";
import { getConnectionDeps } from "@/server/connectors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * Tests the saved connection, step by step, and notes when and how it went. The diagnosis brings
 * the original message of the source on each step that failed: it is for whoever administers the
 * connection.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const report = await testConnection(getConnectionDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      signal: request.signal,
    });
    return respond(z.object({ report: testReportDto }), { report });
  });
}
