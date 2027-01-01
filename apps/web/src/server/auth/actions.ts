"use server";

/**
 * Actions of the sign-in screens. Two things are not here, because their response carries headers
 * an action cannot set (ADR 0058): signing out, which is the route `SIGN_OUT_PATH`
 * (`Clear-Site-Data`), and starting the sign-in with the provider, which is `OIDC_START_PATH`
 * (`Refresh`).
 */
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAuthService, getSignInProviders, usesSecureCookies } from "./instance";
import { erasedCookieAttributes, loginPathWithError, oidcCookieNames } from "./oidc-http";
import { LAST_WAY_ATTRIBUTES, LAST_WAY_COOKIE, LAST_WAY_PASSWORD } from "./pass-cookies";
import { LOGIN_PATH, safeReturnPath } from "./paths";

export type SignInFormState =
  | { status: "idle" }
  | { status: "invalid"; email: string }
  | { status: "blocked"; email: string; minutes: number }
  /** Many sign-ins at once at this moment: it can be tried again right away (ADR 0133). */
  | { status: "busy"; email: string };

const text = (value: FormDataEntryValue | null): string => (typeof value === "string" ? value : "");

export async function signInAction(
  _previous: SignInFormState,
  form: FormData,
): Promise<SignInFormState> {
  const email = text(form.get("email")).trim();
  const requestHeaders = await headers();
  const { result } = await getAuthService().signIn(
    { email, password: text(form.get("password")) },
    requestHeaders,
  );
  if (result.ok) {
    (await cookies()).set(LAST_WAY_COOKIE, LAST_WAY_PASSWORD, {
      ...LAST_WAY_ATTRIBUTES,
      secure: usesSecureCookies(),
    });
    redirect(safeReturnPath(form.get("next")));
  }
  if (result.reason === "too_many_attempts") {
    return { status: "blocked", email, minutes: Math.ceil(result.retryAfterSeconds / 60) };
  }
  if (result.reason === "rate_limited") return { status: "busy", email };
  return { status: "invalid", email };
}

export type ConfirmLinkFormState =
  | { status: "idle" }
  | { status: "invalid" }
  | { status: "blocked"; minutes: number }
  | { status: "busy" };

/**
 * Links the account with the provider identity that was left pending, if the password is the
 * account's. It goes through the same sign-in and the same attempt limit as the password.
 */
export async function confirmOidcLinkAction(
  _previous: ConfirmLinkFormState,
  form: FormData,
): Promise<ConfirmLinkFormState> {
  // What is pending says whose it is: any of them opens it.
  const [provider] = await getSignInProviders();
  if (!provider) notFound();
  const secure = usesSecureCookies();
  const name = oidcCookieNames(secure).link;
  const jar = await cookies();
  const requestHeaders = await headers();
  const { result } = await provider.oidc.confirmLink(
    { linkCookie: jar.get(name)?.value, password: text(form.get("password")) },
    getAuthService(),
    requestHeaders,
  );
  if (result.ok) {
    jar.set(name, "", erasedCookieAttributes(secure));
    redirect(result.next);
  }
  if (result.reason === "expired") {
    jar.set(name, "", erasedCookieAttributes(secure));
    redirect(loginPathWithError("oidc_failed"));
  }
  if (result.reason === "too_many_attempts") {
    return { status: "blocked", minutes: Math.ceil(result.retryAfterSeconds / 60) };
  }
  if (result.reason === "rate_limited") return { status: "busy" };
  return { status: "invalid" };
}

/** Sets aside the pending link and returns to the sign-in screen. */
export async function cancelOidcLinkAction(): Promise<void> {
  const secure = usesSecureCookies();
  const jar = await cookies();
  jar.set(oidcCookieNames(secure).link, "", erasedCookieAttributes(secure));
  redirect(LOGIN_PATH);
}
