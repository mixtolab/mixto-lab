/**
 * What the window of the desktop app asks while the person signs in with the provider in their
 * browser (ADR 0383): whether they came back. It only answers about the flow of its own cookie.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { readWaiting } from "@/server/auth/browser-handoff";
import { getSignInProviders, inDesktopApp, usesSecureCookies } from "@/server/auth/instance";
import { oidcCookieNames } from "@/server/auth/oidc-http";
import { NO_STORE } from "@/server/security-headers";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const [any] = inDesktopApp() ? await getSignInProviders() : [];
  if (!any) return new NextResponse(null, { status: 404 });
  const cookie = (await cookies()).get(oidcCookieNames(usesSecureCookies()).flow)?.value;
  const waiting = readWaiting(await any.oidc.stateOf(cookie));
  const status = waiting === null ? "gone" : waiting.returned === undefined ? "waiting" : "ready";
  return NextResponse.json({ status }, { headers: { "cache-control": NO_STORE } });
}
