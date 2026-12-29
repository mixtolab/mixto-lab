/**
 * Names and attributes of the app cookies. They serve the server and the browser.
 *
 * Over https each cookie carries the `__Host-` prefix: the browser only saves it if it goes with
 * `Secure`, on the root path and without a domain. That way nobody from an unencrypted connection
 * or from another subdomain can write it in place of the app (ADR 0058). Over http (a test
 * installation on one's own machine) there is no prefix, because the browser would not accept the
 * cookie.
 */
import { SIDEBAR_COOKIE_NAME } from "../components/shell/constants";

export const HOST_PREFIX = "__Host-";

export function cookieName(base: string, secure: boolean): string {
  return secure ? `${HOST_PREFIX}${base}` : base;
}

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Attributes of a preference cookie the server writes (color mode, language). */
export function preferenceCookieOptions(secure: boolean) {
  return {
    path: "/",
    maxAge: ONE_YEAR_SECONDS,
    sameSite: "lax" as const,
    httpOnly: true,
    secure,
  };
}

export type SidebarState = "collapsed" | "expanded";

/**
 * The sidebar cookie as the browser writes it. The server tells it whether the app goes over https:
 * it knows by its address (`APP_URL`), the same as for the other cookies.
 */
export function sidebarCookie(state: SidebarState, secure: boolean): string {
  const parts = [
    `${cookieName(SIDEBAR_COOKIE_NAME, secure)}=${state}`,
    "path=/",
    `max-age=${ONE_YEAR_SECONDS}`,
    "samesite=lax",
  ];
  if (secure) parts.push("secure");
  return parts.join("; ");
}
