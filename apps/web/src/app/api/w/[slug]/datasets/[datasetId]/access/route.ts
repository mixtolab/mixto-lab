import { columnClassesInput, datasetAccessDto } from "@/lib/data-access-api";
import { handleApi, readBody, respond } from "@/server/api";
import { changeDatasetColumnClasses, datasetAccessSheet } from "@/server/data-access-api";
import { getDb } from "@/server/db";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; datasetId: string }> };

/**
 * Access to the data of a dataset, for whoever administers it (`data_access.manage`): the class of
 * each column and what has to be known before changing it (ADR 0273). It brings no value.
 */
export async function GET(request: Request, { params }: Params) {
  const { slug, datasetId } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(datasetAccessDto, await datasetAccessSheet({ db: getDb() }, ctx, datasetId)),
  );
}

/**
 * Changes the class of the columns. The body brings all columns with a class and the fingerprint of
 * the policy that was seen (`expectedRevision`): if another person changed it in between, it
 * answers 409 (reason `stale_access`) and saves nothing. Row policies are not touched.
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
