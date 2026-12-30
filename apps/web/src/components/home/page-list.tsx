"use client";

import type { PageIcon } from "@mixto/core";
import { Icon, Skeleton } from "@mixto/ui";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { PageTile } from "@/components/page-tile";
import { Panel } from "@/components/panel";
import type { PageStatus } from "@/lib/page-status";
import { Change } from "./change";
import type { PageFigures } from "./figures";

export interface HomePageRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly icon: PageIcon | undefined;
  readonly href: string;
  readonly status: PageStatus;
  readonly favorite: boolean;
  readonly folder: string | null;
  /** It has something to show in sight without its figures. */
  readonly drawn: boolean;
}

/**
 * The pages, each with its first figure (ADR 0306). Touching one with something to show puts it
 * in sight above; the others open. The state is only told when something is left to do.
 */
export function PageList({
  rows,
  of,
  selected,
  onSelect,
  allHref,
}: {
  rows: readonly HomePageRow[];
  of: (pageId: string) => PageFigures;
  selected: string | null;
  onSelect: (pageId: string) => void;
  allHref: string;
}) {
  const t = useTranslations("home.pages");
  return (
    <Panel
      title={t("title")}
      actions={
        <Link
          href={allHref}
          className="rounded-theme px-2 py-1 text-caption font-emphasis text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        >
          {t("see")}
        </Link>
      }
    >
      <ul className="@container flex flex-col">
        {rows.map((row) => {
          const state = of(row.id);
          const figure = state.kind === "ready" ? state.figures[0] : undefined;
          const on = row.id === selected;
          const left = row.status !== "published";
          const inside = (
            <>
              <PageTile slug={row.slug} icon={row.icon} large />
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-left">
                <span className="min-w-0 truncate font-emphasis">{row.name}</span>
                {row.favorite ? (
                  <>
                    <Icon name="star" className="size-3 shrink-0 fill-current text-warning" />
                    <span className="sr-only">{t("favorite")}</span>
                  </>
                ) : null}
                {left ? (
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-theme border px-1.5 text-caption">
                    <span aria-hidden className="size-1.5 rounded-pill bg-warning" />
                    {t(`states.${row.status as "draft" | "changes"}`)}
                  </span>
                ) : null}
              </span>
              {row.folder === null ? null : (
                <span className="hidden max-w-60 shrink-0 truncate text-caption text-muted-foreground @xl:block">
                  {row.folder}
                </span>
              )}
              <span className="flex shrink-0 flex-col items-end @lg:min-w-46 @lg:flex-row @lg:items-center @lg:justify-end">
                {state.kind === "loading" ? (
                  <Skeleton className="h-4 w-16" />
                ) : figure === undefined ? null : (
                  <>
                    <span
                      className="numeric font-emphasis @lg:min-w-28 @lg:text-right"
                      title={figure.label}
                    >
                      {figure.text}
                    </span>
                    <span className="text-right text-caption @lg:w-18 @lg:text-body">
                      {figure.change === null ? null : <Change change={figure.change} />}
                    </span>
                  </>
                )}
              </span>
            </>
          );
          const box = "flex min-h-11 min-w-0 flex-1 items-center gap-3 py-1.5 pl-4 text-body";
          return (
            <li
              key={row.id}
              className={`enter-row relative flex items-center border-t transition hover:bg-accent ${
                on && rows.length > 1
                  ? "before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary"
                  : ""
              }`}
            >
              {state.kind === "none" && !row.drawn ? (
                <Link href={row.href} className={`${box} pr-11`}>
                  {inside}
                </Link>
              ) : (
                <>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => onSelect(row.id)}
                    className={box}
                  >
                    {inside}
                  </button>
                  <Link
                    href={row.href}
                    aria-label={t("open", { name: row.name })}
                    title={t("open", { name: row.name })}
                    className="mx-1 inline-flex size-touch shrink-0 items-center justify-center rounded-theme text-muted-foreground hover:bg-card hover:text-primary md:size-9"
                  >
                    <ArrowUpRight aria-hidden className="size-4" />
                  </Link>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
