/**
 * The twelve charts in ECharts. There is no color here: all arrive through the theme (`theme.ts`),
 * or are those of the library when no theme is passed to it.
 */
import type { EChartsCoreOption } from "echarts/core";
import type { ChartId } from "../charts";
import type { ChartContext } from "../context";
import type { SeriesRow } from "../data";
import { label } from "../i18n";

export interface LongOptions {
  /** The library's own downsampling. The main figure is measured without it. */
  sampling?: boolean;
}

function periods(rows: SeriesRow[]): string[] {
  return [...new Set(rows.map((row) => row.period))].map(String);
}

function seriesOf(rows: SeriesRow[], names: readonly string[]) {
  return [...new Set(rows.map((row) => row.series))].map((series) => ({
    name: label(names, series),
    data: rows.filter((row) => row.series === series).map((row) => row.value),
  }));
}

export function echartsOption(
  id: ChartId,
  context: ChartContext,
  long: LongOptions = {},
): EChartsCoreOption {
  const { data, messages, compact } = context;
  // On a narrow screen the legend takes two lines: the grid leaves it room by hand.
  const grid = { left: 8, right: 12, top: compact ? 56 : 40, bottom: 8, containLabel: true };
  const base = {
    animation: false,
    useUTC: true,
    aria: { enabled: true },
    grid,
  };
  const legend = { top: 0 };
  const axisTooltip = { trigger: "axis" };
  const itemTooltip = { trigger: "item" };
  const insideZoom = [{ type: "inside", filterMode: "none" }];
  const value = { type: "value" };

  const lines = (rows: SeriesRow[], extra: object) => ({
    ...base,
    legend,
    tooltip: axisTooltip,
    xAxis: { type: "category", boundaryGap: false, data: periods(rows) },
    yAxis: value,
    series: seriesOf(rows, messages.series).map((series) => ({
      type: "line",
      showSymbol: false,
      ...series,
      ...extra,
    })),
  });

  switch (id) {
    case "line":
      return { ...lines(data.line, {}), dataZoom: insideZoom };
    case "area":
      return lines(data.area, { stack: "total", areaStyle: {} });
    case "dark":
      return lines(data.dark, { smooth: true });
    case "grouped":
      return {
        ...base,
        legend,
        tooltip: { ...axisTooltip, axisPointer: { type: "shadow" } },
        xAxis: { type: "category", data: periods(data.grouped) },
        yAxis: value,
        series: seriesOf(data.grouped, messages.series).map((series) => ({
          type: "bar",
          ...series,
        })),
      };
    case "ranking":
      return {
        ...base,
        grid: { ...grid, top: 8, right: 40 },
        tooltip: itemTooltip,
        xAxis: value,
        yAxis: {
          type: "category",
          inverse: true,
          data: data.ranking.map((row) => label(messages.items, row.item)),
        },
        series: [
          {
            type: "bar",
            name: messages.fields.value,
            selectedMode: "single",
            select: { itemStyle: { borderWidth: 2 } },
            label: { show: true, position: "right", color: "inherit" },
            data: data.ranking.map((row) => row.value),
          },
        ],
      };
    case "combo":
      return {
        ...base,
        legend,
        tooltip: axisTooltip,
        xAxis: { type: "category", data: data.combo.map((row) => String(row.period)) },
        yAxis: [
          { type: "value", name: compact ? "" : messages.fields.volume },
          { type: "value", name: compact ? "" : messages.fields.rate, splitLine: { show: false } },
        ],
        series: [
          { type: "bar", name: messages.fields.volume, data: data.combo.map((row) => row.volume) },
          {
            type: "line",
            name: messages.fields.rate,
            yAxisIndex: 1,
            data: data.combo.map((row) => row.rate),
          },
        ],
      };
    case "donut":
      return {
        ...base,
        legend: { ...legend, top: "bottom" },
        tooltip: itemTooltip,
        series: [
          {
            type: "pie",
            radius: ["48%", "72%"],
            center: ["50%", compact ? "42%" : "46%"],
            selectedMode: "single",
            label: { show: !compact, formatter: "{d}%" },
            itemStyle: { borderWidth: 2 },
            data: data.donut.map((row) => ({
              name: label(messages.items, row.item),
              value: row.value,
            })),
          },
        ],
      };
    case "scatter":
      return {
        ...base,
        grid: { ...grid, left: 24, bottom: 24 },
        legend: { ...legend, left: "left", right: 70 },
        tooltip: itemTooltip,
        toolbox: { right: 8, feature: { brush: { type: ["rect", "clear"] } } },
        brush: { xAxisIndex: 0, yAxisIndex: 0, outOfBrush: { colorAlpha: 0.15 } },
        dataZoom: [
          { type: "inside", xAxisIndex: 0, filterMode: "none" },
          { type: "inside", yAxisIndex: 0, filterMode: "none" },
        ],
        xAxis: {
          type: "value",
          scale: true,
          name: messages.fields.x,
          nameLocation: "middle",
          nameGap: 24,
        },
        yAxis: {
          type: "value",
          scale: true,
          name: messages.fields.y,
          nameLocation: "middle",
          nameGap: 32,
        },
        series: [0, 1, 2].map((series) => ({
          type: "scatter",
          name: label(messages.series, series),
          symbolSize: 4,
          itemStyle: { opacity: 0.6 },
          data: data.scatter.filter((row) => row.series === series).map((row) => [row.x, row.y]),
        })),
      };
    case "heatmap":
      return {
        ...base,
        grid: { ...grid, top: 8, bottom: 48 },
        tooltip: itemTooltip,
        xAxis: { type: "category", data: Array.from({ length: 24 }, (_, hour) => String(hour)) },
        yAxis: { type: "category", inverse: true, data: messages.days },
        visualMap: {
          min: 0,
          max: Math.max(...data.heatmap.map((cell) => cell.value)),
          orient: "horizontal",
          left: "center",
          bottom: 0,
          calculable: false,
        },
        series: [
          {
            type: "heatmap",
            name: messages.fields.value,
            itemStyle: { borderWidth: 1 },
            data: data.heatmap.map((cell) => [cell.hour, cell.day, cell.value]),
          },
        ],
      };
    case "funnel":
      return {
        ...base,
        tooltip: itemTooltip,
        series: [
          {
            type: "funnel",
            name: messages.fields.stage,
            sort: "descending",
            left: "4%",
            width: compact ? "62%" : "70%",
            top: 8,
            bottom: 8,
            gap: 2,
            label: { show: true, position: "right", formatter: "{b}: {c}" },
            data: data.funnel.map((row) => ({
              name: label(messages.stages, row.item),
              value: row.value,
            })),
          },
        ],
      };
    case "sparkline":
      return {
        ...base,
        grid: { left: 2, right: 2, top: 4, bottom: 4 },
        tooltip: { ...axisTooltip, confine: true },
        xAxis: { type: "category", show: false, boundaryGap: false, data: periods(data.sparkline) },
        yAxis: { type: "value", show: false, scale: true },
        series: [
          {
            type: "line",
            name: messages.fields.value,
            showSymbol: false,
            areaStyle: { opacity: 0.18 },
            data: data.sparkline.map((row) => row.value),
          },
        ],
      };
    case "long":
      return {
        ...base,
        grid: { ...grid, top: 12 },
        tooltip: axisTooltip,
        dataZoom: insideZoom,
        xAxis: { type: "time" },
        yAxis: { type: "value", scale: true },
        series: [
          {
            type: "line",
            name: messages.fields.value,
            showSymbol: false,
            lineStyle: { width: 1 },
            ...(long.sampling ? { sampling: "lttb" } : {}),
            data: data.long.map((row) => [row.time, row.value]),
          },
        ],
      };
  }
}
