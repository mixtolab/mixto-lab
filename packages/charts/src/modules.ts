/**
 * The parts of the library only some charts use, loaded when an option asks for one (ADR 0350). A
 * page with one line chart does not download the sankey, the tree or the radar. A new module brings
 * default colors of its own, so it goes in with its case in `drawn.test.ts`.
 *
 * Each one is imported by its own path: through `echarts/charts` a bundler would put them all in the
 * same file.
 */
import { use } from "echarts/core";
import { addedInView } from "./in-view";
import type { ChartOption, ChartSeriesType } from "./option";

type Install = Parameters<typeof use>[0];

export const MODULES = {
  bar: () => import("echarts/lib/chart/bar/install.js"),
  boxplot: () => import("echarts/lib/chart/boxplot/install.js"),
  funnel: () => import("echarts/lib/chart/funnel/install.js"),
  heatmap: () => import("echarts/lib/chart/heatmap/install.js"),
  line: () => import("echarts/lib/chart/line/install.js"),
  pie: () => import("echarts/lib/chart/pie/install.js"),
  radar: () => import("echarts/lib/chart/radar/install.js"),
  sankey: () => import("echarts/lib/chart/sankey/install.js"),
  scatter: () => import("echarts/lib/chart/scatter/install.js"),
  tree: () => import("echarts/lib/chart/tree/install.js"),
  treemap: () => import("echarts/lib/chart/treemap/install.js"),
  dataZoom: () => import("echarts/lib/component/dataZoom/installDataZoomInside.js"),
  legend: () => import("echarts/lib/component/legend/installLegendPlain.js"),
  markArea: () => import("echarts/lib/component/marker/installMarkArea.js"),
  markLine: () => import("echarts/lib/component/marker/installMarkLine.js"),
  markPoint: () => import("echarts/lib/component/marker/installMarkPoint.js"),
  radarAxes: () => import("echarts/lib/component/radar/install.js"),
  visualMap: () => import("echarts/lib/component/visualMap/installVisualMapContinuous.js"),
} satisfies Record<ChartSeriesType, unknown> & Record<string, () => Promise<{ install: unknown }>>;

export type ChartModule = keyof typeof MODULES;

/** The pieces an option brings by name at its top. */
const PARTS = [
  ["dataZoom", "dataZoom"],
  ["legend", "legend"],
  ["radar", "radarAxes"],
  ["visualMap", "visualMap"],
] as const;
const MARKS = ["markArea", "markLine", "markPoint"] as const;

/** The modules drawing `option` takes, in the order of `MODULES`. */
export function modulesOf(option: ChartOption): ChartModule[] {
  const needed = new Set<ChartModule>();
  for (const [key, module] of PARTS) if (option[key] !== undefined) needed.add(module);
  // Those the layer adds on its own are drawn with a type too.
  for (const { type } of addedInView(option)) needed.add(type as ChartSeriesType);
  for (const series of option.series) {
    needed.add(series.type);
    for (const mark of MARKS) if (series[mark] !== undefined) needed.add(mark);
  }
  // A radar series with its axes left to the library still needs them.
  if (needed.has("radar")) needed.add("radarAxes");
  return (Object.keys(MODULES) as ChartModule[]).filter((module) => needed.has(module));
}

const registered = new Set<ChartModule>();

/** Those registered so far. A chart only knows the ones there were when it was created. */
export const registeredModules = (): ReadonlySet<ChartModule> => new Set(registered);

export function registerModule(module: ChartModule, install: Install): void {
  if (registered.has(module)) return;
  use(install);
  registered.add(module);
}

/** Loads and registers what is missing of `modules`, in the order they are given. */
export async function loadModules(modules: readonly ChartModule[]): Promise<void> {
  const loaded = await Promise.all(
    modules.map(async (module) => [module, (await MODULES[module]()).install] as const),
  );
  for (const [module, install] of loaded) registerModule(module, install as Install);
}
