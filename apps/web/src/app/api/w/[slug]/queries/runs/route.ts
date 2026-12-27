import { runHistoryDto, runHistoryQuery } from "@/lib/run-history-api";
import { handleApi, readQuery, respond } from "@/server/api";
import { getDb } from "@/server/db";
import { listQueryRuns, readRunCursor } from "@/server/query-history";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/**
 * El historial de ejecuciones, con filtros (dataset, conexión, quién, estado, origen y fechas) y
 * por páginas: la usan la pestaña del editor y el agente, con los permisos de quien pide (ADR
 * 0090). Quien ve la auditoría ve las de todas las personas; quien edita consultas, las propias.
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
