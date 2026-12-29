import { assertCan } from "@mixto/core";
import { z } from "zod";
import { handleApi, respond } from "@/server/api";
import { getConnectorRegistry } from "@/server/connectors";

// What is seen depends on who asks: a response is never saved.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/**
 * The installed connectors, with their manifest: from there come the form, which field is secret
 * and what each one can do. Whoever can administer connections sees it. The manifest is a public
 * declaration of the connector, without any data of the installation.
 */
export async function GET(request: Request, { params }: Params) {
  const { slug } = await params;
  return handleApi(request, slug, async (ctx) => {
    assertCan(ctx.actor, "connection.manage", { type: "connection", workspaceId: ctx.workspaceId });
    return respond(z.object({ connectors: z.array(z.unknown()) }), {
      connectors: [...getConnectorRegistry().list()],
    });
  });
}
