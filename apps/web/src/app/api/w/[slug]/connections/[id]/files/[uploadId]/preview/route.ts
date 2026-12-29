import { previewBody, previewResponse } from "@/lib/file-api";
import { handleApi, readOptionalBody, requestIdOf, respond, withSourceDetail } from "@/server/api";
import { getFileDeps } from "@/server/file-deps";
import { previewUpload } from "@/server/files";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string; uploadId: string }> };

/**
 * The preview of the file with the options asked for: the columns with the type the connector
 * infers, looking at the whole file, and the first rows. It loads nothing.
 *
 * A file that cannot be read carries, besides the code, what the connector said (on which line or
 * in which column the failure is), like the last line of a load: whoever asks can already see the
 * file.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, id, uploadId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readOptionalBody(request, previewBody, {});
    return withSourceDetail(async () =>
      respond(
        previewResponse,
        await previewUpload(getFileDeps(requestIdOf(request)), ctx.actor, {
          workspaceId: ctx.workspaceId,
          connectionId: id,
          uploadId,
          options: body.options ?? {},
          signal: request.signal,
        }),
      ),
    );
  });
}
