/** Los doce gráficos de la prueba, en el orden del documento de la fase. */
export const CHART_IDS = [
  "line",
  "area",
  "grouped",
  "ranking",
  "combo",
  "donut",
  "scatter",
  "heatmap",
  "funnel",
  "sparkline",
  "long",
  "dark",
] as const;

export type ChartId = (typeof CHART_IDS)[number];

export const LIBRARIES = ["echarts", "vega"] as const;
export type Library = (typeof LIBRARIES)[number];

/** Nombres propios: no se traducen. */
export const LIBRARY_NAMES: Record<Library, string> = { echarts: "ECharts", vega: "Vega-Lite" };

export const RENDERERS = ["canvas", "svg"] as const;
export type Renderer = (typeof RENDERERS)[number];

export function isChartId(value: unknown): value is ChartId {
  return typeof value === "string" && (CHART_IDS as readonly string[]).includes(value);
}

export function isLibrary(value: unknown): value is Library {
  return typeof value === "string" && (LIBRARIES as readonly string[]).includes(value);
}

/** El gráfico 12 se dibuja siempre con la variante oscura del tema. */
export function modeFor(chart: ChartId, mode: "light" | "dark"): "light" | "dark" {
  return chart === "dark" ? "dark" : mode;
}
