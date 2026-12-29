import { dataModelAnswerDto, dataModelQueryInput } from "@/lib/data-model-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { askDataModel } from "@/server/model-query";
import { getQueryRunDeps } from "@/server/query-run-deps";

// Cada petición lee la base y la sesión: nunca se guarda una respuesta.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string }> };

/** Una pregunta a lo publicado del modelo, con los permisos de quien pregunta. */
export async function POST(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { confirmRead, ...question } = await readBody(request, dataModelQueryInput);
    const { answer, saved, summaries } = await askDataModel(
      getQueryRunDeps(requestIdOf(request)),
      ctx.actor,
      ctx.workspaceId,
      {
        modelId,
        question,
        origin: "editor",
        ...(confirmRead === undefined ? {} : { confirmRead }),
        signal: request.signal,
      },
    );
    return respond(dataModelAnswerDto, {
      columns: answer.columns.map((column) => ({ ...column })),
      rows: answer.rows.map((row) => [...row]),
      restRow: answer.restRow,
      notices: answer.notices.map((notice) => ({ ...notice })),
      saved: saved === null ? null : { readAt: saved.readAt.toISOString(), late: saved.late },
      summaries: summaries.map((one) => ({ ...one, tables: [...one.tables] })),
    });
  });
}
