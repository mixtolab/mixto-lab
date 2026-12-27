/** La configuración de Vega-Lite armada solo con los tokens de gráficos. */
import type { Config } from "vega-lite";
import type { ChartTokens } from "../tokens";

export function vegaConfig(tokens: ChartTokens): Config {
  const text = { font: tokens.font };
  return {
    background: tokens.background,
    font: tokens.font,
    view: { stroke: "transparent" },
    axis: {
      domainColor: tokens.axis,
      tickColor: tokens.axis,
      gridColor: tokens.grid,
      labelColor: tokens.mutedText,
      titleColor: tokens.mutedText,
      labelFont: tokens.font,
      titleFont: tokens.font,
    },
    legend: {
      labelColor: tokens.text,
      titleColor: tokens.text,
      labelFont: tokens.font,
      titleFont: tokens.font,
      gradientStrokeColor: tokens.grid,
      symbolBaseFillColor: tokens.categorical[0] ?? tokens.text,
      unselectedOpacity: 0.35,
    },
    title: { color: tokens.text, subtitleColor: tokens.mutedText, ...text },
    header: { labelColor: tokens.text, titleColor: tokens.text },
    range: {
      category: tokens.categorical,
      heatmap: tokens.sequential,
      ramp: tokens.sequential,
    },
    mark: { color: tokens.categorical[0] ?? tokens.text },
    text: { fill: tokens.text, ...text },
    rule: { color: tokens.axis },
    bar: { cornerRadiusEnd: Math.min(tokens.radius, 4) },
    arc: { stroke: tokens.background },
    rect: { stroke: tokens.background },
    line: { strokeWidth: 2 },
    selection: { interval: { mark: { fill: tokens.focus, stroke: tokens.focus } } },
  };
}
