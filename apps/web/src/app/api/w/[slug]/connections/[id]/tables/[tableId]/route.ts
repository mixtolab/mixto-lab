import { handleApi, NO_STORE, requestIdOf } from "@/server/api";
import { getFileDeps } from "@/server/file-deps";
import { removeTable } from "@/server/files";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; id: string; tableId: string }> };

/** Quita una tabla cargada, con el archivo que la alimentó. Lo que se consultaba deja de verse. */
export async function DELETE(request: Request, { params }: Params) {
  const { slug, id, tableId } = await params;
  return handleApi(request, slug, async (ctx) => {
    await removeTable(getFileDeps(requestIdOf(request)), ctx.actor, {
      workspaceId: ctx.workspaceId,
      connectionId: id,
      materializationId: tableId,
    });
    return new Response(null, { status: 204, headers: NO_STORE });
  });
}
