"use client";

import { useTranslations } from "next-intl";
import { USAGE_DAYS, type UsedPage } from "@/lib/usage/page-usage";
import { useAppFormat } from "@/lib/use-format";

/** When a page was last opened: in words while it is close, and then with its date. */
export function useWhen(): (page: UsedPage) => string {
  const t = useTranslations("usage");
  const format = useAppFormat();
  return ({ daysAgo, lastOpenedAt, publishedAt }) => {
    if (daysAgo === null || lastOpenedAt === null) {
      return publishedAt === null
        ? t("neverOpened")
        : t("neverOpenedNew", { date: format.date(publishedAt, "medium") });
    }
    if (daysAgo === 0) return t("today");
    if (daysAgo === 1) return t("yesterday");
    if (daysAgo <= USAGE_DAYS) return t("daysAgo", { count: daysAgo });
    return format.date(lastOpenedAt, "medium");
  };
}

/** What is known of the use of a page: it only says what there is. */
export function PageFacts({ page }: { page: UsedPage }) {
  const t = useTranslations("usage");
  const format = useAppFormat();
  const when = useWhen();
  const facts: [name: string, value: string][] = [
    [t("lastTime"), when(page)],
    ...(page.opens > 0
      ? ([
          [t("opens"), format.number(page.opens)],
          [t("people"), format.number(page.people)],
        ] as [string, string][])
      : []),
    ...(page.readyMs === null
      ? []
      : ([[t("ready"), t("seconds", { value: format.number(page.readyMs / 1000, 1) })]] as [
          string,
          string,
        ][])),
    ...(page.maker === null ? [] : ([[t("maker"), page.maker]] as [string, string][])),
  ];
  return (
    <div className="flex min-w-44 max-w-64 flex-col gap-1.5">
      <p className="break-words text-body font-strong">{page.name}</p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 text-caption">
        {facts.map(([name, value]) => (
          <div key={name} className="col-span-2 grid grid-cols-subgrid">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="break-words text-right">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
