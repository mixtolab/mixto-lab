import { PAGE_MAX_BODY_BYTES, pageValidateInput, pageValidationDto } from "@/lib/page-api";
import { handleApi, readBody, respond } from "@/server/api";
import { getPageDeps } from "@/server/page-api";
import { validatePageDraft } from "@/server/pages";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** Revisa un documento sin guardarlo: cada error con su ruta y su razón. */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, pageValidateInput, PAGE_MAX_BODY_BYTES);
    const result = await validatePageDraft(getPageDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      document: input.document,
      signal: request.signal,
      ...(input.pageId === undefined ? {} : { pageId: input.pageId }),
    });
    return respond(pageValidationDto, {
      valid: result.valid,
      publishable: result.publishable,
      problems: [...result.problems],
      warnings: [...result.warnings],
    });
  });
}
