/**
 * La respuesta por partes de los datos de una página (ADR 0183): la usan la ruta de la página
 * publicada y la de la vista previa del editor (ADR 0236). Solo cambia qué puerta abre los datos.
 */
import { DATA_CONTENT_TYPE, encodePart, type WidgetDataPart } from "@/lib/viewer/protocol";
import { type ApiContext, NO_STORE, readBody } from "./api";
import { addressOfRequest, getSecurityLog } from "./auth/instance";
import { requestInfoFrom } from "./auth/security-log";
import { getConfig } from "./config";
import { pageDataProvider, pageDataRequestSchema } from "./page-data";
import type { DataAsk, PageDataProvider } from "./page-viewer";
import { getQueryRunDeps } from "./query-run-deps";

/**
 * Cada cuánto sale una línea vacía mientras no hay partes: el visor corta a los 120 s sin ningún
 * byte (`DATA_IDLE_MS`, ADR 0166), y una consulta puede esperar su turno más que eso.
 */
const KEEP_ALIVE_MS = 15_000;

/** Lee el pedido, abre los datos con `open` y responde las partes apenas salen. */
export async function pageDataResponse(
  request: Request,
  ctx: ApiContext,
  pageId: string,
  open: (ask: DataAsk, provide: PageDataProvider) => Promise<AsyncIterable<WidgetDataPart>>,
): Promise<Response> {
  const body = await readBody(request, pageDataRequestSchema);
  // La señal corta las consultas y los hilos de esta petición: la cierra quien pide (se va de la
  // página) o el cuerpo que se deja de leer.
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  request.signal.addEventListener("abort", onAbort, { once: true });
  const info = requestInfoFrom(request, addressOfRequest);
  const deps = getQueryRunDeps();
  const provide = pageDataProvider(deps, ctx.actor, ctx.workspaceId, {
    parallel: getConfig().QUERY_MAX_PER_PERSON,
    signal: stop.signal,
    registerDenied: (error) =>
      getSecurityLog().registerDenied(error, {
        ...info,
        via: "api",
        userId: ctx.actor.userId,
        workspaceId: ctx.workspaceId,
      }),
  });
  // Lo que la puerta rechaza (página, versión, widgets) sale como error antes de empezar.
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
          // Quien pidió se fue: no hay a quién responder. Lo demás corta la respuesta, y los
          // widgets sin parte quedan en error con «Intentar de nuevo» (ADR 0166).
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
