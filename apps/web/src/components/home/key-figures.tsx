"use client";

import { Icon, Skeleton } from "@mixto/ui";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { useAppFormat } from "@/lib/use-format";
import { Change } from "./change";
import { useFigures } from "./figures";

/** How many figures fit in one row. */
const MOST = 4;

const KINDS = { money: "coins", percent: "percent", number: "number" } as const;

const COLUMNS: Readonly<Record<number, string>> = {
  2: "grid-cols-2",
  3: "grid-cols-2 @2xl:grid-cols-3",
  4: "grid-cols-2 @2xl:grid-cols-4",
};

/**
 * The figures of the first page, in a single card (ADR 0306). Each one opens the page. Their place
 * is held while they arrive; if they cannot be read, it says so in it, and nothing moves.
 */
export function KeyFigures({
  pageId,
  name,
  href,
  count,
}: {
  pageId: string;
  name: string;
  href: string;
  count: number;
}) {
  const t = useTranslations("home.figures");
  const shared = useTranslations("widgets.shared");
  const format = useAppFormat();
  const ids = useMemo(() => [pageId], [pageId]);
  const state = useFigures(ids)(pageId);
  const places = Math.min(count, MOST);
  const against =
    state.kind === "ready" && state.against !== null
      ? shared("comparedPeriod", {
          from: format.date(state.against.from, "medium"),
          to: format.date(state.against.to, "medium"),
        })
      : undefined;
  return (
    <section
      aria-label={t("label", { page: name })}
      aria-busy={state.kind === "loading"}
      className="@container"
    >
      <ul
        className={`grid gap-px overflow-hidden rounded-theme-large border bg-border text-card-foreground ${COLUMNS[places] ?? ""}`}
      >
        {Array.from({ length: places }, (_, at) => {
          const figure = state.kind === "ready" ? state.figures[at] : undefined;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: each place is always the same figure.
            <li key={at} className="flex min-w-0 bg-card">
              <Link
                href={href}
                title={against}
                className="flex min-w-0 flex-1 flex-col gap-1.5 px-4 py-3.5 transition-colors hover:bg-accent"
              >
                {figure === undefined ? (
                  state.kind === "loading" ? (
                    <>
                      <Skeleton className="h-4 w-16" />
                      <Skeleton className="h-7 w-28" />
                      <Skeleton className="h-4 w-32" />
                    </>
                  ) : (
                    <>
                      <span className="text-caption text-muted-foreground">{name}</span>
                      <span className="text-title font-strong">—</span>
                      <span className="text-caption text-muted-foreground">{t("missing")}</span>
                    </>
                  )
                ) : (
                  <>
                    <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
                      <Icon name={KINDS[figure.kind]} className="size-3.5" />
                      <span className="truncate">{figure.label}</span>
                    </span>
                    <span className="numeric truncate text-title font-strong">{figure.text}</span>
                    <span className="flex min-w-0 gap-1.5 text-caption text-muted-foreground">
                      {figure.change === null ? null : (
                        <>
                          <Change change={figure.change} />
                          <span className="hidden truncate @4xl:inline">
                            {t(against === undefined ? "against" : "againstPeriod")}
                          </span>
                        </>
                      )}
                      {figure.change === null && figure.goal !== null
                        ? t("goal", { percent: figure.goal.text })
                        : null}
                      {figure.change === null && figure.goal === null ? name : null}
                    </span>
                  </>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
