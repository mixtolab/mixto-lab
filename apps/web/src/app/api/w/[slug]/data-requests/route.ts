import { z } from "zod";
import { dataRequestDto, newDataRequestInput } from "@/lib/data-requests/api";
import { handleApi, readBody, respond } from "@/server/api";
import { dataRequestDtoOf, getDataRequestDeps } from "@/server/data-request-api";
import { createDataRequest, listDataRequests } from "@/server/data-requests";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/** The requests of whoever asks or, if they decide, those of everybody. */
export async function GET(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const found = await listDataRequests(getDataRequestDeps(), ctx.actor, ctx.workspaceId);
    return respond(z.array(dataRequestDto), found.map(dataRequestDtoOf));
  });
}

export async function POST(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    const input = await readBody(request, newDataRequestInput);
    const made = await createDataRequest(getDataRequestDeps(), ctx.actor, ctx.workspaceId, input);
    return respond(dataRequestDto, dataRequestDtoOf(made), 201);
  });
}
