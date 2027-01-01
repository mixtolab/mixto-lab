/**
 * The response in parts of the data of a page (ADR 0183): the route of the published page and that
 * of the editor preview use it (ADR 0236). Only which door opens the data changes.
 */
import type { z } from "zod";
import { DATA_CONTENT_TYPE, encodePart, type WidgetDataPart } from "@/lib/viewer/protocol";
import { type ApiContext, NO_STORE, readBody } from "./api";
import { addressOfRequest, getSecurityLog } from "./auth/instance";
import { requestInfoFrom } from "./auth/security-log";
import { getConfig } from "./config";
import { pageDataProvider, pageDataRequestSchema } from "./page-data";
import type { DataAsk, PageDataProvider } from "./page-viewer";
import { getQueryRunDeps } from "./query-run-deps";

/**
 * How often an empty line comes out while there are no parts: the viewer cuts at 120 s without any
 * byte (`DATA_IDLE_MS`, ADR 0166), and a query may wait for its turn longer than that.
 */
const KEEP_ALIVE_MS = 15_000;

/** The door asks for `page.edit`: a widget that fails also says which field it is missing. */
interface Editing {
  readonly naming: true;
  /** `PageDataOptions.unasked`: what the editor proposes and nobody asked for. */
  readonly unasked?: boolean | undefined;
}

type OpenData = (ask: DataAsk, provide: PageDataProvider) => Promise<AsyncIterable<WidgetDataPart>>;

/**
 * Reads the request, opens the data with `open` and responds the parts as soon as they come out.
 */
export async function pageDataResponse(
  request: Request,
  ctx: ApiContext,
  pageId: string,
  open: OpenData,
  editing?: Editing,
): Promise<Response> {
  const body = await readBody(request, pageDataRequestSchema);
  return pageDataParts(request, ctx, pageId, body, open, editing);
}

/** The response to a request that was already read: that of a draft also carries its document. */
export async function pageDataParts(
  request: Request,
  ctx: ApiContext,
  pageId: string,
  body: Pick<z.output<typeof pageDataRequestSchema>, "versionId" | "widgets" | "variables">,
  open: OpenData,
  editing?: Editing,
): Promise<Response> {
  // The signal cuts the queries and threads of this request: whoever asks closes it (leaves the
  // page) or the body that stops being read does.
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  request.signal.addEventListener("abort", onAbort, { once: true });
  const info = requestInfoFrom(request, addressOfRequest);
  const deps = getQueryRunDeps();
  const provide = pageDataProvider(deps, ctx.actor, ctx.workspaceId, {
    parallel: getConfig().QUERY_MAX_PER_PERSON,
    signal: stop.signal,
    ...editing,
    registerDenied: (error) =>
      getSecurityLog().registerDenied(error, {
        ...info,
        via: "api",
        userId: ctx.actor.userId,
        workspaceId: ctx.workspaceId,
      }),
  });
  // What the door rejects (page, version, widgets) comes out as an error before starting.
  const parts = await open(
    { versionId: body.versionId, widgets: body.widgets, variables: body.variables, strict: true },
    provide,
  );
  const encoder = new TextEncoder();
  let beat: ReturnType<typeof setInterval> | undefined;
  const finish = () => {
    clearInterval(beat);
    request.signal.removeEventListener("abort", onAbort);
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      beat = setInterval(() => controller.enqueue(encoder.encode("\n")), KEEP_ALIVE_MS);
      void (async () => {
        try {
          for await (const part of parts) controller.enqueue(encoder.encode(encodePart(part)));
          finish();
          controller.close();
        } catch (error) {
          finish();
          // Whoever asked left: there is nobody to answer. The rest cuts the response, and the
          // widgets without a part are left in error with «Intentar de nuevo» (ADR 0166).
          if (stop.signal.aborted) return;
          deps.logger.error("page.data.stream_failed", { pageId, error });
          controller.error(error);
        }
      })();
    },
    cancel() {
      finish();
      stop.abort();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { ...NO_STORE, "content-type": DATA_CONTENT_TYPE },
  });
}
