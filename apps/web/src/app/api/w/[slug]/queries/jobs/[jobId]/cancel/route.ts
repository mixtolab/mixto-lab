import { handleApi, requestIdOf, respond } from "@/server/api";
import { jobViewSchema } from "@/server/query-api";
import { cancelQueryJob } from "@/server/query-jobs";
import { getQueryJobDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; jobId: string }> };

/**
 * Pide cancelar una consulta larga. Si no había empezado, queda cancelada al instante; si corre,
 * se corta en la fuente en cuanto quien la corre ve la marca. Cancelar una que ya terminó no hace
 * nada. Responde su estado.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, jobId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      jobViewSchema,
      await cancelQueryJob(
        getQueryJobDeps(requestIdOf(request)),
        ctx.actor,
        ctx.workspaceId,
        jobId,
      ),
    ),
  );
}
