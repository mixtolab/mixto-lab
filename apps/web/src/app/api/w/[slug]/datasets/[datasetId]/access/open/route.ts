import { z } from "zod";
import { openDatasetsCursor, openDatasetsDto } from "@/lib/data-access-api";
import { handleApi, readQuery, respond } from "@/server/api";
import { openDatasetsPage } from "@/server/data-access-api";
import { getDb } from "@/server/db";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

const query = z.strictObject({ after: openDatasetsCursor });

/**
 * Una página más de los demás datasets publicados de la conexión que no tienen ninguna política
 * (ADR 0273). La primera viene en la ficha del acceso; `after` es el `next` de la anterior.
 */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { after } = readQuery(request, query);
    return respond(openDatasetsDto, await openDatasetsPage({ db: getDb() }, ctx, datasetId, after));
  });
}
