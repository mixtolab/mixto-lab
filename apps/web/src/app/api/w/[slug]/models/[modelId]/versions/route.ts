import { z } from "zod";
import {
  dataModelVersionDto,
  dataModelVersionInput,
  dataModelVersionResultDto,
} from "@/lib/data-model-api";
import { handleApi, readOptionalBody, respond } from "@/server/api";
import { dataModelVersionDtoOf, getDataModelDeps } from "@/server/data-model-api";
import { listDataModelVersions, saveDataModelVersion } from "@/server/data-models";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; modelId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const target = { workspaceId: ctx.workspaceId, modelId };
    const versions = await listDataModelVersions(getDataModelDeps(), ctx.actor, target);
    return respond(z.array(dataModelVersionDto), versions.map(dataModelVersionDtoOf));
  });
}

/** Saves the draft as a new version, and with `publish` publishes it. */
export async function POST(request: Request, { params }: Params) {
  const { slug, modelId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readOptionalBody(request, dataModelVersionInput, {});
    const result = await saveDataModelVersion(getDataModelDeps(), ctx.actor, {
      ...input,
      workspaceId: ctx.workspaceId,
      modelId,
    });
    return respond(
      dataModelVersionResultDto,
      { ...result, version: dataModelVersionDtoOf(result.version) },
      result.created ? 201 : 200,
    );
  });
}
