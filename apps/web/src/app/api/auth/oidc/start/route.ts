/**
 * Starts the sign-in with the identity provider: leaves the flow cookie and sends the person to the
 * provider. Without a configured provider it answers 404, like any route that does not exist.
 *
 * It is a route and not a server action, and answers a page and not a redirect (ADR 0058, review
 * changes). One arrives with a normal form, the same with the page ready, before its scripts load
 * or without JavaScript. The content policy (`form-action`) also rules the redirects that follow a
 * submission, so a redirect to the provider would only get through if the policy named each origin
 * the provider passes through. The response is a page of the app with the `Refresh` header: from
 * there on it is a new navigation.
 *
 * `proxy.ts` rejects the submission if it comes from another site, like any other that changes
 * something.
 *
 * With `purpose=reauth` the flow is for identifying again from the account (ADR 0117): a session is
 * needed, and the person and that session go sealed in the flow cookie. The return marks that same
 * session; it does not open another. It goes back to the screen that asked for it (`next`), or to the
 * account if the form does not say (ADR 0317).
 *
 * Each start is counted by the address of whoever asks (ADR 0133): past the cap of starts that did
 * not end in a sign-in, the person goes back to the sign-in screen with the usual notice and
 * nothing is asked of the provider.
 */
import { createLogger } from "@mixto/core";
import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { getLocale, getTranslations } from "next-intl/server";
import { readBytes } from "@/server/api";
import { getSession } from "@/server/auth";
import { clientAddress } from "@/server/auth/address";
import { getOidc, usesSecureCookies } from "@/server/auth/instance";
import { OidcRateLimitedError, type ReauthRequest } from "@/server/auth/oidc";
import {
  loginPathWithError,
  oidcCookieAttributes,
  oidcCookieNames,
  providerHandoff,
  reauthFailedPath,
} from "@/server/auth/oidc-http";
import { ACCOUNT_PATH, LOGIN_PATH, safeReturnPath } from "@/server/auth/paths";
import { requestInfoFrom } from "@/server/auth/security-log";
import { getConfig } from "@/server/config";
import { NO_STORE } from "@/server/security-headers";

export const dynamic = "force-dynamic";

/** The most the form weighs: it brings the route to return to and what for. */
const FORM_MAX_BYTES = 16 * 1024;

/** How the screens submit the form: without `enctype`, it is this one. */
const FORM_TYPE = "application/x-www-form-urlencoded";

/**
 * The form fields. It is read with its cap and without `request.formData()`: it arrives without a
 * session, and with many fields that read grows with the square and leaves the process without
 * serving anyone (2 MiB of `a&a&…` were 11 seconds, ADR 0231). A body that is not a form, or does
 * not fit, is treated as an empty one.
 */
async function formOf(request: Request): Promise<URLSearchParams> {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== FORM_TYPE) return new URLSearchParams();
  try {
    const bytes = await readBytes(request, FORM_MAX_BYTES);
    return new URLSearchParams(new TextDecoder().decode(bytes));
  } catch {
    return new URLSearchParams();
  }
}

export async function POST(request: NextRequest): Promise<Response> {
  const oidc = getOidc();
  if (!oidc) return new NextResponse(null, { status: 404 });
  const config = getConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  const form = await formOf(request);
  const next = safeReturnPath(form.get("next"));
  const goTo = (path: string): Response => {
    const response = NextResponse.redirect(new URL(path, config.APP_URL), 303);
    response.headers.set("cache-control", NO_STORE);
    return response;
  };

  const returnTo = form.has("next") ? next : ACCOUNT_PATH;
  let reauth: ReauthRequest | undefined;
  if (form.get("purpose") === "reauth") {
    // Identifying again belongs to a session: without it, to sign in, and then to that screen.
    const current = await getSession();
    if (!current) return goTo(`${LOGIN_PATH}?next=${encodeURIComponent(returnTo)}`);
    reauth = { userId: current.user.id, sessionId: current.session.id, returnTo };
  }
  const failed = (): Response =>
    goTo(reauth ? reauthFailedPath(returnTo) : loginPathWithError("oidc_failed", next));

  let started: Awaited<ReturnType<typeof oidc.begin>>;
  try {
    started = await oidc.begin(next, {
      ...(reauth ? { reauth } : {}),
      request: requestInfoFrom(request.headers, (headers) => clientAddress(headers, config)),
    });
  } catch (error) {
    if (error instanceof OidcRateLimitedError) {
      // The security log noted it; the person sees the limit notice.
      return goTo(
        reauth ? reauthFailedPath(returnTo) : loginPathWithError("oidc_rate_limited", next),
      );
    }
    // The provider does not answer or its description does not serve: whoever operates knows it,
    // not the person.
    logger.error("auth.oidc.unavailable", { error });
    return failed();
  }
  const [locale, t] = await Promise.all([getLocale(), getTranslations("auth.signIn.handoff")]);
  const handoff = providerHandoff(started.redirectTo, {
    locale,
    title: t("title"),
    link: t("link"),
  });
  if (!handoff) {
    logger.error("auth.oidc.unavailable", { reason: "authorization_endpoint_not_http" });
    return failed();
  }
  const secure = usesSecureCookies();
  const jar = await cookies();
  jar.set(oidcCookieNames(secure).flow, started.flowCookie, oidcCookieAttributes(secure));
  return new NextResponse(handoff.html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      refresh: handoff.refresh,
      "cache-control": NO_STORE,
    },
  });
}
