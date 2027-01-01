/**
 * What the sign-in with provider does with cookies and addresses, without depending on the web
 * framework: the return route and the actions use it, and tests call it directly.
 */

import { OIDC_FLOW_TTL_MS, type Oidc, type OidcOutcome, type OidcRejection } from "./oidc";
import { ACCOUNT_PATH, LOGIN_PATH, safeReturnPath } from "./paths";
import { requestInfoFrom } from "./security-log";
import type { AuthService } from "./service";

/** Screen that asks for the password to link the account. */
export const LINK_PATH = "/login/link";

/** A path of this app with what it has to tell whoever comes back to it. */
export function withNotice(path: string, name: string, value: string): string {
  // The base is only for reading the path: a path of this app is what goes in and what comes out.
  const url = new URL(safeReturnPath(path), "http://app.invalid");
  url.searchParams.set(name, value);
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Where whoever could not identify again with the provider returns to (ADR 0117): to the screen that
 * asked for it (ADR 0317), with the notice. Their session stays as it was.
 */
export const reauthFailedPath = (returnTo: string): string =>
  withNotice(returnTo, "reauth", "failed");
/** The same, from the account. */
export const REAUTH_FAILED_PATH = reauthFailedPath(ACCOUNT_PATH);

/**
 * Names of the pass cookies. Over https they carry the prefix with which the browser demands that
 * they be secure and of this same site, without subdomains.
 */
export function oidcCookieNames(secure: boolean): { flow: string; link: string } {
  const prefix = secure ? "__Host-" : "";
  return { flow: `${prefix}mixto.oidc_flow`, link: `${prefix}mixto.oidc_link` };
}

export interface CookieAttributes {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
  /** Only on deleting: a date already past. */
  expires?: Date;
}

/**
 * Only for the server and short-lived. `SameSite=Lax` lets the cookie travel when the provider
 * returns the person with a normal navigation, and not in requests from another site.
 */
export function oidcCookieAttributes(secure: boolean, maxAgeSeconds?: number): CookieAttributes {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: maxAgeSeconds ?? Math.floor(OIDC_FLOW_TTL_MS / 1000),
  };
}

/**
 * Attributes to delete a pass cookie: zero lifetime and, besides, a date already past. The web
 * framework discards the zero lifetime when it gathers the cookies of a response; the date it does
 * keep.
 */
export function erasedCookieAttributes(secure: boolean): CookieAttributes {
  return { ...oidcCookieAttributes(secure, 0), expires: new Date(0) };
}

