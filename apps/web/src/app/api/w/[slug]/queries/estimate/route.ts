import { estimateDto } from "@/lib/run-history-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { estimateBodySchema, targetOf } from "@/server/query-api";
import { estimateQuery } from "@/server/query-run";
import { getQueryRunDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/**
 * Estima lo que costaría una consulta sin ejecutarla: el mismo cuerpo que `queries/run` (sin
 * `confirmRead`: aquí no hay nada que confirmar), con
 * los mismos permisos y el mismo acceso a datos, y la fuente solo responde su estimación. Una
 * fuente que no sabe estimar lo dice (`unsupported`); una que no informó nada también
 * (`unknown`): no se inventa un número (ADR 0090). No deja fila en el historial.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, estimateBodySchema);
    const deps = getQueryRunDeps(requestIdOf(request));
    const estimate = await estimateQuery(deps, ctx.actor, ctx.workspaceId, {
      target: targetOf(body),
      params: body.params,
      limits: body.limits,
      signal: request.signal,
    });
    return respond(estimateDto, estimate);
  });
}
