/**
 * Preferences of the person in this browser: color mode and collapsed sidebar. They are read on the
 * server so that the first paint already comes out as the person left it.
 */
import { cookies } from "next/headers";
import { SIDEBAR_COOKIE_NAME } from "@/components/shell/constants";
import { cookieName } from "@/lib/cookie-names";
import { isMode, MODE_COOKIE, type Mode } from "@/lib/theme-css";
import { servedOverHttps } from "./config";

/** Reads a preference by its name in this installation (with `__Host-` if it goes over https). */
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
