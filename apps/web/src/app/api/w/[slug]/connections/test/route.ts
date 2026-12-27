import { z } from "zod";
import { draftTestBody, testReportDto } from "@/lib/connection-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { testConnectionDraft } from "@/server/connections";
import { getConnectionDeps } from "@/server/connectors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** Prueba datos que todavía no se guardan. No anota nada. */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, draftTestBody);
    const report = await testConnectionDraft(getConnectionDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectorId: body.connectorId,
      config: body.config,
      ...(body.connectionId === undefined ? {} : { connectionId: body.connectionId }),
      ...(body.clearSecrets === undefined ? {} : { clearSecrets: body.clearSecrets }),
      signal: request.signal,
    });
    return respond(z.object({ report: testReportDto }), { report });
  });
}
