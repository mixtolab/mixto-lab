/**
 * Language and texts of each request. Routes do not carry the language: it is chosen with
 * `pickLocale`.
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
 * Language of the workspace being looked at, only for whoever is a member: whoever is not is shown
 * nothing that depends on whether the workspace exists.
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
  // The "could not sign out" screen appears when the database fails: its language comes from the
  // browser, without reading the session (ADR 0245).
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
    // The time zone is never fixed in the code: inside a workspace its setting gives it; outside,
    // that of the server where the app is installed.
    timeZone: deviceTimeZone(),
  };
});
