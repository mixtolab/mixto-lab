import { AppError, createLogger, toPublicError } from "@mixto/core";
import { type NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "./server/auth/auth";
import { getAuthService } from "./server/auth/instance";
import { isTokenPath, pathForLog } from "./server/auth/paths";
import { createSecurityLog } from "./server/auth/security-log";
import { getConfig } from "./server/config";
import {
  isCrossSiteWrite,
  isPageLoad,
  REQUEST_ID_HEADER,
  REQUEST_PATH_HEADER,
  requestIdFrom,
} from "./server/request-guard";
import {
  contentSecurityPolicy,
  isStaticAsset,
  NONCE_HEADER,
  newNonce,
  type PolicyOptions,
  policyOptionsFor,
  securityHeaders,
} from "./server/security-headers";

/** La política sale de la configuración de la instalación: si va por https o no. */
function policyOptions(): PolicyOptions {
  return policyOptionsFor(getConfig(), process.env.NODE_ENV);
}

function withSecurityHeaders<T extends Response>(
  response: T,
  pathname: string,
  nonce: string | null,
): T {
  const context = { pathname, nonce, tokenPath: isTokenPath(pathname) };
  for (const [name, value] of securityHeaders(context, policyOptions())) {
    response.headers.set(name, value);
  }
  return response;
}

/** One per process: the line cap covers every request, not each one. */
let securityLog: ReturnType<typeof createSecurityLog> | undefined;

function crossSiteLog(logger: ReturnType<typeof createLogger>) {
  securityLog ??= createSecurityLog({ logger });
  return securityLog;
}

/**
 * Corre antes de toda respuesta de la app, también la de un archivo estático (ver
 * `server/request-guard` y `server/security-headers`):
 * - pone las cabeceras de seguridad, con un nonce nuevo para la política de contenido;
 * - pone el identificador y la ruta de la petición;
 * - rechaza lo que cambia algo y viene de otro sitio;
 * - al cargar una página, renueva la sesión si toca. Se hace aquí porque es el único lugar
 *   por donde pasa toda carga de página y donde se puede reescribir la cookie.
 */
export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  // Un archivo de la construcción no lleva nada en línea ni toca la sesión: solo sus cabeceras.
  if (isStaticAsset(pathname)) {
    return withSecurityHeaders(NextResponse.next(), pathname, null);
  }

  const config = getConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  const requestId = requestIdFrom(request.headers);
  const nonce = newNonce();

  if (isCrossSiteWrite(request, new URL(config.APP_URL).origin)) {
    crossSiteLog(logger).crossSiteRejected({
      requestId,
      method: request.method,
      path: pathForLog(pathname),
      origin: request.headers.get("origin"),
    });
    const error = new AppError("forbidden", "Request from another site rejected");
    const rejected = NextResponse.json(
      { error: toPublicError(error) },
      { status: error.status, headers: { [REQUEST_ID_HEADER]: requestId } },
    );
    return withSecurityHeaders(rejected, pathname, nonce);
  }

  // Lo que la app lee de la petición lo pone siempre este paso, pisando lo que traiga: nadie de
  // afuera elige su nonce. El marco saca el nonce de la política que va en la petición y lo
  // pone en sus propios scripts (ADR 0058).
  const headers = new Headers(request.headers);
  headers.set(REQUEST_ID_HEADER, requestId);
  headers.set(REQUEST_PATH_HEADER, pathname);
  headers.set(NONCE_HEADER, nonce);
  headers.set("content-security-policy", contentSecurityPolicy(nonce, policyOptions()));
  const response = withSecurityHeaders(
    NextResponse.next({ request: { headers } }),
    pathname,
    nonce,
  );
  response.headers.set(REQUEST_ID_HEADER, requestId);

  if (isPageLoad(request) && (request.headers.get("cookie") ?? "").includes(SESSION_COOKIE)) {
    try {
      const renewed = await getAuthService().refreshSession(request.headers);
      for (const cookie of renewed.responseHeaders.getSetCookie()) {
        response.headers.append("set-cookie", cookie);
      }
    } catch (error) {
      // Si renovar falla, la página igual decide con lo que lea de la base.
      logger.error("auth.session_renew_failed", { requestId, error });
    }
  }
  return response;
}

export const config = {
  // Toda petición, también los archivos estáticos: todas las respuestas llevan sus cabeceras.
  matcher: "/:path*",
};
