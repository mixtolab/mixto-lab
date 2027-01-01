/**
 * The return from an identity provider, the same for all of them. Each route says whose it is: what
 * one provider started is not finished by another (ADR 0383).
 */
import { createLogger } from "@mixto/core";
import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { leaveReturn, takeReturn } from "@/server/auth/browser-handoff";
import {
  addressOfRequest,
  getAuthService,
  getPasses,
  getSignInProvider,
  inDesktopApp,
  usesSecureCookies,
} from "@/server/auth/instance";
import { finishOidcCallback, oidcCookieNames, withNotice } from "@/server/auth/oidc-http";
import { LAST_WAY_ATTRIBUTES, LAST_WAY_COOKIE, passCookieName } from "@/server/auth/pass-cookies";
import { BROWSER_DONE_PATH } from "@/server/auth/paths";
import { finishPurpose, purposeFailedPath } from "@/server/auth/provider-purposes";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { NO_STORE } from "@/server/security-headers";

/** The destination address is built with that of the app, not with whatever the request brings. */
export function goTo(path: string): Response {
  const response = NextResponse.redirect(new URL(path, getConfig().APP_URL), 303);
  response.headers.set("cache-control", NO_STORE);
  return response;
}

export async function serveReturn(request: NextRequest, id: string): Promise<Response> {
  const provider = await getSignInProvider(id);
  if (!provider) return new NextResponse(null, { status: 404 });
  const secure = usesSecureCookies();
  const jar = await cookies();
  const flowCookie = jar.get(oidcCookieNames(secure).flow)?.value;
  let params = request.nextUrl.searchParams;
  if (inDesktopApp()) {
    const own = await provider.oidc.stateOf(flowCookie);
    const state = params.get("state");
    if (state !== null && state !== own) {
      // It is the browser where the person signed in: whoever waits for them is the window.
      const received = leaveReturn(params);
      return goTo(received ? BROWSER_DONE_PATH : withNotice(BROWSER_DONE_PATH, "late", "1"));
    }
    if (state === null && own !== null) params = takeReturn(own) ?? params;
  }
  const passes = getPasses();
  const named = await passes.read("name", jar.get(passCookieName("name", secure))?.value);
  const service = getAuthService();
  // Only if the installation said which header it comes from (CLIENT_IP_HEADER): if not, the
  // per-address limit does not run and those of the flow and of everyone remain (ADR 0125).
  const address = addressOfRequest(request.headers);
  const from = { headers: request.headers, address };
  const result = await finishOidcCallback(
    {
      oidc: provider.oidc,
      service,
      secure,
      leaveStranger: (email) => passes.leave("stranger", { provider: id, email }),
      purposes: {
        failedPath: purposeFailedPath,
        finish: (outcome) =>
          finishPurpose(
            {
              db: getDb(),
              logger: createLogger({ level: getConfig().LOG_LEVEL }),
              service,
              passes,
              provider: id,
            },
            outcome,
            from,
          ),
      },
    },
    {
      params,
      flowCookie,
      ...from,
      // The name belongs to one flow: that of another is not read.
      name: named !== null && named.state === params.get("state") ? named.name : null,
    },
  );
  // Cookies are left through the web framework, the same as the library does with the session one:
  // it gathers them in the response. On gathering them it discards zero life, so those being
  // deleted also carry an already past date.
  for (const { name, value, attributes } of result.cookies) jar.set(name, value, attributes);
  if (named !== null) {
    const { name, value, attributes } = passes.erase("name");
    jar.set(name, value, attributes);
  }
  if (result.sessionCookies.length > 0) {
    jar.set(LAST_WAY_COOKIE, id, { ...LAST_WAY_ATTRIBUTES, secure });
  }
  return goTo(result.location);
}
