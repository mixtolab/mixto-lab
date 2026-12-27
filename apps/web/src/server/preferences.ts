/**
 * Preferencias de la persona en este navegador: modo de color y barra lateral plegada.
 * Se leen en el servidor para que la primera pintura ya salga como la persona la dejó.
 */
import { cookies } from "next/headers";
import { SIDEBAR_COOKIE_NAME } from "@/components/shell/constants";
import { cookieName } from "@/lib/cookie-names";
import { isMode, MODE_COOKIE, type Mode } from "@/lib/theme-css";
import { servedOverHttps } from "./config";

/** Lee una preferencia por su nombre en esta instalación (con `__Host-` si va por https). */
export async function preferenceCookie(base: string): Promise<string | undefined> {
  return (await cookies()).get(cookieName(base, servedOverHttps()))?.value;
}

export async function currentMode(): Promise<Mode> {
  const value = await preferenceCookie(MODE_COOKIE);
  return isMode(value) ? value : "system";
}

export async function sidebarCollapsed(): Promise<boolean> {
  return (await preferenceCookie(SIDEBAR_COOKIE_NAME)) === "collapsed";
}
