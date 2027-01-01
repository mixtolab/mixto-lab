/** Where whoever signs in goes and where the sign-in screen is. */
export const LOGIN_PATH = "/login";
export const HOME_PATH = "/";
/**
 * The account of whoever has a session: their password, their open sessions and their language (ADR
 * 0060).
 */
export const ACCOUNT_PATH = "/account";
/** Asking for the link to choose another password, and the screen that link opens. */
export const FORGOT_PASSWORD_PATH = "/forgot-password";
export const RESET_PASSWORD_PATH = "/reset-password";
/**
 * Signing out: a route that receives a normal form, not a server action, because its response
 * carries `Clear-Site-Data` (ADR 0058).
 */
export const SIGN_OUT_PATH = "/api/auth/sign-out";
/**
 * Where a sign-out that could not delete the session leads (ADR 0245). It is built without reading
 * the database: that is what may be down.
 */
export const SIGN_OUT_FAILED_PATH = "/sign-out-failed";
/**
 * Starting the sign-in with the identity provider: a route that receives a normal form and answers
 * a page of the app that sends the person to the provider (ADR 0058, review changes).
 */
export const OIDC_START_PATH = "/api/auth/oidc/start";
/**
 * In the desktop app, the screen that waits for the person to sign in with the provider in their
 * browser, what it asks meanwhile, and the one the browser ends on (ADR 0383).
 */
export const BROWSER_SIGN_IN_PATH = "/login/browser";
export const BROWSER_WAIT_PATH = "/api/auth/oidc/wait";
export const BROWSER_DONE_PATH = "/login/browser/done";
/** Setting up the installation. It exists while it has nobody. */
export const SETUP_PATH = "/setup";
export const invitePath = (token: string): string => `/invite/${encodeURIComponent(token)}`;

/** Routes whose last segment is a single-use token: whoever has it gets in. */
const TOKEN_PATHS = [RESET_PASSWORD_PATH, "/invite"];

function tokenPrefixOf(pathname: string): string | null {
  for (const prefix of TOKEN_PATHS) {
    if (pathname.startsWith(`${prefix}/`) && pathname.length > prefix.length + 1) return prefix;
  }
  return null;
}

/**
 * Says whether the route carries a single-use token. Those pages do not send their address to
 * anyone and are not indexed (ADR 0058).
 */
export function isTokenPath(pathname: string): boolean {
  return tokenPrefixOf(pathname) !== null;
}

/**
 * The route as it may go to the log. In single-use link routes, the token is changed for a
 * placeholder: whoever reads the log has no reason to be able to use the link.
 */
export function pathForLog(pathname: string): string {
  const prefix = tokenPrefixOf(pathname);
  return prefix ? `${prefix}/[token]` : pathname;
}

/** Line breaks, tabs and the like: browsers remove them on reading an address. */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Returns the route to go back to after signing in, only if it is a route of this same app.
 * Anything else (another site, `//otro.sitio`, backslashes) is changed for the home, so that a link
 * to the sign-in screen does not serve to send people elsewhere.
 */
export function safeReturnPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 2000) return HOME_PATH;
  if (!value.startsWith("/") || value.startsWith("//")) return HOME_PATH;
  if (value.includes("\\") || hasControlCharacter(value)) return HOME_PATH;
  try {
    const base = "http://app.invalid";
    const url = new URL(value, base);
    if (url.origin !== base) return HOME_PATH;
    // Reading it simplifies it (`/.//other.site` ends up as `//other.site`): what is returned is what
    // the browser follows, so that is what has to be a route of this app.
    if (url.pathname.startsWith("//")) return HOME_PATH;
    if (url.pathname === LOGIN_PATH) return HOME_PATH;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return HOME_PATH;
  }
}
