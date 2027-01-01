"use client";

/**
 * How much the pages are used (ADR 0401): which ones nobody opens any more, and what to do with them.
 * The limit chosen changes the sentence, what is shaded and the list, all at once.
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { PageTile } from "@/components/page-tile";
import { PageActions } from "@/components/pages/page-actions";
import { workspaceHref } from "@/lib/nav";
import { groupedPages } from "@/lib/usage/heaps";
import {
  answerableLimits,
  firstLimit,
  leftBehind,
  type PageUsage,
  USAGE_LIMITS,
  type UsageLimit,
  type UsedPage,
} from "@/lib/usage/page-usage";
import { useAppFormat } from "@/lib/use-format";
import { useWhen } from "./page-facts";
import { PageMarks } from "./page-marks";
import { UsageHeaps } from "./usage-heaps";
import { UsageRows } from "./usage-rows";

export function UsageScreen({ slug, usage }: { slug: string; usage: PageUsage }) {
  const t = useTranslations("usage");
  const format = useAppFormat();
  const when = useWhen();
  const { pages, sinceDays, previousOpens } = usage;
  const limits = answerableLimits(sinceDays);
  const [limit, setLimit] = useState<UsageLimit | null>(() => firstLimit(sinceDays));
  const left = useMemo(() => leftBehind(pages, limit), [pages, limit]);
  const past = useMemo(() => new Set(left.map(({ id }) => id)), [left]);
  const order = useMemo(
    () => groupedPages(pages, sinceDays).flatMap((group) => group.pages),
    [pages, sinceDays],
  );
  const first = (id: string | null) =>
    (order.find((page) => page.id === id) ?? order[0])?.id ?? null;
  const behind = (page: UsedPage) => past.has(page.id);

  const since = format.date(usage.since, "medium");
  const days = limit === null ? "" : t(`limits.d${limit}`);
  const opens = pages.reduce((sum, page) => sum + page.opens, 0);
  const change = previousOpens ? opens / previousOpens - 1 : null;
  const count = {
    count: left.length,
    total: pages.length,
    shown: format.number(left.length),
    all: format.number(pages.length),
  };
  const times = { count: opens, opens: format.number(opens) };
  const title =
    left.length === 0
      ? limit === null
        ? t("allSince", { since })
        : t("all", { days })
      : limit === null
        ? t("someSince", { ...count, since })
        : t("some", { ...count, days });
  const told =
    limit === null
      ? t("counting")
      : [
          sinceDays < 30
            ? t("totalSoFar", { ...times, since })
            : change === null
              ? t("total", times)
              : t(change < 0 ? "totalDown" : "totalUp", {
                  ...times,
                  change: format.percent(Math.abs(change), 0),
                }),
          sinceDays >= 30 && sinceDays < (USAGE_LIMITS.at(-1) ?? 0) ? t("since", { since }) : "",
        ]
          .filter(Boolean)
          .join(" ");

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        back={{ href: workspaceHref(slug, "/pages"), label: t("back") }}
        title={<span aria-live="polite">{title}</span>}
        subtitle={told}
        actions={
          limits.length < 2 ? null : (
            // biome-ignore lint/a11y/useSemanticElements: a `fieldset` is for the fields of a form
            <div role="group" aria-label={t("limit")} className="flex">
              {limits.map((one) => (
                <button
                  key={one}
                  type="button"
                  aria-pressed={one === limit}
                  onClick={() => setLimit(one)}
                  className="h-control rounded-theme px-2.5 text-support text-muted-foreground motion-colors whitespace-nowrap hover:bg-accent hover:text-accent-foreground aria-pressed:bg-primary/12 aria-pressed:text-foreground md:h-8"
                >
                  {t(`limits.d${one}`)}
                </button>
              ))}
            </div>
          )
        }
      />

      <div
        data-enter="panel"
        className="@container rounded-theme-large border bg-card text-card-foreground"
      >
        <PageMarks slug={slug} behind={behind} first={first}>
          {(mark) => (
            <>
              <div className="overflow-hidden rounded-theme-large @4xl:hidden">
                <UsageRows
                  pages={pages}
                  sinceDays={sinceDays}
                  limit={limit}
                  behind={behind}
                  mark={mark}
                />
              </div>
              <div className="hidden overflow-hidden rounded-theme-large @4xl:block">
                <UsageHeaps
                  pages={pages}
                  sinceDays={sinceDays}
                  limit={limit}
                  limits={limits}
                  onLimit={setLimit}
                  behind={behind}
                  mark={mark}
                />
              </div>
            </>
          )}
        </PageMarks>
      </div>

      {left.length === 0 ? null : (
        <section className="flex flex-col gap-2" aria-labelledby="usage-left">
          <h2 id="usage-left" className="flex items-baseline gap-2 text-subtitle font-strong">
            {limit === null ? t("leftSince", { since }) : t("left", { days })}
            <span className="text-body font-regular numeric text-muted-foreground">
              {format.number(left.length)}
            </span>
          </h2>
          <div
            data-enter="panel"
            className="overflow-x-auto rounded-theme-large border bg-card text-card-foreground"
          >
            <table aria-labelledby="usage-left" className="w-full text-body">
              <thead className="text-left text-muted-foreground">
                <tr className="h-10">
                  <th scope="col" className="px-4 text-caption font-emphasis">
                    {t("page")}
                  </th>
                  <th scope="col" className="hidden px-4 text-caption font-emphasis md:table-cell">
                    {t("maker")}
                  </th>
                  <th scope="col" className="px-4 text-caption font-emphasis">
                    {t("lastTime")}
                  </th>
                  <th scope="col">
                    <span className="sr-only">{t("actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {left.map((page) => (
                  <tr key={page.id} className="border-t motion-colors hover:bg-muted">
                    <td className="px-4 py-2">
                      <div className="flex items-center gap-3">
                        <PageTile slug={page.slug} icon={page.icon} large />
                        {/* To its editor: opening it would say that someone uses it. */}
                        <Link
                          href={workspaceHref(slug, `/pages/${page.id}`)}
                          className="font-emphasis hover:underline"
                        >
                          {page.name}
                        </Link>
                      </div>
                    </td>
                    <td className="hidden px-4 py-2 text-muted-foreground md:table-cell">
                      {page.maker}
                    </td>
                    <td className="px-4 py-2 text-muted-foreground">
                      {page.publishedAt === null ? (
                        <span className="whitespace-nowrap">{when(page)}</span>
                      ) : (
                        <>
                          <span className="whitespace-nowrap">{t("neverOpened")}</span>
                          <span className="block text-caption">
                            {t("published", { date: format.date(page.publishedAt, "medium") })}
                          </span>
                        </>
                      )}
                    </td>
                    <td className="py-2 pr-2 text-right md:pr-4">
                      <PageActions
                        slug={slug}
                        page={{
                          id: page.id,
                          name: page.name,
                          folder: page.folder,
                          icon: page.icon,
                          published: true,
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
