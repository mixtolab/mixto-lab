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
 * With `purpose=connect` it is for adding that provider to the account of whoever asks, who has to
 * have identified themselves again recently; with `purpose=invite`, for accepting the invitation of
 * `token`; with `purpose=setup`, for the first account of an installation that has nobody (ADR 0383).
 * `provider` says which of the providers. Without it, that of the server's variables or the first.
 *
 * In the desktop app the person is not sent to the provider from here: the window goes to the screen
 * that opens their browser and waits for them.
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
import { getPresentedSession, getSession } from "@/server/auth";
import { identifiedRecently } from "@/server/auth/account";
import { clientAddress } from "@/server/auth/address";
import { expectReturn } from "@/server/auth/browser-handoff";
import { getSignInProviders, inDesktopApp, usesSecureCookies } from "@/server/auth/instance";
import {
  type FlowPurpose,
  OidcRateLimitedError,
  type ReauthRequest,
  SERVER_PROVIDER,
} from "@/server/auth/oidc";
import {
  loginErrorFor,
  loginPathWithError,
  oidcCookieAttributes,
  oidcCookieNames,
  providerHandoff,
  reauthFailedPath,
} from "@/server/auth/oidc-http";
import {
  ACCOUNT_PATH,
  BROWSER_SIGN_IN_PATH,
  invitePath,
  LOGIN_PATH,
  SETUP_PATH,
  safeReturnPath,
} from "@/server/auth/paths";
import { purposeFailedPath } from "@/server/auth/provider-purposes";
import { requestInfoFrom } from "@/server/auth/security-log";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { NO_STORE } from "@/server/security-headers";
import { hasAnyUser } from "@/server/setup";

export const dynamic = "force-dynamic";

/** The most the form weighs: it brings the route to return to and what for. */
const FORM_MAX_BYTES = 16 * 1024;

/** That of an invitation is much shorter. */
const TOKEN_MAX = 200;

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
  const notFound = () => new NextResponse(null, { status: 404 });
  const providers = await getSignInProviders();
  const form = await formOf(request);
  const asked = form.get("provider");
  const provider =
    providers.find(({ id }) => id === (asked ?? SERVER_PROVIDER)) ??
    (asked === null ? providers[0] : undefined);
  if (!provider) return notFound();
  const { oidc } = provider;
  const config = getConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  let next = safeReturnPath(form.get("next"));
  const goTo = (path: string): Response => {
    const response = NextResponse.redirect(new URL(path, config.APP_URL), 303);
    response.headers.set("cache-control", NO_STORE);
    return response;
  };

  const returnTo = form.has("next") ? next : ACCOUNT_PATH;
  let reauth: ReauthRequest | undefined;
  let purpose: FlowPurpose | undefined;
  if (form.get("purpose") === "connect") {
    const presented = await getPresentedSession();
    if (!presented) return goTo(`${LOGIN_PATH}?next=${encodeURIComponent(returnTo)}`);
    const who = { userId: presented.current.user.id, sessionId: presented.current.session.id };
    // One more way in is for good: a copied cookie is not enough (ADR 0117).
    if (!(await identifiedRecently(getDb(), { ...who, sessionToken: presented.token }))) {
      return goTo(returnTo);
    }
    purpose = { kind: "connect", ...who };
    next = returnTo;
  } else if (form.get("purpose") === "invite") {
    const token = form.get("token");
    if (!token || token.length > TOKEN_MAX) return notFound();
    purpose = { kind: "invite", token };
    next = invitePath(token);
  } else if (form.get("purpose") === "setup") {
    if (await hasAnyUser(getDb())) return notFound();
    purpose = { kind: "setup" };
    next = SETUP_PATH;
  } else if (form.get("purpose") === "reauth") {
    // Identifying again belongs to a session: without it, to sign in, and then to that screen.
    const current = await getSession();
    if (!current) return goTo(`${LOGIN_PATH}?next=${encodeURIComponent(returnTo)}`);
    reauth = { userId: current.user.id, sessionId: current.session.id, returnTo };
  }
  const failed = (reason: "provider_error" | "rate_limited" = "provider_error"): Response =>
    goTo(
      reauth
        ? reauthFailedPath(returnTo)
        : (purposeFailedPath({ reason, next, purpose: purpose?.kind }) ??
            loginPathWithError(loginErrorFor(reason), next)),
    );

  let started: Awaited<ReturnType<typeof oidc.begin>>;
  try {
    started = await oidc.begin(next, {
      ...(reauth ? { reauth } : {}),
      ...(purpose ? { purpose } : {}),
      request: requestInfoFrom(request.headers, (headers) => clientAddress(headers, config)),
    });
  } catch (error) {
    if (error instanceof OidcRateLimitedError) {
      // The security log noted it; the person sees the limit notice.
      return failed("rate_limited");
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
  if (inDesktopApp()) {
    const back = reauth || purpose ? next : LOGIN_PATH;
    const { redirectTo: target } = started;
    expectReturn(started.state, {
      target,
      provider: provider.name ?? "",
      back,
      callback: provider.callbackPath,
    });
    return goTo(BROWSER_SIGN_IN_PATH);
  }
  return new NextResponse(handoff.html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      refresh: handoff.refresh,
      "cache-control": NO_STORE,
    },
  });
}
