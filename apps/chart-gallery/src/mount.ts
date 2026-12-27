import type { ChartId, Library, Renderer } from "./charts";
import type { ChartContext, Mounted } from "./context";
import { type EChartsExtras, mountECharts } from "./echarts/mount";
import { mountVega, type VegaExtras } from "./vega/mount";

export type Extras = EChartsExtras & VegaExtras;

export function mountChart(
  library: Library,
  element: HTMLElement,
  id: ChartId,
  context: ChartContext,
  renderer: Renderer,
  extras: Extras = {},
): Promise<Mounted> {
  return library === "echarts"
    ? mountECharts(element, id, context, renderer, extras)
    : mountVega(element, id, context, renderer, extras);
}
