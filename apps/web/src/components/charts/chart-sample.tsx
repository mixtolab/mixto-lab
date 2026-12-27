"use client";

import type { ChartOption } from "@mixto/charts";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { Chart } from "./chart";

const AXIS_TOOLTIP = { trigger: "axis" };
const ITEM_TOOLTIP = { trigger: "item" };
const POINTS = [1, 2, 3, 4, 5] as const;
/**
 * Un instante por día, a mediodía en UTC. Alrededor de estas fechas varias zonas cambian de hora,
 * así que en esos espacios se ve un día de 23 o de 25 horas.
 */
const DAYS = [2, 3, 4, 5, 6, 7, 8].map((day) => `2026-09-0${day}T12:00:00Z`);
const WHOLE_MONEY = { kind: "currency", decimals: 0, compact: false } as const;

/** Gráficos de muestra con datos inventados, para ver el tema aplicado a un gráfico. */
export function ChartSample() {
  const t = useTranslations("settings.appearance.charts");
  const options = useMemo(() => {
    const periods = POINTS.map((n) => t("period", { number: n }));
    const series = [t("first"), t("second")];
    const category = { type: "category", data: periods };
    const bars: ChartOption = {
      // Arriba: de fábrica la librería la pone abajo, sobre las barras.
      legend: { top: 0 },
      tooltip: AXIS_TOOLTIP,
      grid: { top: 56, bottom: 8 },
      xAxis: category,
      // Montos grandes, para ver los separadores y la moneda del espacio.
      yAxis: { type: "value", valueFormat: WHOLE_MONEY },
      series: [
        { type: "bar", name: series[0], data: [30500, 52250, 41000, 78750, 63400] },
        { type: "bar", name: series[1], data: [22100, 34800, 60250, 45900, 38600] },
      ],
    };
    const heat: ChartOption = {
      tooltip: ITEM_TOOLTIP,
      // Abajo van los rótulos, el valor que señala la escala y la escala: que no se encimen.
      grid: { top: 8, bottom: 96 },
      xAxis: category,
      yAxis: { type: "category", data: series },
      visualMap: { min: 0, max: 100000, orient: "horizontal", left: "center", bottom: 0 },
      series: [
        {
          type: "heatmap",
          name: t("scale"),
          data: series.flatMap((_, y) =>
            // Cada celda cae en un paso de la escala secuencial.
            POINTS.map((_, x) => [x, y, ((x + y) % 5) * 25000]),
          ),
        },
      ],
    };
    const time: ChartOption = {
      tooltip: AXIS_TOOLTIP,
      grid: { top: 16, bottom: 8 },
      // Cada marca es una medianoche del espacio. En una caja angosta se muestran las que caben.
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
