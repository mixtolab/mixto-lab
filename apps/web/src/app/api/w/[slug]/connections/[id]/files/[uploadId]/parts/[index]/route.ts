import { handleApi, NO_STORE, readBytes, requestIdOf } from "@/server/api";
import { getFileDeps } from "@/server/file-deps";
import { putPart, UPLOAD_PART_BYTES } from "@/server/files";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string; uploadId: string; index: string }> };

/**
 * Sube un trozo del archivo: el cuerpo son los bytes tal cual. Tiene que pesar lo que dijo
 * `POST .../files` (`partSize`, y el resto en el último); volver a subir un trozo lo reemplaza.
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
