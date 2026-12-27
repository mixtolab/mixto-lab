import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { jobViewSchema, runBodySchema, targetOf } from "@/server/query-api";
import { submitQueryJob } from "@/server/query-jobs";
import { getQueryJobDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/**
 * Pide una consulta larga: lo mismo que `queries/run`, pero corre por la cola y responde de
 * inmediato (202) con su número. El estado y el resultado se piden por `queries/jobs/[jobId]`.
 * Revisa el permiso, los parámetros y el filtro de solo lectura antes de aceptarla.
 *
 * El umbral de aviso de la conexión (ADR 0090) se mira al correr, con la estimación de ese
 * momento: sin `confirmRead`, una consulta cuya estimación lo alcanza termina fallida con
 * `read_confirmation_required` y no se ejecuta.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, runBodySchema);
    const job = await submitQueryJob(
      getQueryJobDeps(requestIdOf(request)),
      ctx.actor,
      ctx.workspaceId,
      {
        target: targetOf(body),
        params: body.params,
        limits: body.limits,
        confirmRead: body.confirmRead,
        origin: "editor",
      },
    );
    return respond(jobViewSchema, job, 202);
  });
}
