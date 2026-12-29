import { loadBody } from "@/lib/file-api";
import { handleApi, readBody, requestIdOf } from "@/server/api";
import { getFileDeps } from "@/server/file-deps";
import { loadAsStream } from "@/server/file-load-stream";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string; uploadId: string }> };

/**
 * Loads the file into a table of the store, with the options and types the person confirmed. A table that
 * already exists is replaced, at once, only if the body says which (`replaces`); if not, it answers
 * `conflict` with reason `table_exists`. The response goes on counting the progress, one line of JSON at a
 * time, and ends with `done` (the table) or `error`. If whoever asks cuts the request, the load is cancelled
 * and the previous table stays.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, id, uploadId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, loadBody);
    return loadAsStream(getFileDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      uploadId,
      table: body.table,
      options: body.options ?? {},
      typeOverrides: body.typeOverrides ?? {},
      ...(body.replaces === undefined ? {} : { replaces: body.replaces }),
      signal: request.signal,
    });
  });
}
