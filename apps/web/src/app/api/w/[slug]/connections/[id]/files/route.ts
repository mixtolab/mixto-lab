import { filesResponse, startUploadBody, uploadResponse } from "@/lib/file-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { getFileDeps } from "@/server/file-deps";
import { listFiles, startUpload } from "@/server/files";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/** Las tablas cargadas desde la conexión y los archivos que esperan, con los topes de la instalación. */
export async function GET(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(
      filesResponse,
      await listFiles(getFileDeps(requestIdOf(request)), ctx.actor, {
        workspaceId: ctx.workspaceId,
        connectionId: id,
      }),
    ),
  );
}

/** Anuncia un archivo: responde con el tamaño de cada trozo y cuántos son. */
export async function POST(request: Request, { params }: Params) {
  const { slug, id } = await params;
  return handleApi(request, slug, async (ctx) => {
    const body = await readBody(request, startUploadBody);
    const started = await startUpload(getFileDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      fileName: body.name,
      size: body.size,
    });
    return respond(uploadResponse, started, 201);
  });
}
