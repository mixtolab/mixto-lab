/**
 * What the server tells the browser on each response (S2, ADR 0058): the content policy, not to
 * guess types, which origin address to send to other sites, to always come back over https and not
 * to keep a copy of what is not a static file.
 *
 * Everything comes from here and is set by `proxy.ts`, in both modes. It does not depend on the web
 * framework so that it can be tested directly.
 */

/** Request header with the nonce, for what the server writes in the page. */
export const NONCE_HEADER = "x-nonce";

/** One year, also for subdomains. Only under https: over http the browser ignores it. */
export const HSTS = "max-age=31536000; includeSubDomains";

/**
 * The full address travels only inside the app. Nothing is sent outside: neither the path (which
 * says which workspace and which dataset is being looked at) nor the origin.
 *
 * It is not `no-referrer` for the whole app: with that policy the browser sends `Origin: null` on
 * submitting a form without JavaScript, and both the guard of `proxy.ts` and that of the web
 * framework reject it as if it came from another site.
 */
export const REFERRER_POLICY = "same-origin";

/**
 * On routes with a single-use token the address is not sent to anyone, not even to the app itself:
 * only which site it is. It was `no-referrer`, and the forms of those pages went out with
 * `Origin: null`: accepting an invitation with Google was rejected as if it came from another site
 * (ADR 0383).
 */
export const TOKEN_REFERRER_POLICY = "strict-origin";
export const TOKEN_ROBOTS = "noindex, nofollow";

export const NO_STORE = "no-store";

/**
 * What signing out asks: that the browser delete the cache and what the app saved (see ADR 0058).
 */
export const CLEAR_SITE_DATA = '"cache", "storage"';

/** That the report of a violation bring the first characters of what was blocked. */
const REPORT_SAMPLE = "'report-sample'";

export interface PolicyOptions {
  /** The app is served over https (`APP_URL`). */
  https: boolean;
  /** `next dev`: the framework needs `eval` and inline styles to show its errors. */
  development: boolean;
}

/** A new nonce: 16 random bytes in base64. One per request. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/**
 * The content policy. With a nonce, only the inline scripts and styles that carry it run, and what
 * those scripts load (`'strict-dynamic'`). Without a nonce (static files), nothing inline runs.
 */
export function contentSecurityPolicy(nonce: string | null, options: PolicyOptions): string {
  const scripts = nonce ? ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"] : ["'self'"];
  const styles = nonce ? ["'self'", `'nonce-${nonce}'`] : ["'self'"];
  if (options.development) {
    scripts.push("'unsafe-eval'");
    // With a nonce in the list, the browser ignores 'unsafe-inline': in development it goes alone.
    styles.splice(0, styles.length, "'self'", "'unsafe-inline'");
  }
  const directives: Array<[string, ...string[]]> = [
    ["default-src", "'self'"],
    // 'report-sample' lets nothing through: it asks that the report of what was blocked bring its
    // beginning, to know what it was. The walkthroughs use it to recognize what they inject on
    // purpose.
    ["script-src", ...scripts, REPORT_SAMPLE],
    ["style-src", ...styles, REPORT_SAMPLE],
    // The drawings of the connectors go as a `data:` image (`ConnectorIcon`): as an image, an SVG
    // runs nothing and asks nothing of the network. Only images open `data:`.
    ["img-src", "'self'", "data:"],
    ["font-src", "'self'"],
    ["connect-src", "'self'"],
    ["object-src", "'none'"],
    ["base-uri", "'none'"],
    // Forms only go to the app. Signing in with the identity provider also starts on a route of the
    // app, which answers a page and not a redirect (`providerHandoff`).
    ["form-action", "'self'"],
    ["frame-ancestors", "'none'"],
  ];
  if (options.https) directives.push(["upgrade-insecure-requests"]);
  return directives.map((parts) => parts.join(" ")).join("; ");
}

/** Files the framework serves as is from the build: they carry their own cache, forever. */
export function isStaticAsset(pathname: string): boolean {
  return pathname.startsWith("/_next/static/");
}

export interface ResponseContext {
  pathname: string;
  /** The nonce of this request; null on a static file. */
  nonce: string | null;
  /** The route carries a single-use token (`/invite/…`, `/reset-password/…`). */
  tokenPath: boolean;
}

/** The security headers of a response, in lowercase. */
export function securityHeaders(
  response: ResponseContext,
  options: PolicyOptions,
): Array<[string, string]> {
  const headers: Array<[string, string]> = [
    ["content-security-policy", contentSecurityPolicy(response.nonce, options)],
    ["x-content-type-options", "nosniff"],
    ["referrer-policy", response.tokenPath ? TOKEN_REFERRER_POLICY : REFERRER_POLICY],
  ];
  if (response.tokenPath) headers.push(["x-robots-tag", TOKEN_ROBOTS]);
  if (options.https) headers.push(["strict-transport-security", HSTS]);
  // Everything that is not a build file comes from the database or depends on who asks.
  if (!isStaticAsset(response.pathname)) headers.push(["cache-control", NO_STORE]);
  return headers;
}

export function policyOptionsFor(
  config: { APP_URL: string },
  nodeEnv: string | undefined,
): PolicyOptions {
  return {
    https: /^https:/i.test(config.APP_URL),
    development: nodeEnv === "development",
  };
}
