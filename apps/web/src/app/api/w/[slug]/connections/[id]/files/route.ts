import { filesResponse, startUploadBody, uploadResponse } from "@/lib/file-api";
import { handleApi, readBody, requestIdOf, respond } from "@/server/api";
import { getFileDeps } from "@/server/file-deps";
import { listFiles, startUpload } from "@/server/files";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string }> };

/** The tables loaded from the connection and the files that are waiting, with the installation caps. */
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

/** Announces a file: answers with the size of each chunk and how many there are. */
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
