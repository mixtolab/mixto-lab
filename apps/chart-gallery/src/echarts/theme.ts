/** El tema de ECharts armado solo con los tokens de gráficos. Las opciones no llevan colores. */
import type { ChartTokens } from "../tokens";

export function echartsTheme(tokens: ChartTokens) {
  const text = { color: tokens.text, fontFamily: tokens.font };
  const muted = { color: tokens.mutedText, fontFamily: tokens.font };
  const axis = {
    axisLine: { lineStyle: { color: tokens.axis } },
    axisTick: { lineStyle: { color: tokens.axis } },
    axisLabel: { color: tokens.mutedText },
    nameTextStyle: muted,
    splitLine: { lineStyle: { color: tokens.grid } },
    splitArea: { areaStyle: { color: [tokens.background, tokens.surface] } },
    minorSplitLine: { lineStyle: { color: tokens.grid } },
  };
  return {
    darkMode: false,
    color: tokens.categorical,
    backgroundColor: tokens.background,
    textStyle: text,
    title: { textStyle: text, subtextStyle: muted },
    legend: {
      textStyle: text,
      inactiveColor: tokens.grid,
      inactiveBorderColor: tokens.grid,
      pageTextStyle: muted,
      pageIconColor: tokens.mutedText,
      pageIconInactiveColor: tokens.grid,
    },
    tooltip: {
      // La sombra de fábrica es negra y fija; el tema no trae sombras, así que el aviso va sin ella.
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      backgroundColor: tokens.tooltipBackground,
      borderColor: tokens.tooltipBorder,
      textStyle: { color: tokens.tooltipText, fontFamily: tokens.font },
      axisPointer: {
        lineStyle: { color: tokens.axis },
        crossStyle: { color: tokens.axis },
        shadowStyle: { color: tokens.grid, opacity: 0.35 },
        label: { color: tokens.tooltipText, backgroundColor: tokens.tooltipBackground },
      },
    },
    categoryAxis: axis,
    valueAxis: axis,
    timeAxis: axis,
    logAxis: axis,
    visualMap: {
      color: [...tokens.sequential].reverse(),
      textStyle: muted,
      inactiveColor: tokens.grid,
      outOfRange: { color: [tokens.grid] },
    },
    toolbox: {
      iconStyle: { borderColor: tokens.mutedText },
      emphasis: { iconStyle: { borderColor: tokens.focus, textFill: tokens.text } },
    },
    brush: { brushStyle: { color: "transparent", borderColor: tokens.focus } },
    // El símbolo de fábrica es un círculo hueco con relleno blanco fijo: se pide uno lleno.
    line: { lineStyle: { width: 2 }, symbol: "circle" },
    bar: { itemStyle: { borderRadius: Math.min(tokens.radius, 4) } },
    pie: { itemStyle: { borderColor: tokens.background }, label: { color: tokens.text } },
    funnel: {
      itemStyle: { borderColor: tokens.background },
      label: { color: tokens.text },
      labelLine: { lineStyle: { color: tokens.axis } },
    },
    heatmap: {
      itemStyle: { borderColor: tokens.background },
      emphasis: { itemStyle: { borderColor: tokens.text } },
    },
  };
}
