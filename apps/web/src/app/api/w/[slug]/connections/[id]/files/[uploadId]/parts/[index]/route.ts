import { handleApi, NO_STORE, readBytes, requestIdOf } from "@/server/api";
import { getFileDeps } from "@/server/file-deps";
import { putPart, UPLOAD_PART_BYTES } from "@/server/files";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string; uploadId: string; index: string }> };

/**
 * Uploads a chunk of the file: the body is the bytes as they are. It has to weigh what
 * `POST .../files` said (`partSize`, and the rest in the last one); uploading a chunk again
 * replaces it.
 */
export async function PUT(request: Request, { params }: Params) {
  const { slug, id, uploadId, index } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBytes(request, UPLOAD_PART_BYTES);
    await putPart(getFileDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      uploadId,
      index: /^\d{1,6}$/.test(index) ? Number(index) : -1,
      body,
    });
    return new Response(null, { status: 204, headers: NO_STORE });
  });
}
