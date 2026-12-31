import { createLogger } from "@mixto/core";
import { PAGE_MAX_BODY_BYTES, pageDraftDto, pageDraftInput } from "@/lib/page-api";
import { resolveVariables } from "@/lib/viewer/variables-resolve";
import { handleApi, readBody, respond } from "@/server/api";
import { getConfig } from "@/server/config";
import { getPageDeps } from "@/server/page-api";
import { loadWrittenPage } from "@/server/page-viewer";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/**
 * How the page the editor has written looks, without saving it (ADR 0329). It asks for the same as
 * saving it: `page.edit`, a valid document and being able to read what it declares.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { document, search } = await readBody(request, pageDraftInput, PAGE_MAX_BODY_BYTES);
    const query = new URLSearchParams(search);
    const drawn = await loadWrittenPage(
      getPageDeps(),
      ctx.actor,
      { workspaceId: ctx.workspaceId, pageId, document },
      (page) => resolveVariables(page, { query }),
    );
    if (drawn.kind !== "published") return respond(pageDraftDto, { view: null });
    if (drawn.errors.length > 0) {
      const logger = createLogger({ level: getConfig().LOG_LEVEL });
      for (const { widget, error } of drawn.errors) {
        logger.error("viewer.widget_check_failed", { pageId, widget, error });
      }
    }
    return respond(pageDraftDto, { view: drawn.view });
  });
}
