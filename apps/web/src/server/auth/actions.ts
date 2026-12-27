"use server";

/**
 * Acciones de las pantallas de entrada. Dos cosas no están aquí, porque su respuesta lleva
 * cabeceras que una acción no puede poner (ADR 0058): salir, que es la ruta `SIGN_OUT_PATH`
 * (`Clear-Site-Data`), y empezar la entrada con el proveedor, que es `OIDC_START_PATH` (`Refresh`).
 */
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAuthService, getOidc, usesSecureCookies } from "./instance";
import { erasedCookieAttributes, loginPathWithError, oidcCookieNames } from "./oidc-http";
import { LOGIN_PATH, safeReturnPath } from "./paths";

export type SignInFormState =
  | { status: "idle" }
  | { status: "invalid"; email: string }
  | { status: "blocked"; email: string; minutes: number }
  /** Muchas entradas a la vez en este momento: se puede volver a intentar enseguida (ADR 0133). */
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
  if (result.ok) redirect(safeReturnPath(form.get("next")));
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
 * Enlaza la cuenta con la identidad del proveedor que quedó pendiente, si la contraseña es la
 * de la cuenta. Pasa por la misma entrada y el mismo límite de intentos que la contraseña.
 */
export async function confirmOidcLinkAction(
  _previous: ConfirmLinkFormState,
  form: FormData,
): Promise<ConfirmLinkFormState> {
  const oidc = getOidc();
  if (!oidc) notFound();
  const secure = usesSecureCookies();
  const name = oidcCookieNames(secure).link;
  const jar = await cookies();
  const requestHeaders = await headers();
  const { result } = await oidc.confirmLink(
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

/** Deja de lado el enlace pendiente y vuelve a la pantalla de entrada. */
export async function cancelOidcLinkAction(): Promise<void> {
  const secure = usesSecureCookies();
  const jar = await cookies();
  jar.set(oidcCookieNames(secure).link, "", erasedCookieAttributes(secure));
  redirect(LOGIN_PATH);
}
