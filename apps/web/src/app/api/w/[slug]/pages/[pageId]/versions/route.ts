import { z } from "zod";
import {
  PAGE_MAX_BODY_BYTES,
  pageVersionInput,
  pageVersionSummaryDto,
  savedPageVersionDto,
} from "@/lib/page-api";
import { handleApi, readBody, respond } from "@/server/api";
import { getPageDeps, pageVersionDtoOf } from "@/server/page-api";
import { listPageVersions, savePageVersion } from "@/server/pages";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/** Las versiones de la página, de la más nueva a la más vieja. */
export async function GET(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const list = await listPageVersions(getPageDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      pageId,
    });
    return respond(z.array(pageVersionSummaryDto), list.map(pageVersionDtoOf));
  });
}

/** Guarda una versión nueva. No cambia lo publicado. */
export async function POST(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, pageVersionInput, PAGE_MAX_BODY_BYTES);
    const saved = await savePageVersion(getPageDeps(), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
      pageId,
      signal: request.signal,
    });
    return respond(
      savedPageVersionDto,
      {
        version: pageVersionDtoOf(saved.version),
        check: {
          publishable: saved.check.publishable,
          problems: [...saved.check.problems],
          warnings: [...saved.check.warnings],
        },
      },
      201,
    );
  });
}
