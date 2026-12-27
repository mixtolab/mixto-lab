import { assertCan } from "@mixto/core";
import { z } from "zod";
import { handleApi, respond } from "@/server/api";
import { getConnectorRegistry } from "@/server/connectors";

// Lo que se ve depende de quién pide: nunca se guarda una respuesta.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

/**
 * Los conectores instalados, con su manifiesto: de ahí salen el formulario, qué campo es
 * secreto y qué sabe hacer cada uno. Lo ve quien puede administrar conexiones. El manifiesto es
 * una declaración pública del conector, sin dato alguno de la instalación.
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
