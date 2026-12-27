/**
 * Empieza la entrada con el proveedor de identidad: deja la cookie del flujo y manda a la persona
 * al proveedor. Sin proveedor configurado responde 404, como cualquier ruta que no existe.
 *
 * Es una ruta y no una acción del servidor, y responde una página y no una redirección (ADR 0058,
 * cambios de la revisión). Se llega con un formulario normal, igual con la página lista, antes de
 * que carguen sus scripts o sin JavaScript. La política de contenido (`form-action`) rige también
 * las redirecciones que siguen a un envío, así que una redirección al proveedor solo pasaría si la
 * política nombrara cada origen por el que el proveedor pasa. La respuesta es una página de la
 * app con la cabecera `Refresh`: de ahí en adelante es una navegación nueva.
 *
 * `proxy.ts` rechaza el envío si viene de otro sitio, como cualquier otro que cambia algo.
 *
 * Con `purpose=reauth` el flujo es para volver a identificarse desde la cuenta (ADR 0117): hace
 * falta una sesión, y la persona y esa sesión van selladas en la cookie del flujo. La vuelta marca
 * esa misma sesión; no abre otra.
 *
 * Cada inicio se cuenta por la dirección de quien pide (ADR 0133): pasado el tope de inicios que no
 * terminaron en entrada, la persona vuelve a la pantalla de entrada con el aviso de siempre y no se
 * le pregunta nada al proveedor.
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
  REAUTH_FAILED_PATH,
} from "@/server/auth/oidc-http";
import { ACCOUNT_PATH, LOGIN_PATH, safeReturnPath } from "@/server/auth/paths";
import { requestInfoFrom } from "@/server/auth/security-log";
import { getConfig } from "@/server/config";
import { NO_STORE } from "@/server/security-headers";

export const dynamic = "force-dynamic";

/** Lo más que pesa el formulario: trae la ruta a la que volver y para qué. */
const FORM_MAX_BYTES = 16 * 1024;

/** Como envían el formulario las pantallas: sin `enctype`, es este. */
const FORM_TYPE = "application/x-www-form-urlencoded";

/**
 * Los campos del formulario. Se lee con su tope y sin `request.formData()`: llega sin sesión, y con
 * muchos campos esa lectura crece con el cuadrado y deja el proceso sin atender a nadie (2 MiB de
 * `a&a&…` eran 11 segundos, ADR 0231). Un cuerpo que no es un formulario, o que no cabe, se trata
 * como uno vacío.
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

  let reauth: ReauthRequest | undefined;
  if (form.get("purpose") === "reauth") {
    // Volver a identificarse es de una sesión: sin ella, a entrar, y después a la cuenta.
    const current = await getSession();
    if (!current) return goTo(`${LOGIN_PATH}?next=${encodeURIComponent(ACCOUNT_PATH)}`);
    reauth = { userId: current.user.id, sessionId: current.session.id };
  }
  const failed = (): Response =>
    goTo(reauth ? REAUTH_FAILED_PATH : loginPathWithError("oidc_failed", next));

  let started: Awaited<ReturnType<typeof oidc.begin>>;
  try {
    started = await oidc.begin(next, {
      ...(reauth ? { reauth } : {}),
      request: requestInfoFrom(request.headers, (headers) => clientAddress(headers, config)),
    });
  } catch (error) {
    if (error instanceof OidcRateLimitedError) {
      // Lo anotó el registro de seguridad; la persona ve el aviso del límite.
      return goTo(reauth ? REAUTH_FAILED_PATH : loginPathWithError("oidc_rate_limited", next));
    }
    // El proveedor no responde o su descripción no sirve: lo sabe quien opera, no la persona.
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
