"use server";

/**
 * Change the color mode or the language. Next server actions check that the request comes from the
 * same app (Origin header), so another site cannot call them.
 */
import { cookies } from "next/headers";
import { isLocale, LOCALE_COOKIE } from "@/i18n/locales";
import { cookieName, preferenceCookieOptions } from "@/lib/cookie-names";
import { isMode, MODE_COOKIE } from "@/lib/theme-css";
import { servedOverHttps } from "@/server/config";

async function setPreference(base: string, value: string): Promise<void> {
  const secure = servedOverHttps();
  (await cookies()).set(cookieName(base, secure), value, preferenceCookieOptions(secure));
}

export async function setModeAction(mode: string): Promise<void> {
  if (!isMode(mode)) throw new Error("invalid mode");
  await setPreference(MODE_COOKIE, mode);
}

export async function setLocaleAction(locale: string): Promise<void> {
  if (!isLocale(locale)) throw new Error("invalid locale");
  await setPreference(LOCALE_COOKIE, locale);
}
