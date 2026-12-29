import { serveAnalyst } from "@/server/analyst-api";
import { handleApi } from "@/server/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/** Findings about a published page, or the answer to a question about it (ADR 0300). */
export async function POST(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, (ctx) => serveAnalyst(request, ctx, pageId));
}
