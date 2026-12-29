"use client";

import type { PageIcon } from "@mixto/core";
import { Icon, Skeleton } from "@mixto/ui";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { PageTile } from "@/components/page-tile";
import { Segmented } from "@/components/pages/segmented";
import { Panel } from "@/components/panel";
import { StatusChip } from "@/components/status-chip";
import { PAGE_STATUS_TONES, type PageStatus } from "@/lib/page-status";
import { useAppFormat } from "@/lib/use-format";
import { Change } from "./change";
import { useFigures } from "./figures";
import { People } from "./people";

export interface HomePageRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly icon: PageIcon | undefined;
  readonly href: string;
  readonly status: PageStatus;
  readonly favorite: boolean;
  readonly people: readonly string[];
}

const TABS = ["all", "favorites", "unpublished"] as const;
export type HomePageTab = (typeof TABS)[number];

const HEAD = "px-2 pb-2 text-left text-caption font-emphasis text-muted-foreground";

/** The pages, with the first figure of each one (ADR 0306). */
export function PagesPanel({
  rows,
  shown,
  counts,
  editor,
  allHref,
}: {
  rows: readonly HomePageRow[];
  shown: Readonly<Record<HomePageTab, readonly string[]>>;
  counts: Readonly<Record<HomePageTab, number>>;
  /** Whoever edits sees the state of each page and who works on it. */
  editor: boolean;
  allHref: string;
}) {
  const t = useTranslations("home.pages");
  const format = useAppFormat();
  const [chosen, setChosen] = useState<HomePageTab>("all");
  const tabs = TABS.filter((tab) => tab === "all" || counts[tab] > 0);
  // A tab that empties (the last favorite is unmarked) leaves the list on all of them.
  const tab = tabs.includes(chosen) ? chosen : "all";
  const of = useFigures(shown[tab]);
  return (
    <Panel
      title={t("title")}
      actions={
        <div className="flex items-center gap-2">
          {tabs.length < 2 ? null : (
            <Segmented
              label={t("tabsLabel")}
              value={tab}
              onChange={setChosen}
              options={tabs.map((value) => ({
                value,
                label: t(`tabs.${value}`, { count: counts[value] }),
              }))}
            />
          )}
          <Link
            href={allHref}
            className="hidden rounded-theme px-2 py-1 text-caption font-emphasis text-muted-foreground hover:bg-accent hover:text-accent-foreground sm:block"
          >
            {t("see")}
          </Link>
        </div>
      }
    >
      <div className="@container">
        <table aria-label={t("title")} className="w-full table-fixed text-body">
          <thead>
            <tr>
              <th scope="col" className={`${HEAD} pl-4`}>
                {t("page")}
              </th>
              {editor ? (
                <th scope="col" className={`${HEAD} hidden w-32 @xl:table-cell`}>
                  {t("status")}
                </th>
              ) : null}
              <th scope="col" className={`${HEAD} w-28 text-right @md:w-32`}>
                {t("figure")}
              </th>
              <th scope="col" className={`${HEAD} w-20 pr-4 @lg:pr-2`}>
                {t("change")}
              </th>
              <th scope="col" className={`${HEAD} hidden w-24 @3xl:table-cell`}>
                {t("asOf")}
              </th>
              {editor ? (
                <th scope="col" className={`${HEAD} hidden w-20 pr-4 text-right @lg:table-cell`}>
                  {t("team")}
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody key={tab}>
            {shown[tab].map((id) => {
              const row = rows.find((one) => one.id === id);
              if (row === undefined) return null;
              const state = of(id);
              const figure = state.kind === "ready" ? state.figures[0] : undefined;
              const waiting = state.kind === "loading" ? <Skeleton className="h-4 w-14" /> : null;
              return (
                <tr key={id} className="relative h-10 border-t enter-row hover:bg-accent">
                  <td className="py-1.5 pr-2 pl-4">
                    <span className="flex min-w-0 items-center gap-2.5">
                      <PageTile slug={row.slug} icon={row.icon} large />
                      {/* The link covers its row: any point of it opens the page. */}
                      <Link
                        href={row.href}
                        title={row.name}
                        className="line-clamp-2 min-w-0 break-words font-emphasis after:absolute after:inset-0"
                      >
                        {row.name}
                      </Link>
                      {row.favorite ? (
                        <>
                          <Icon name="star" className="size-3 fill-current text-warning" />
                          <span className="sr-only">{t("favorite")}</span>
                        </>
                      ) : null}
                    </span>
                  </td>
                  {editor ? (
                    <td className="hidden px-2 @xl:table-cell">
                      <StatusChip tone={PAGE_STATUS_TONES[row.status]}>
                        {t(`states.${row.status}`)}
                      </StatusChip>
                    </td>
                  ) : null}
                  <td
                    title={figure ? `${figure.label}: ${figure.text}` : undefined}
                    className="numeric truncate px-2 text-right font-emphasis"
                  >
                    {waiting ? (
                      <span className="flex justify-end">{waiting}</span>
                    ) : (
                      (figure?.text ?? <span className="text-muted-foreground">—</span>)
                    )}
                  </td>
                  <td className="px-2 pr-4 @lg:pr-2">
                    {waiting ??
                      (figure?.change ? (
                        <Change change={figure.change} />
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      ))}
                  </td>
                  <td className="hidden px-2 whitespace-nowrap text-muted-foreground @3xl:table-cell">
                    {waiting ??
                      (state.kind === "ready" && state.asOf !== null
                        ? format.date(new Date(state.asOf), "medium")
                        : "—")}
                  </td>
                  {editor ? (
                    <td className="hidden px-2 pr-4 text-right @lg:table-cell">
                      <span className="relative inline-flex align-middle">
                        <People names={row.people} />
                      </span>
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
