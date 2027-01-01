import { z } from "zod";
import { MAX_BODY_BYTES } from "@/lib/dataset-api";
import { PAGE_MAX_BODY_BYTES } from "@/lib/page-api";
import { handleApi, readBody } from "@/server/api";
import { getPageDeps } from "@/server/page-api";
import { pageDataRequestSchema } from "@/server/page-data";
import { pageDataParts } from "@/server/page-data-response";
import { serveWrittenData } from "@/server/page-viewer";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/** The request of the published page, with the document in the place of its version. */
const input = pageDataRequestSchema.omit({ versionId: true }).extend({
  document: z.unknown(),
  /** What the editor proposes, and nobody asked to read (ADR 0369). */
  unasked: z.boolean().optional(),
});

/**
 * The data of what the editor has written, without saving it (ADR 0329). The document passes the
 * same door as on saving it before anything is read, and each dataset is asked for with the
 * permission of whoever looks.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { document, widgets, variables, unasked } = await readBody(
      request,
      input,
      PAGE_MAX_BODY_BYTES + MAX_BODY_BYTES,
    );
    const target = { workspaceId: ctx.workspaceId, pageId, document };
    return pageDataParts(
      request,
      ctx,
      pageId,
      { versionId: pageId, widgets, variables },
      (ask, provide) => serveWrittenData(getPageDeps(), ctx.actor, target, ask, provide),
      { naming: true, unasked },
    );
  });
}
