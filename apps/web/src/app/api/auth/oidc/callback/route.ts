/**
 * Return from the identity provider. It is the only route of the provider sign-in that is called
 * from outside, and it has to be registered in the provider: APP_URL + /api/auth/oidc/callback.
 * Without a configured provider it answers 404, like any route that does not exist.
 */
import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import {
  addressOfRequest,
  getAuthService,
  getOidc,
  usesSecureCookies,
} from "@/server/auth/instance";
import { finishOidcCallback, oidcCookieNames } from "@/server/auth/oidc-http";
import { getConfig } from "@/server/config";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  const oidc = getOidc();
  if (!oidc) return new NextResponse(null, { status: 404 });
  const secure = usesSecureCookies();
  const jar = await cookies();
  const result = await finishOidcCallback(
    { oidc, service: getAuthService(), secure },
    {
      params: request.nextUrl.searchParams,
      flowCookie: jar.get(oidcCookieNames(secure).flow)?.value,
      headers: request.headers,
      // Only if the installation said which header it comes from (CLIENT_IP_HEADER): if not, the
      // per-address limit does not run and those of the flow and of everyone remain (ADR 0125).
      address: addressOfRequest(request.headers),
    },
  );
  // Cookies are left through the web framework, the same as the library does with the session one:
  // it gathers them in the response. On gathering them it discards zero life, so those being
  // deleted also carry an already past date.
  for (const { name, value, attributes } of result.cookies) jar.set(name, value, attributes);
  // The destination address is built with that of the app, not with whatever the request brings.
  const response = NextResponse.redirect(new URL(result.location, getConfig().APP_URL), 303);
  response.headers.set("cache-control", "no-store");
  return response;
}
