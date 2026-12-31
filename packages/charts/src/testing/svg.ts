/**
 * A chart of the layer as a vector drawing, in Node. It registers no chart type nor imports who does:
 * `on-demand-page.ts` looks at what is missing when only some are there.
 */
import { SVGRenderer } from "echarts/renderers";
import { use } from "../lib";
import type { openChart } from "../open";

use([SVGRenderer]);

export const SIZE = { width: 700, height: 460 };
export const SVG_SURFACE = { renderer: "svg", ssr: true, ...SIZE } as const;

export function svgOf(chart: ReturnType<typeof openChart>["chart"]): string {
  // The highlight is applied to the pieces on the next animation frame, and in Node there are no
  // frames: without this, no highlight reaches the drawing.
  chart.getZr().animation.trigger("frame", 16);
  chart.getZr().flush();
  return chart.renderToSVGString();
}
