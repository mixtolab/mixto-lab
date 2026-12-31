/** Every module of `modules.ts` at once, for who draws without waiting: the drawing tests. */
import { install as barModule } from "echarts/lib/chart/bar/install.js";
import { install as boxplotModule } from "echarts/lib/chart/boxplot/install.js";
import { install as funnelModule } from "echarts/lib/chart/funnel/install.js";
import { install as heatmapModule } from "echarts/lib/chart/heatmap/install.js";
import { install as lineModule } from "echarts/lib/chart/line/install.js";
import { install as pieModule } from "echarts/lib/chart/pie/install.js";
import { install as radarModule } from "echarts/lib/chart/radar/install.js";
import { install as sankeyModule } from "echarts/lib/chart/sankey/install.js";
import { install as scatterModule } from "echarts/lib/chart/scatter/install.js";
import { install as treeModule } from "echarts/lib/chart/tree/install.js";
import { install as treemapModule } from "echarts/lib/chart/treemap/install.js";
import { install as dataZoomModule } from "echarts/lib/component/dataZoom/installDataZoomInside.js";
import { install as legendModule } from "echarts/lib/component/legend/installLegendPlain.js";
import { install as markAreaModule } from "echarts/lib/component/marker/installMarkArea.js";
import { install as markLineModule } from "echarts/lib/component/marker/installMarkLine.js";
import { install as markPointModule } from "echarts/lib/component/marker/installMarkPoint.js";
import { install as radarAxesModule } from "echarts/lib/component/radar/install.js";
import { install as visualMapModule } from "echarts/lib/component/visualMap/installVisualMapContinuous.js";
import { type ChartModule, MODULES, registerModule } from "./modules";

const ALL = {
  bar: barModule,
  boxplot: boxplotModule,
  funnel: funnelModule,
  heatmap: heatmapModule,
  line: lineModule,
  pie: pieModule,
  radar: radarModule,
  sankey: sankeyModule,
  scatter: scatterModule,
  tree: treeModule,
  treemap: treemapModule,
  dataZoom: dataZoomModule,
  legend: legendModule,
  markArea: markAreaModule,
  markLine: markLineModule,
  markPoint: markPointModule,
  radarAxes: radarAxesModule,
  visualMap: visualMapModule,
} satisfies Record<ChartModule, unknown>;

export function registerAllModules(): void {
  for (const module of Object.keys(MODULES) as ChartModule[]) registerModule(module, ALL[module]);
}
