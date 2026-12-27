import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { runBodySchema, runResultSchema, targetOf } from "@/server/query-api";
import { runQuery } from "@/server/query-run";
import { getQueryRunDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/**
 * Ejecuta una consulta: un dataset (su versión publicada o el borrador de quien pide) o una
 * consulta suelta sobre una conexión. Responde las filas, ya con los límites aplicados. Espera
 * la respuesta dentro de la petición: lo que pase del tiempo máximo se pide por `queries/jobs`.
 * Si quien pide corta la conexión, la consulta se cancela en la fuente.
 *
 * Si la conexión tiene umbral de aviso y lo que la fuente estima lo alcanza, responde 409 con
 * `read_confirmation_required`, lo estimado y el umbral, sin ejecutar: quien pide vuelve a
 * llamar con `confirmRead`, lo que aceptó leer (ADR 0090).
 */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, runBodySchema);
    const deps = getQueryRunDeps(requestIdOf(request));
    const result = await runQuery(deps, ctx.actor, ctx.workspaceId, {
      target: targetOf(body),
      params: body.params,
      limits: body.limits,
      confirmRead: body.confirmRead,
      origin: "editor",
      signal: request.signal,
    });
    return respond(runResultSchema, result);
  });
}
