import { uploadResponse } from "@/lib/file-api";
import { handleApi, requestIdOf, respond } from "@/server/api";
import { getFileDeps } from "@/server/file-deps";
import { completeUpload } from "@/server/files";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string; uploadId: string }> };

/** Closes the upload: checks that all the chunks are there and that the size fits. */
export async function POST(request: Request, { params }: Params) {
  const { slug, id, uploadId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      uploadResponse,
      await completeUpload(getFileDeps(requestIdOf(request)), ctx.actor, {
        workspaceId: ctx.workspaceId,
        connectionId: id,
        uploadId,
      }),
    ),
  );
}
