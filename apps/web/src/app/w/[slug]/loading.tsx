import { getTranslations } from "next-intl/server";

export default async function Loading() {
  const t = await getTranslations("states");
  return (
    <div role="status" aria-live="polite" className="motion-wait flex flex-col gap-4">
      <span className="sr-only">{t("loading")}</span>
      <div aria-hidden className="h-8 w-1/2 animate-pulse rounded-theme bg-muted" />
      <div aria-hidden className="h-4 w-2/3 animate-pulse rounded-theme bg-muted" />
      <div aria-hidden className="h-24 animate-pulse rounded-theme-large bg-muted" />
      <div aria-hidden className="h-64 animate-pulse rounded-theme-large bg-muted" />
    </div>
  );
}
