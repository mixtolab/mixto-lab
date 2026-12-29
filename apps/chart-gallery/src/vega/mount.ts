import type { ChartId, Renderer } from "../charts";
import type { ChartContext, Mounted } from "../context";
import { vegaConfig } from "./config";
import { compile, expressionInterpreter, Handler, parse, View, Warn } from "./lib";
import { type VegaLongOptions, vegaSpec } from "./specs";

export interface VegaExtras extends VegaLongOptions {
  /** Without interpreter: Vega compiles its expressions with `Function`. */
  compiledExpressions?: boolean;
}

/**
 * The tooltip hangs from the page body, outside the chart: its colors are put on it with the tokens
 * of the chart that opened it, which in the dark theme one are not those of the page.
 */
function paintTooltip({ tokens }: ChartContext) {
  const style = document.getElementById("vg-tooltip-element")?.style;
  if (!style || !tokens) return;
  style.setProperty("--g-tooltip-background", tokens.tooltipBackground);
  style.setProperty("--g-tooltip-text", tokens.tooltipText);
  style.setProperty("--g-tooltip-border", tokens.tooltipBorder);
}

export async function mountVega(
  element: HTMLElement,
  id: ChartId,
  context: ChartContext,
  renderer: Renderer,
  extras: VegaExtras = {},
) {
  const config = context.tokens ? vegaConfig(context.tokens) : undefined;
  const compiled = compile(vegaSpec(id, context, extras), config ? { config } : {}).spec;
  const interpreted = !extras.compiledExpressions;
  const runtime = parse(compiled, undefined, { ast: interpreted });
  const tooltip = new Handler({ disableDefaultStyle: true });
  const view = new View(runtime, {
    ...(interpreted ? { expr: expressionInterpreter } : {}),
    renderer,
    container: element,
    hover: true,
    logLevel: Warn,
  }).tooltip((...event) => {
    tooltip.call(...event);
    paintTooltip(context);
  });
  await view.runAsync();

  // The "container" width is only recalculated with the window size.
  let width = element.clientWidth;
  const observer = new ResizeObserver(() => {
    if (element.clientWidth === width) return;
    width = element.clientWidth;
    window.dispatchEvent(new Event("resize"));
  });
  observer.observe(element);

  const mounted: Mounted & { view: typeof view } = {
    view,
    toPNG: () => view.toImageURL("png", 2),
    async toSVG() {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(await view.toSVG())}`;
    },
    destroy() {
      observer.disconnect();
      view.finalize();
      document.getElementById("vg-tooltip-element")?.remove();
    },
  };
  return mounted;
}
