import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { readWaiting } from "@/server/auth/browser-handoff";
import { getSignInProviders, inDesktopApp, usesSecureCookies } from "@/server/auth/instance";
import { oidcCookieNames } from "@/server/auth/oidc-http";
import { BrowserWait } from "./browser-wait";

export async function generateMetadata() {
  const t = await getTranslations("auth.browser");
  return { title: t("title") };
}

/**
 * The window of the desktop app while the person signs in with the provider in their browser (ADR
 * 0383). It opens the provider, which the window sends to the browser, and waits for them to come
 * back. It only exists in the desktop app.
 */
export default async function BrowserSignInPage() {
  const [any] = inDesktopApp() ? await getSignInProviders() : [];
  if (!any) notFound();
  const jar = await cookies();
  const state = await any.oidc.stateOf(jar.get(oidcCookieNames(usesSecureCookies()).flow)?.value);
  const waiting = readWaiting(state);
  return (
    <BrowserWait
      waiting={
        waiting === null
          ? null
          : {
              target: waiting.target,
              provider: waiting.provider || null,
              back: waiting.back,
              callback: waiting.callback,
            }
      }
    />
  );
}
