/**
 * Idioma y textos de cada petición. Las rutas no llevan el idioma: se elige con `pickLocale`.
 */
import { deviceTimeZone } from "@mixto/core";
import { cookies, headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { cookieName } from "../lib/cookie-names";
import { workspaceSlugFromPath } from "../lib/nav";
import { findMembership } from "../server/access";
import { getSession } from "../server/auth";
import { SIGN_OUT_FAILED_PATH } from "../server/auth/paths";
import { servedOverHttps } from "../server/config";
import { REQUEST_PATH_HEADER } from "../server/request-guard";
import { LOCALE_COOKIE, type Locale, pickLocale } from "./locales";
import { loadMessages } from "./messages";

/**
 * Idioma del espacio que se está mirando, solo para quien es miembro: a quien no lo es no se le
 * muestra nada que dependa de si el espacio existe.
 */
async function workspaceLocale(
  pathname: string | null,
  userId: string | undefined,
): Promise<string | undefined> {
  const slug = workspaceSlugFromPath(pathname);
  if (!slug || !userId) return undefined;
  return (await findMembership(slug, userId))?.workspace.locale;
}

export default getRequestConfig(async () => {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  // La pantalla de "no se pudo cerrar la sesión" aparece cuando la base falla: su idioma sale del
  // navegador, sin leer la sesión (ADR 0245).
  const session =
    headerStore.get(REQUEST_PATH_HEADER) === SIGN_OUT_FAILED_PATH ? null : await getSession();
  const locale: Locale = pickLocale({
    user: session?.user.locale,
    cookie: cookieStore.get(cookieName(LOCALE_COOKIE, servedOverHttps()))?.value,
    workspace: await workspaceLocale(headerStore.get(REQUEST_PATH_HEADER), session?.user.id),
    acceptLanguage: headerStore.get("accept-language"),
  });
  return {
    locale,
    messages: await loadMessages(locale),
    // La zona horaria nunca va fija en el código: dentro de un espacio la pone su ajuste; fuera,
    // la del servidor donde está instalada la app.
    timeZone: deviceTimeZone(),
  };
});
