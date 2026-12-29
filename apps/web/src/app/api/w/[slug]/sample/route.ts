import { createdSampleDto, createSampleBody } from "@/lib/sample-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { getConnectionDeps } from "@/server/connectors";
import { getDatasetDeps } from "@/server/dataset-api";
import { getFileDeps } from "@/server/file-deps";
import { getPageDeps } from "@/server/page-api";
import { createSample } from "@/server/sample/create";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** Creates the sample: a file, its dataset and its published page. Answers the page's address. */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { locale } = await readBody(request, createSampleBody);
    const requestId = requestIdOf(request);
    const connections = getConnectionDeps(requestId);
    const { pageSlug } = await createSample(
      {
        files: { ...connections, ...getFileDeps(requestId) },
        datasets: getDatasetDeps(),
        pages: getPageDeps(),
        logger: connections.logger,
      },
      ctx.actor,
      { workspaceId: ctx.workspaceId, locale, signal: request.signal },
    );
    return respond(createdSampleDto, { page: pageSlug }, 201);
  });
}
