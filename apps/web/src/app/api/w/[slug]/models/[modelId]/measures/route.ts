import {
  dataModelMeasuresDto,
  newDataModelMeasuresDto,
  newDataModelMeasuresInput,
} from "@/lib/data-model-api";
import { handleApi, readBody, respond } from "@/server/api";
import { dataModelVersionDtoOf, getDataModelDeps } from "@/server/data-model-api";
import { addDataModelMeasures, listDataModelMeasures } from "@/server/data-models";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string }> };

/** The measures of what is published, each with its verified mark. */
export async function GET(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const target = { workspaceId: ctx.workspaceId, modelId };
    const found = await listDataModelMeasures(getDataModelDeps(), ctx.actor, target);
    return respond(dataModelMeasuresDto, {
      versionId: found.versionId,
      measures: found.measures.map((one) => ({
        ...one,
        verification: one.verification && {
          ...one.verification,
          verifiedAt: one.verification.verifiedAt.toISOString(),
        },
      })),
    });
  });
}

/** Leaves measures of a page in the model, published: from then on every page can ask for them. */
export async function POST(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, newDataModelMeasuresInput);
    const { version, names } = await addDataModelMeasures(getDataModelDeps(), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
      modelId,
    });
    return respond(
      newDataModelMeasuresDto,
      { version: dataModelVersionDtoOf(version), names },
      201,
    );
  });
}
