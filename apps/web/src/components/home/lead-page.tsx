"use client";

import { Skeleton } from "@mixto/ui";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { PageTile } from "@/components/page-tile";
import { useAppFormat } from "@/lib/use-format";
import { Bars } from "./bars";
import { Change } from "./change";
import { type Lead, type PageFigures, useFiguresBefore } from "./figures";
import type { HomePageRow } from "./page-list";

/** How many figures fit in one row. */
const MOST = 4;

const COLUMNS: Readonly<Record<number, string>> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-2 @xl:grid-cols-3",
  4: "grid-cols-2 @xl:grid-cols-4",
};

/**
 * The page in sight (ADR 0306): its figures and how the chosen one is coming along. Its place is held
 * while it arrives; if it cannot be read, it says so, and nothing moves.
 */
export function LeadPage({
  page,
  lead,
  state,
}: {
  page: HomePageRow;
  lead: Lead;
  state: PageFigures;
}) {
  const t = useTranslations("home.figures");
  const format = useAppFormat();
  const [chosen, setChosen] = useState(0);
  const before = useFiguresBefore(state.kind === "ready" ? page.id : null);
  const figures = state.kind === "ready" ? state.figures.slice(0, MOST) : [];
  const places = figures.length || Math.min(lead.count, MOST);
  const at = chosen < places ? chosen : 0;
  const points = state.kind === "ready" ? (state.trends[at] ?? []) : [];
  const dates = state.kind === "ready" ? state.dates?.current : undefined;
  return (
    <section
      aria-label={t("label", { page: page.name })}
      aria-busy={state.kind === "loading"}
      className="@container flex min-w-0 flex-col rounded-theme-large border bg-card text-card-foreground"
    >
      <div className="flex min-h-12 min-w-0 items-center gap-2.5 px-4 py-2">
        <PageTile slug={page.slug} icon={page.icon} large />
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5">
          <h2 className="min-w-0 break-words text-body font-strong">{page.name}</h2>
          {dates ? (
            <span className="text-caption text-muted-foreground">
              {t("dates", {
                from: format.date(dates.from, "medium"),
                to: format.date(dates.to, "medium"),
              })}
            </span>
          ) : null}
        </div>
        <Link href={page.href} className={`${buttonSecondary} shrink-0`}>
          {t("open")}
          <ArrowUpRight aria-hidden className="size-4" />
        </Link>
      </div>
      {state.kind === "none" ? (
        <p className="border-t px-4 py-6 text-body text-muted-foreground">{t("missing")}</p>
      ) : (
        <>
          <div className={`grid gap-px border-y bg-border ${COLUMNS[places] ?? ""}`}>
            {Array.from({ length: places }, (_, place) => {
              const figure = figures[place];
              const on = place === at;
              const inside =
                figure === undefined ? (
                  <>
                    <Skeleton className="h-4 w-16" />
                    <Skeleton className="my-1 h-6 w-24" />
                    <Skeleton className="h-4 w-12" />
                  </>
                ) : (
                  <>
                    <span className="truncate text-caption text-muted-foreground">
                      {figure.label}
                    </span>
                    <span className="numeric truncate text-title font-strong">{figure.text}</span>
                    <span className="truncate text-caption">
                      {figure.change !== null ? (
                        <Change change={figure.change} />
                      ) : figure.goal !== null ? (
                        <span className="text-muted-foreground">
                          {t("goal", { percent: figure.goal.text })}
                        </span>
                      ) : (
                        "\u00a0"
                      )}
                    </span>
                  </>
                );
              const box = "flex min-w-0 flex-col items-start gap-0.5 bg-card px-4 py-3";
              // Without a chart to change there is nothing to choose: they are only figures.
              return lead.trend ? (
                <button
                  key={figure?.field ?? `place-${place}`}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setChosen(place)}
                  className={`${box} relative text-left transition hover:bg-accent ${
                    on
                      ? "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary"
                      : ""
                  }`}
                >
                  {inside}
                </button>
              ) : (
                <div key={figure?.field ?? `place-${place}`} className={box}>
                  {inside}
                </div>
              );
            })}
          </div>
          {!lead.trend ? null : points.length === 0 ? (
            <div className="flex h-60 items-end p-4">
              {state.kind === "loading" ? <Skeleton className="h-24 w-full" /> : null}
            </div>
          ) : (
            <div className="p-4">
              <Bars
                label={figures[at]?.label ?? page.name}
                points={points}
                before={before.kind === "ready" ? (before.trends[at] ?? []) : []}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