/** A pass cookie to leave in the response. With an empty value and a past date, it is deleted. */
export interface PassCookie {
  name: string;
  value: string;
  attributes: CookieAttributes;
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/** What the app answers to send the person to the provider. */
export interface ProviderHandoff {
  /**
   * Value of the `Refresh` header: the browser goes to the provider as soon as it receives the
   * response.
   */
  refresh: string;
  /**
   * The accompanying page: a link to the same place, in case the browser does not follow the
   * header.
   */
  html: string;
}

/**
 * Builds the response that sends the person to the identity provider: a page of the app, with
 * status 200, and the `Refresh` header (ADR 0058, review changes).
 *
 * It is deliberately not a redirect. The start arrives through a form, and the content policy
 * (`form-action`) also rules the redirects that follow a submission: the browser would block any
 * jump to an origin the policy does not name, and the app cannot know beforehand through which
 * origins the provider goes before showing its screen. A page of the app that then navigates is a
 * new navigation, which `form-action` does not look at.
 *
 * Returns null if the address is neither http nor https: nobody is sent to that one.
 */
export function providerHandoff(
  target: string,
  page: { locale: string; title: string; link: string },
): ProviderHandoff | null {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  // `URL` leaves the address in ASCII, with spaces and line breaks already encoded: it fits in a
  // header as is. It goes without quotes, so the browser takes everything that follows `url=`.
  const href = url.href;
  const html =
    `<!doctype html><html lang="${escapeHtml(page.locale)}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex, nofollow">` +
    `<title>${escapeHtml(page.title)}</title></head>` +
    `<body><p><a href="${escapeHtml(href)}">${escapeHtml(page.link)}</a></p></body></html>`;
  return { refresh: `0;url=${href}`, html };
}

/** What the person is told when they do not get in. Each has its text in the languages. */
export const LOGIN_ERRORS = [
  "oidc_failed",
  "oidc_email",
  "oidc_no_account",
  "oidc_conflict",
  "oidc_rate_limited",
  // That account of the provider already signs in as another person here.
  "oidc_taken",
] as const;
export type LoginError = (typeof LOGIN_ERRORS)[number];

export function isLoginError(value: unknown): value is LoginError {
  return typeof value === "string" && (LOGIN_ERRORS as readonly string[]).includes(value);
}

/** The exact reason stays in the log; the person is told what they can do something about. */
export function loginErrorFor(reason: OidcRejection): LoginError {
  switch (reason) {
    case "no_email":
    case "email_ambiguous":
    case "email_unverified":
      return "oidc_email";
    case "no_account":
      return "oidc_no_account";
    case "identity_conflict":
      return "oidc_conflict";
    case "rate_limited":
      return "oidc_rate_limited";
    default:
      return "oidc_failed";
  }
}

/** Address of the sign-in screen with its notice, keeping where the person was going. */
export function loginPathWithError(error: LoginError, next = "/"): string {
  const query = new URLSearchParams({ error });
  if (next !== "/") query.set("next", next);
  return `${LOGIN_PATH}?${query.toString()}`;
}

export interface CallbackResult {
  /** App route the person goes to. */
  location: string;
  /** Pass cookies for the response: that of the flow is always deleted. */
  cookies: PassCookie[];
  /**
   * The session cookie, as the library delivers it. In the app the library itself leaves it in the
   * response; it goes here for whoever does not run inside the web framework, like tests.
   */
  sessionCookies: string[];
}

/**
 * Serves the return from the provider: finishes the flow, opens the session if it applies and says
 * where the person goes.
 *
 * If the flow was to identify again (ADR 0117), it does not open another session: it marks that of
 * this browser, if it is the one that started it and still has the token of its cookie, and sets
 * the cookie with its new token. If it could not, the person returns to their account with the
 * notice and their session stays as it was.
 */
export async function finishOidcCallback(
  deps: {
    oidc: Oidc;
    service: Pick<AuthService, "startSession" | "readSession" | "issueSessionCookie">;
    secure: boolean;
    /**
     * What to do with an identity that was not asked for to sign in (ADR 0383), and where its
     * screen is if the provider did not confirm it.
     */
    purposes?: {
      finish(
        outcome: Extract<OidcOutcome, { kind: "identified" }>,
      ): Promise<{ location: string; sessionCookies: string[]; cookies?: PassCookie[] }>;
      failedPath(outcome: Extract<OidcOutcome, { kind: "rejected" }>): string | null;
    };
    /** Leaves with which email somebody without an account arrived, for the screen that says so. */
    leaveStranger?: (email: string) => Promise<PassCookie>;
  },
  request: {
    params: URLSearchParams;
    flowCookie: string | undefined;
    headers: Headers;
    /**
     * The address of whoever asks, if the installation said from which header it comes (ADR 0125).
     */
    address: string | null;
    /** The name that came apart from the token (Apple). */
    name?: string | null;
  },
): Promise<CallbackResult> {
  const names = oidcCookieNames(deps.secure);
  const erase = (name: string): PassCookie => ({
    name,
    value: "",
    attributes: erasedCookieAttributes(deps.secure),
  });
  const outcome = await deps.oidc.complete({
    params: request.params,
    flowCookie: request.flowCookie,
    request: requestInfoFrom(request.headers, () => request.address),
    ...(request.name ? { name: request.name } : {}),
  });
  // The flow serves once: its cookie is deleted whatever happens.
  if (outcome.kind === "signed_in") {
    const started = await deps.service.startSession(outcome.userId, request.headers);
    return {
      location: outcome.next,
      cookies: [erase(names.flow), erase(names.link)],
      sessionCookies: started.responseHeaders.getSetCookie(),
    };
  }
  if (outcome.kind === "reidentified") {
    const presented = await deps.service.readSession(request.headers);
    let sessionCookies: string[] = [];
    const marked = await deps.oidc.reidentify(outcome, {
      session: presented ? { id: presented.current.session.id, token: presented.token } : null,
      issueCookie: async (token) => {
        const issued = await deps.service.issueSessionCookie(token, request.headers);
        sessionCookies = issued.responseHeaders.getSetCookie();
      },
    });
    return {
      location: marked ? outcome.next : reauthFailedPath(outcome.next),
      cookies: [erase(names.flow), erase(names.link)],
      sessionCookies,
    };
  }
  if (outcome.kind === "confirm_password") {
    const pending: PassCookie = {
      name: names.link,
      value: outcome.linkCookie,
      attributes: oidcCookieAttributes(deps.secure),
    };
    return { location: LINK_PATH, cookies: [erase(names.flow), pending], sessionCookies: [] };
  }
  const cookies = [erase(names.flow), erase(names.link)];
  if (outcome.kind === "identified") {
    if (!deps.purposes) throw new Error("a flow with a purpose needs who finishes it");
    const finished = await deps.purposes.finish(outcome);
    return { ...finished, cookies: [...cookies, ...(finished.cookies ?? [])] };
  }
  if (outcome.reason === "no_account" && outcome.email && deps.leaveStranger) {
    cookies.push(await deps.leaveStranger(outcome.email));
  }
  return {
    location: outcome.reauth
      ? reauthFailedPath(outcome.next)
      : (deps.purposes?.failedPath(outcome) ??
        loginPathWithError(loginErrorFor(outcome.reason), outcome.next)),
    cookies,
    sessionCookies: [],
  };
}
