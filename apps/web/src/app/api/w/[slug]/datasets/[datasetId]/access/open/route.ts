import { z } from "zod";
import { openDatasetsCursor, openDatasetsDto } from "@/lib/data-access-api";
import { handleApi, readQuery, respond } from "@/server/api";
import { openDatasetsPage } from "@/server/data-access-api";
import { getDb } from "@/server/db";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

const query = z.strictObject({ after: openDatasetsCursor });

/**
 * One more page of the other published datasets of the connection that have no policy (ADR 0273).
 * The first one comes in the access sheet; `after` is the `next` of the previous one.
 */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const { after } = readQuery(request, query);
    return respond(openDatasetsDto, await openDatasetsPage({ db: getDb() }, ctx, datasetId, after));
  });
}
