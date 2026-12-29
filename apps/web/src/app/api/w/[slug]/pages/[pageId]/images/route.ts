import { AppError } from "@mixto/core";
import { z } from "zod";
import { handleApi } from "@/server/api";
import { addressOfRequest, getSecurityLog } from "@/server/auth/instance";
import { requestInfoFrom } from "@/server/auth/security-log";
import { getConfig } from "@/server/config";
import { getImageNetwork } from "@/server/image-fetch";
import { getImageFetches } from "@/server/image-fetch-slots";
import { getPageDeps } from "@/server/page-api";
import { pageDataRequestSchema } from "@/server/page-data";
import { imageCopy, imageUrlFor } from "@/server/page-images";
import { getCache, getFileStore } from "@/server/platform";
import { getQueryRunDeps } from "@/server/query-run-deps";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string; pageId: string }> };

/** The longest the JSON of the variables in the address can be. */
const VARIABLES_MAX_CHARS = 8192;

const askSchema = z.strictObject({
  version: z.uuid(),
  widget: z.string().min(1).max(200),
  image: z.string().regex(/^[a-zA-Z0-9_]{1,64}(\.[a-zA-Z0-9_]{1,64}){0,7}$/),
  row: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,5})$/)
    .transform(Number)
    .optional(),
  variables: z.string().max(VARIABLES_MAX_CHARS).optional(),
});

function readAsk(url: URL) {
  const raw: Record<string, string> = {};
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(raw, key)) throw new AppError("validation_failed", "Repeated parameter");
    raw[key] = value;
  }
  const parsed = askSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError("validation_failed", "The image request is not valid", {
      details: { reason: "invalid_image_request" },
    });
  }
  let variables: unknown;
  if (parsed.data.variables !== undefined) {
    try {
      variables = JSON.parse(parsed.data.variables);
    } catch {
      variables = null;
    }
  }
  // The variables go through the same shape checks as in the data route (ADR 0185).
  const checked = pageDataRequestSchema.shape.variables.optional().safeParse(variables);
  if (!checked.success) {
    throw new AppError("validation_failed", "The variables are not valid", {
      details: { reason: "invalid_variables" },
    });
  }
  return { ...parsed.data, variables: checked.data };
}

/**
 * An image of another origin of a published page, served from the own origin (ADR 0212). The
 * address does not arrive from the browser: it comes from the published document or from the data
 * row, with the permissions of whoever looks.
 */
export async function GET(request: Request, { params }: Params) {
  const { slug, pageId } = await params;
  return handleApi(request, slug, async (ctx) => {
    const ask = readAsk(new URL(request.url));
    const info = requestInfoFrom(request, addressOfRequest);
    const config = getConfig();
    const queryDeps = getQueryRunDeps();
    const url = await imageUrlFor(
      getPageDeps(),
      queryDeps,
      ctx.actor,
      { workspaceId: ctx.workspaceId, pageId },
      {
        versionId: ask.version,
        widget: ask.widget,
        image: ask.image,
        row: ask.row,
        variables: ask.variables,
      },
      {
        parallel: config.QUERY_MAX_PER_PERSON,
        signal: request.signal,
        registerDenied: (error) =>
          getSecurityLog().registerDenied(error, {
            ...info,
            via: "api",
            userId: ctx.actor.userId,
            workspaceId: ctx.workspaceId,
          }),
      },
    );
    const image = await imageCopy(
      {
        cache: getCache(),
        files: getFileStore(),
        network: getImageNetwork(config, queryDeps.logger),
        fetches: getImageFetches(),
      },
      ctx.workspaceId,
      url,
      { person: ctx.actor.userId, signal: request.signal },
    );
    // Without `cache-control`: `proxy.ts` sets `no-store` on each response and Next does not let the
    // route change it (ADR 0212). It is what this route needs: the address names the row by its
    // number.
    return new Response(new Blob([image.body.slice().buffer], { type: image.type }), {
      status: 200,
      headers: {
        "content-type": image.type,
        "content-length": String(image.body.byteLength),
        "x-content-type-options": "nosniff",
        "content-disposition": "inline",
        "cross-origin-resource-policy": "same-origin",
      },
    });
  });
}
