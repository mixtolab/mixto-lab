"use client";

import { tolerantFormatter } from "@mixto/core/format";
import { zoneClock } from "@mixto/core/zone-clock";
import type { WidgetFormat } from "@mixto/widgets";
import { periodSummary } from "@mixto/widgets-kit/control-text";
import { writers } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import type { PageDataState } from "@/lib/viewer/data-state";
import type { ViewPage, ViewWidget } from "@/lib/viewer/model";
import { pageDataAsOf, pagePeriod, updatedParts } from "@/lib/viewer/page-status";

/** What holds the line while there is nothing to read in it yet. */
const BLANK = "\u00a0";

/**
 * The period and freshness line of a page, or `null` for a page that never has one (ADR 0296). A
 * page that may have it keeps its place from the first paint, so nothing below moves when it fills.
 */
export function usePageStatus(
  page: ViewPage,
  /** What is drawn, or `null` while it is not all there: its data are the ones the line speaks of. */
  inSight: readonly ViewWidget[] | null,
  data: PageDataState,
  format: WidgetFormat,
): string | null {
  const t = useTranslations("viewer");
  const controls = useTranslations("widgets.controls");
  // «Today» depends on the clock of whoever looks: it is set after mounting, so the server and the
  // first paint agree.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => setNow(new Date()), []);
  const { locale, words, weekStart, timeZone } = format.environment;
  const period = pagePeriod(page.variables);
  if (timeZone === undefined || (period === null && !page.widgets.some((w) => w.hasData))) {
    // The return to the page values goes in this line: with something to change, it has its place.
    return page.variables.length > 0 ? BLANK : null;
  }
  if (now === null) return BLANK;
  const parts: string[] = [];
  if (period !== null) {
    const summary = periodSummary(period, controls, writers(format).of, {
      locale,
      words,
      weekStart,
      today: zoneClock(timeZone).dateAt(now.getTime()),
    });
    parts.push([summary.title, summary.detail].filter(Boolean).join(", "));
  }
  const asOf = inSight === null ? null : pageDataAsOf(inSight, data);
  if (asOf !== null) {
    const read = updatedParts(asOf, now, tolerantFormatter(format.environment));
    if (read !== null) {
      const { time, date } = read;
      parts.push(date === null ? t("updatedToday", { time }) : t("updatedOn", { date, time }));
    }
  }
  return parts.length === 0 ? BLANK : parts.join(" · ");
}
