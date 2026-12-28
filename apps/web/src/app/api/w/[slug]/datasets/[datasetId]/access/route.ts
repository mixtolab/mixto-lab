import { columnClassesInput, datasetAccessDto } from "@/lib/data-access-api";
import { handleApi, readBody, respond } from "@/server/api";
import { changeDatasetColumnClasses, datasetAccessSheet } from "@/server/data-access-api";
import { getDb } from "@/server/db";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/**
 * El acceso a los datos de un dataset, para quien lo administra (`data_access.manage`): la clase
 * de cada columna y lo que hace falta saber antes de cambiarla (ADR 0273). No trae ningún valor.
 */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(datasetAccessDto, await datasetAccessSheet({ db: getDb() }, ctx, datasetId)),
  );
}

/**
 * Cambia la clase de las columnas. El cuerpo trae todas las columnas con clase y la huella de la
 * política que se vio (`expectedRevision`): si otra persona la cambió entre medio, responde 409
 * (motivo `stale_access`) y no guarda nada. Las políticas de fila no se tocan.
 */
export async function PATCH(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, columnClassesInput);
    return respond(
      datasetAccessDto,
      await changeDatasetColumnClasses({ db: getDb() }, ctx, datasetId, input),
    );
  });
}
