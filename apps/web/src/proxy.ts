import { AppError, createLogger, toPublicError } from "@mixto/core";
import { type NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "./server/auth/auth";
import { getAuthService } from "./server/auth/instance";
import { isTokenPath, pathForLog } from "./server/auth/paths";
import { createSecurityLog } from "./server/auth/security-log";
import { getConfig } from "./server/config";
import {
  isAppleReturn,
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

/** The policy comes from the installation configuration: whether it goes over https or not. */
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
 * It runs before every response of the app, also that of a static file (see `server/request-guard`
 * and `server/security-headers`):
 * - sets the security headers, with a new nonce for the content policy;
 * - sets the request identifier and path;
 * - rejects what changes something and comes from another site;
 * - on loading a page, renews the session if due. It is done here because it is the only place
 *   every page load goes through and where the cookie can be rewritten.
 */
export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  // A build file carries nothing inline and does not touch the session: only its headers.
  if (isStaticAsset(pathname)) {
    return withSecurityHeaders(NextResponse.next(), pathname, null);
  }

  const config = getConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  const requestId = requestIdFrom(request.headers);
  const nonce = newNonce();

  if (
    isCrossSiteWrite(request, new URL(config.APP_URL).origin) &&
    !isAppleReturn(request, pathname)
  ) {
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

  // What the app reads from the request is always set by this step, overriding what it brings:
  // nobody outside chooses its nonce. The framework takes the nonce from the policy that goes in
  // the request and puts it on its own scripts (ADR 0058).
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
      // If renewing fails, the page still decides with what it reads from the database.
      logger.error("auth.session_renew_failed", { requestId, error });
    }
  }
  return response;
}

export const config = {
  // Every request, also static files: all responses carry their headers.
  matcher: "/:path*",
};
