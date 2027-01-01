import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { StatePanel } from "@/components/state-panel";
import { inDesktopApp } from "@/server/auth/instance";

export async function generateMetadata() {
  const t = await getTranslations("auth.browser");
  return { title: t("doneTitle") };
}

/**
 * Where the person's browser ends after signing in with the provider for the desktop app (ADR 0383):
 * who goes on is the window of the app. `late`: no window was waiting for this.
 */
export default async function BrowserDonePage({
  searchParams,
}: {
  searchParams: Promise<{ late?: string | string[] }>;
}) {
  if (!inDesktopApp()) notFound();
  const [{ late }, t] = await Promise.all([searchParams, getTranslations("auth.browser")]);
  return late ? (
    <StatePanel align="start" title={t("lateTitle")} body={t("lateBody")} />
  ) : (
    <StatePanel align="start" title={t("doneTitle")} body={t("doneBody")} />
  );
}
