import { handleApi, NO_STORE, requestIdOf } from "@/server/api";
import { getFileDeps } from "@/server/file-deps";
import { discardUpload } from "@/server/files";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string; uploadId: string }> };

/** Descarta un archivo subido que no se cargó. Uno que alimenta una tabla se va con ella. */
export async function DELETE(request: Request, { params }: Params) {
  const { slug, id, uploadId } = await params;
  return handleApi(request, slug, async (ctx) => {
    await discardUpload(getFileDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      uploadId,
    });
    return new Response(null, { status: 204, headers: NO_STORE });
  });
}
