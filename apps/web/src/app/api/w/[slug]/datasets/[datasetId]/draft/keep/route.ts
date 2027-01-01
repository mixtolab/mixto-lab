import { keepInput, keptDto } from "@/lib/dataset-table/looks-api";
import { handleApi, readBody, respond } from "@/server/api";
import { keepRows } from "@/server/looks";
import { getQueryRunDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/** The query of a table written to bring only the rows that are looked at. It saves nothing. */
export async function POST(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, keepInput);
    const query = await keepRows(getQueryRunDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      datasetId,
      ...input,
    });
    return respond(keptDto, { query });
  });
}
