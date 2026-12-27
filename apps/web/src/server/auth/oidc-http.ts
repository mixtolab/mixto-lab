/**
 * Lo que la entrada con proveedor hace con cookies y direcciones, sin depender del marco web:
 * la ruta de vuelta y las acciones lo usan, y las pruebas lo llaman directo.
 */

import { OIDC_FLOW_TTL_MS, type Oidc, type OidcRejection } from "./oidc";
import { ACCOUNT_PATH, LOGIN_PATH } from "./paths";
import { requestInfoFrom } from "./security-log";
import type { AuthService } from "./service";

/** Pantalla que pide la contraseña para enlazar la cuenta. */
export const LINK_PATH = "/login/link";

/**
 * A dónde vuelve quien no pudo volver a identificarse con el proveedor (ADR 0117): a su cuenta,
 * con el aviso. Su sesión queda como estaba.
 */
export const REAUTH_FAILED_PATH = `${ACCOUNT_PATH}?reauth=failed`;

/**
 * Nombres de las cookies de paso. Por https llevan el prefijo con el que el navegador exige
 * que sean seguras y de este mismo sitio, sin subdominios.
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
  /** Solo al borrar: una fecha ya pasada. */
  expires?: Date;
}

/**
 * Solo para el servidor y de corta vida. `SameSite=Lax` deja que la cookie viaje cuando el
 * proveedor devuelve a la persona con una navegación normal, y no en peticiones de otro sitio.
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
 * Atributos para borrar una cookie de paso: vida cero y, además, una fecha ya pasada. El marco
 * web descarta la vida cero cuando junta las cookies de una respuesta; la fecha sí la conserva.
 */
export function erasedCookieAttributes(secure: boolean): CookieAttributes {
  return { ...oidcCookieAttributes(secure, 0), expires: new Date(0) };
}

/** Una cookie de paso para dejar en la respuesta. Con valor vacío y fecha pasada, se borra. */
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

/** Lo que responde la app para mandar a la persona al proveedor. */
export interface ProviderHandoff {
  /** Valor de la cabecera `Refresh`: el navegador va al proveedor apenas recibe la respuesta. */
  refresh: string;
  /** La página que acompaña: un enlace al mismo lugar, por si el navegador no sigue la cabecera. */
  html: string;
}

/**
 * Arma la respuesta que manda a la persona al proveedor de identidad: una página de la app, con
 * estado 200, y la cabecera `Refresh` (ADR 0058, cambios de la revisión).
 *
 * No es una redirección a propósito. El inicio llega por un formulario, y la política de
 * contenido (`form-action`) rige también las redirecciones que siguen a un envío: el navegador
 * bloquearía cualquier salto a un origen que la política no nombre, y la app no puede saber de
 * antemano por qué orígenes pasa el proveedor antes de mostrar su pantalla. Una página de la app
 * que después navega es una navegación nueva, que `form-action` no mira.
 *
 * Devuelve nulo si la dirección no es http ni https: a esa no se manda a nadie.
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
  // `URL` deja la dirección en ASCII, con espacios y saltos de línea ya codificados: cabe en una
  // cabecera tal cual. Va sin comillas, así que el navegador toma todo lo que sigue a `url=`.
  const href = url.href;
  const html =
    `<!doctype html><html lang="${escapeHtml(page.locale)}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex, nofollow">` +
    `<title>${escapeHtml(page.title)}</title></head>` +
    `<body><p><a href="${escapeHtml(href)}">${escapeHtml(page.link)}</a></p></body></html>`;
  return { refresh: `0;url=${href}`, html };
}

/** Lo que se le dice a la persona cuando no entra. Cada uno tiene su texto en los idiomas. */
export const LOGIN_ERRORS = [
  "oidc_failed",
  "oidc_email",
  "oidc_no_account",
  "oidc_conflict",
  "oidc_rate_limited",
] as const;
export type LoginError = (typeof LOGIN_ERRORS)[number];

export function isLoginError(value: unknown): value is LoginError {
  return typeof value === "string" && (LOGIN_ERRORS as readonly string[]).includes(value);
}

/** El motivo exacto queda en el registro; a la persona se le dice lo que puede hacer algo. */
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

/** Dirección de la pantalla de entrada con su aviso, conservando a dónde iba la persona. */
export function loginPathWithError(error: LoginError, next = "/"): string {
  const query = new URLSearchParams({ error });
  if (next !== "/") query.set("next", next);
  return `${LOGIN_PATH}?${query.toString()}`;
}

export interface CallbackResult {
  /** Ruta de la app a la que va la persona. */
  location: string;
  /** Cookies de paso para la respuesta: la del flujo siempre se borra. */
  cookies: PassCookie[];
  /**
   * La cookie de sesión, tal como la entrega la librería. En la app la deja la propia librería
   * en la respuesta; va aquí para quien no corra dentro del marco web, como las pruebas.
   */
  sessionCookies: string[];
}

/**
 * Atiende la vuelta desde el proveedor: termina el flujo, abre la sesión si corresponde y dice
 * a dónde va la persona.
 *
 * Si el flujo era para volver a identificarse (ADR 0117), no abre otra sesión: marca la de este
 * navegador, si es la que lo empezó y sigue con el token de su cookie, y le pone la cookie con su
 * token nuevo. Si no se pudo, la
 * persona vuelve a su cuenta con el aviso y su sesión queda como estaba.
 */
export async function finishOidcCallback(
  deps: {
    oidc: Oidc;
    service: Pick<AuthService, "startSession" | "readSession" | "issueSessionCookie">;
    secure: boolean;
  },
  request: {
    params: URLSearchParams;
    flowCookie: string | undefined;
    headers: Headers;
    /** La dirección de quien pide, si la instalación dijo de qué cabecera sale (ADR 0125). */
    address: string | null;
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
  });
  // El flujo sirve una vez: su cookie se borra pase lo que pase.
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
      location: marked ? outcome.next : REAUTH_FAILED_PATH,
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
  return {
    location: outcome.reauth
      ? REAUTH_FAILED_PATH
      : loginPathWithError(loginErrorFor(outcome.reason), outcome.next),
    cookies: [erase(names.flow), erase(names.link)],
    sessionCookies: [],
  };
}
