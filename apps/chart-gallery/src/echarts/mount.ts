import type { Renderer } from "../charts";
import type { ChartContext, Mounted } from "../context";
import { init } from "./lib";
import type { LongOptions } from "./options";
import { echartsOption } from "./options";
import { echartsTheme } from "./theme";

export interface EChartsExtras extends LongOptions {
  /**
   * The tooltip as HTML, the library's factory one. The gallery does not use it: it writes `style`
   * attributes that the app content policy blocks, and it is left without format.
   */
  htmlTooltip?: boolean;
}

export async function mountECharts(
  element: HTMLElement,
  id: Parameters<typeof echartsOption>[0],
  context: ChartContext,
  renderer: Renderer,
  extras: EChartsExtras = {},
) {
  const theme = context.tokens ? echartsTheme(context.tokens) : undefined;
  const chart = init(element, theme, {
    renderer,
    locale: context.language === "es" ? "ES" : "EN",
  });
  const option = echartsOption(id, context, extras);
  if (!extras.htmlTooltip) {
    Object.assign(option, {
      tooltip: { ...(option.tooltip as object), renderMode: "richText" },
    });
  }
  const finished = new Promise<void>((resolve) => {
    const done = () => {
      chart.off("finished", done);
      resolve();
    };
    chart.on("finished", done);
  });
  chart.setOption(option);
  await finished;

  const observer = new ResizeObserver(() => chart.resize());
  observer.observe(element);

  const mounted: Mounted & { chart: typeof chart } = {
    chart,
    async toPNG() {
      if (renderer === "canvas") return chart.getDataURL({ type: "png", pixelRatio: 2 });
      // With vector drawing the library only delivers SVG: the PNG comes from another canvas.
      const copy = document.createElement("div");
      copy.style.cssText = `position:absolute;left:-10000px;width:${chart.getWidth()}px;height:${chart.getHeight()}px`;
      document.body.append(copy);
      const other = init(copy, theme, { renderer: "canvas" });
      other.setOption(echartsOption(id, context, extras));
      const url = other.getDataURL({ type: "png", pixelRatio: 2 });
      other.dispose();
      copy.remove();
      return url;
    },
    async toSVG() {
      if (renderer === "svg") return chart.getDataURL({ type: "svg" });
      const copy = document.createElement("div");
      const other = init(copy, theme, {
        renderer: "svg",
        width: chart.getWidth(),
        height: chart.getHeight(),
      });
      other.setOption(echartsOption(id, context, extras));
      const url = other.getDataURL({ type: "svg" });
      other.dispose();
      return url;
    },
    destroy() {
      observer.disconnect();
      chart.dispose();
    },
  };
  return mounted;
}
