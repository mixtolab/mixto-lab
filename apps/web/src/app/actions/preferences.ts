"use server";

/**
 * Cambiar el modo de color o el idioma. Las acciones de servidor de Next comprueban que la
 * petición venga de la misma app (cabecera Origin), así que otro sitio no puede llamarlas.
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
