import { z } from "zod";
import { connectionChoiceDto } from "@/lib/dataset-api";
import { handleApi, respond } from "@/server/api";
import { connectionChoices, getDatasetDeps } from "@/server/dataset-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** Las conexiones entre las que se puede elegir al crear un dataset: sin su configuración. */
export async function GET(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) =>
    respond(z.array(connectionChoiceDto), await connectionChoices(getDatasetDeps(), ctx)),
  );
}
