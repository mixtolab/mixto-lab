"use client";

/** The same drawing where there is no room for heaps side by side: a line for each group. */
import { useTranslations } from "next-intl";
import { circleOf, groupedPages, isSized, radiusOf } from "@/lib/usage/heaps";
import type { UsageLimit, UsedPage } from "@/lib/usage/page-usage";
import { useAppFormat } from "@/lib/use-format";
import { CircleShape, type MarkProps } from "./page-marks";

const LARGEST = 54;

export function UsageRows({
  pages,
  sinceDays,
  limit,
  behind,
  mark,
}: {
  pages: readonly UsedPage[];
  sinceDays: number;
  limit: UsageLimit | null;
  behind: (page: UsedPage) => boolean;
  mark: MarkProps;
}) {
  const t = useTranslations("usage");
  const format = useAppFormat();
  const most = Math.max(1, ...pages.map((page) => page.opens));
  const scale = Math.min(6, LARGEST / Math.sqrt(most));
  return (
    <ul className="divide-y">
      {groupedPages(pages, sinceDays).map(({ id, upTo, pages: own }) => {
        if (own.length === 0) return null;
        const past = limit !== null && (upTo === null || upTo > limit);
        return (
          <li key={id} className={`flex flex-col gap-2 px-4 py-3 ${past ? "bg-muted/60" : ""}`}>
            <p className="flex justify-between text-caption text-muted-foreground">
              <span>{t(`groups.${id}`)}</span>
              <span className="numeric">{format.number(own.length)}</span>
            </p>
            <div className="flex flex-wrap items-end gap-1">
              {own.map((page) => {
                if (!isSized({ upTo })) {
                  return (
                    <button
                      key={page.id}
                      type="button"
                      {...mark(page)}
                      className="min-h-control max-w-full truncate rounded-theme border border-border-strong bg-card px-2.5 text-caption hover:bg-accent"
                    >
                      {page.name}
                    </button>
                  );
                }
                const r = radiusOf(page.opens, scale);
                // A finger does not hit a circle of ten pixels: what is touched is larger.
                const side = Math.max(24, 2 * r);
                return (
                  <button
                    key={page.id}
                    type="button"
                    {...mark(page)}
                    className="group/mark rounded-pill outline-none"
                  >
                    <svg aria-hidden width={side} height={side} className="block">
                      <CircleShape
                        circle={circleOf(page, side / 2, side / 2, r)}
                        past={behind(page)}
                      />
                    </svg>
                  </button>
                );
              })}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
