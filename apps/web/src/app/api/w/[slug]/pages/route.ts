import { z } from "zod";
import { createdPageDto, newPageInput, PAGE_MAX_BODY_BYTES, pageSummaryDto } from "@/lib/page-api";
import { handleApi, readBody, respond } from "@/server/api";
import { getPageDeps, pageVersionDtoOf } from "@/server/page-api";
import { createPage, listPages } from "@/server/pages";

// Cada petición lee la base y la sesión: nunca se guarda una respuesta.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** Las páginas del espacio. Quien no edita páginas ve solo las publicadas. */
export async function GET(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(z.array(pageSummaryDto), await listPages(getPageDeps(), ctx.actor, ctx.workspaceId)),
  );
}

/** Crea una página con su primera versión, sin publicar. */
export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, newPageInput, PAGE_MAX_BODY_BYTES);
    const created = await createPage(getPageDeps(), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
      signal: request.signal,
    });
    return respond(
      createdPageDto,
      {
        page: created.page,
        version: pageVersionDtoOf(created.version),
        check: {
          publishable: created.check.publishable,
          problems: [...created.check.problems],
          warnings: [...created.check.warnings],
        },
      },
      201,
    );
  });
}
