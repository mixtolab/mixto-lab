"use client";

import type { ChartOption } from "@mixto/charts";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { Chart } from "./chart";

const AXIS_TOOLTIP = { trigger: "axis" };
const ITEM_TOOLTIP = { trigger: "item" };
const POINTS = [1, 2, 3, 4, 5] as const;
/**
 * One instant per day, at noon UTC. Around these dates several zones change their clocks, so in
 * those workspaces a day of 23 or 25 hours is seen.
 */
const DAYS = [2, 3, 4, 5, 6, 7, 8].map((day) => `2026-09-0${day}T12:00:00Z`);
const WHOLE_MONEY = { kind: "currency", decimals: 0, compact: false } as const;

/** Sample charts with made-up data, to see the theme applied to a chart. */
export function ChartSample() {
  const t = useTranslations("settings.appearance.charts");
  const options = useMemo(() => {
    const periods = POINTS.map((n) => t("period", { number: n }));
    const series = [t("first"), t("second")];
    const category = { type: "category", data: periods };
    const bars: ChartOption = {
      // At the top: by factory the library puts it at the bottom, over the bars.
      legend: { top: 0 },
      tooltip: AXIS_TOOLTIP,
      grid: { top: 56, bottom: 8 },
      xAxis: category,
      // Large amounts, to see the separators and the workspace currency.
      yAxis: { type: "value", valueFormat: WHOLE_MONEY },
      series: [
        { type: "bar", name: series[0], data: [30500, 52250, 41000, 78750, 63400] },
        { type: "bar", name: series[1], data: [22100, 34800, 60250, 45900, 38600] },
      ],
    };
    const heat: ChartOption = {
      tooltip: ITEM_TOOLTIP,
      // Below go the labels, the value the scale points at and the scale: so that they do not
      // overlap.
      grid: { top: 8, bottom: 96 },
      xAxis: category,
      yAxis: { type: "category", data: series },
      visualMap: { min: 0, max: 100000, orient: "horizontal", left: "center", bottom: 0 },
      series: [
        {
          type: "heatmap",
          name: t("scale"),
          data: series.flatMap((_, y) =>
            // Each cell falls on a step of the sequential scale.
            POINTS.map((_, x) => [x, y, ((x + y) % 5) * 25000]),
          ),
        },
      ],
    };
    const time: ChartOption = {
      tooltip: AXIS_TOOLTIP,
      grid: { top: 16, bottom: 8 },
      // Each mark is a midnight of the workspace. In a narrow box those that fit are shown.
      xAxis: { type: "time", axisLabel: { hideOverlap: true } },
      yAxis: { type: "value" },
      series: [{ type: "line", name: series[0], data: DAYS.map((day, i) => [day, 12 + i * 3]) }],
    };
    return { bars, heat, time };
  }, [t]);
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Chart option={options.bars} label={t("bars")} className="h-72 w-full min-w-0" />
      <Chart option={options.heat} label={t("heat")} className="h-72 w-full min-w-0" />
      <div className="min-w-0 xl:col-span-2">
        <Chart option={options.time} label={t("time")} className="h-72 w-full min-w-0" />
      </div>
    </div>
  );
}
