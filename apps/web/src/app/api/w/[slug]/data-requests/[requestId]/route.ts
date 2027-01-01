import { NextResponse } from "next/server";
import { dataRequestDecisionInput, dataRequestDto } from "@/lib/data-requests/api";
import { handleApi, NO_STORE, readBody, respond } from "@/server/api";
import { dataRequestDtoOf, getDataRequestDeps } from "@/server/data-request-api";
import { decideDataRequest, withdrawDataRequest } from "@/server/data-requests";

// Each request reads the database and the session: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; requestId: string }> };

/** Answers a request: it is done or it is not going to be. */
export async function PATCH(request: Request, { params }: Params) {
  const { slug, requestId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const decision = await readBody(request, dataRequestDecisionInput);
    const target = { workspaceId: ctx.workspaceId, requestId };
    const done = await decideDataRequest(getDataRequestDeps(), ctx.actor, target, decision);
    return respond(dataRequestDto, dataRequestDtoOf(done));
  });
}

/** Takes back a request of one's own that nobody answered yet. */
export async function DELETE(request: Request, { params }: Params) {
  const { slug, requestId } = await params;
  return handleApi(request, slug, async (ctx) => {
    await withdrawDataRequest(getDataRequestDeps(), ctx.actor, {
      workspaceId: ctx.workspaceId,
      requestId,
    });
    return new NextResponse(null, { status: 204, headers: NO_STORE });
  });
}
