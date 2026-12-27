import { z } from "zod";
import { testReportDto } from "@/lib/connection-api";
import { handleApi, requestIdOf, respond } from "@/server/api";
import { testConnection } from "@/server/connections";
import { getConnectionDeps } from "@/server/connectors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * Prueba la conexión guardada, paso por paso, y anota cuándo y cómo salió. El diagnóstico trae
 * el mensaje original de la fuente en cada paso que falló: es para quien administra la conexión.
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
