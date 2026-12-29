/**
 * Sign out. It is a route and not a server action because its response carries `Clear-Site-Data`,
 * and an action cannot set headers on its own (ADR 0058). One arrives with a normal form: the
 * person ends up on a full load of the sign-in screen, with nothing of the session in the page
 * memory.
 *
 * `proxy.ts` rejects the submission if it comes from another site, like any other that changes
 * something.
 *
 * If the session could not be deleted, the person did not sign out (ADR 0245): they keep their
 * cookie, their browser is not cleaned and they go to a screen that tells them so and lets them try
 * again.
 */
import { createLogger } from "@mixto/core";
import { type NextRequest, NextResponse } from "next/server";
import { getAuthService } from "@/server/auth/instance";
import { LOGIN_PATH, SIGN_OUT_FAILED_PATH } from "@/server/auth/paths";
import { getConfig } from "@/server/config";
import { REQUEST_ID_HEADER } from "@/server/request-guard";
import { CLEAR_SITE_DATA, NO_STORE } from "@/server/security-headers";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  // The library deletes the session in the database and leaves the expired cookie in the response:
  // the web framework joins it with this response, the same as in the return from the identity
  // provider.
  const config = getConfig();
  try {
    await getAuthService().signOut(request.headers);
  } catch (error) {
    createLogger({ level: config.LOG_LEVEL }).error("auth.sign_out_failed", {
      requestId: request.headers.get(REQUEST_ID_HEADER),
      error,
    });
    const failed = NextResponse.redirect(new URL(SIGN_OUT_FAILED_PATH, config.APP_URL), 303);
    failed.headers.set("cache-control", NO_STORE);
    return failed;
  }
  const response = NextResponse.redirect(new URL(LOGIN_PATH, config.APP_URL), 303);
  response.headers.set("clear-site-data", CLEAR_SITE_DATA);
  response.headers.set("cache-control", NO_STORE);
  return response;
}
