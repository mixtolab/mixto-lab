/**
 * Two cares that run before any route: each request carries an identifier to follow it in the log,
 * and a request that changes something is only accepted if it comes from the app itself. The
 * session travels in a cookie; without this care, another page could ask in the name of whoever
 * visits it.
 */
import { newRequestId } from "@mixto/core";
import { APPLE_ISSUER, callbackPathOf } from "./auth/provider-kinds";

export const REQUEST_ID_HEADER = "x-request-id";
/**
 * Path of the request, for what runs without receiving it (choosing the language). The previous
 * step always sets it, overwriting whatever the request brings: nobody from outside can dictate it.
 */
export const REQUEST_PATH_HEADER = "x-mixto-path";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** Keeps the identifier the request brings if it has a sound shape; if not, it creates one. */
export function requestIdFrom(headers: Headers): string {
  const incoming = headers.get(REQUEST_ID_HEADER);
  return incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : newRequestId();
}

/**
 * Says whether a request that changes something comes from another site. Browsers send `Origin` on
 * those requests; if it is missing, `Sec-Fetch-Site` is looked at. A request with neither of the
 * two was not built by a page in a browser (it is another program) and is not rejected here.
 */
export function isCrossSiteWrite(
  request: { method: string; headers: Headers },
  appOrigin: string,
): boolean {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return false;
  const origin = request.headers.get("origin");
  if (origin !== null) return origin !== appOrigin;
  const site = request.headers.get("sec-fetch-site");
  return site !== null && site !== "same-origin" && site !== "none";
}

/**
 * The only submission from another site that is let in (ADR 0383): Apple brings the person back with a
 * form. It gives nobody anything: the route only turns it into the address of any other return, and
 * the flow cookie, which does not travel with it, is what decides there.
 */
export function isAppleReturn(request: { method: string; headers: Headers }, pathname: string) {
  return (
    request.method.toUpperCase() === "POST" &&
    pathname === callbackPathOf("apple") &&
    request.headers.get("origin") === APPLE_ISSUER
  );
}

/**
 * Says whether the request is the load of a page in the browser (not a piece of data or a file).
 */
export function isPageLoad(request: { method: string; headers: Headers }): boolean {
  if (request.method.toUpperCase() !== "GET") return false;
  const destination = request.headers.get("sec-fetch-dest");
  if (destination !== null) return destination === "document";
  return (
    request.headers.get("rsc") === null &&
    (request.headers.get("accept") ?? "").includes("text/html")
  );
}
