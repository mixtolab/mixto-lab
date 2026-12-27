import type { ChartId, Renderer } from "../charts";
import type { ChartContext, Mounted } from "../context";
import { vegaConfig } from "./config";
import { compile, expressionInterpreter, Handler, parse, View, Warn } from "./lib";
import { type VegaLongOptions, vegaSpec } from "./specs";

export interface VegaExtras extends VegaLongOptions {
  /** Sin intérprete: Vega compila sus expresiones con `Function`. */
  compiledExpressions?: boolean;
}

/**
 * El aviso cuelga del cuerpo de la página, fuera del gráfico: sus colores se le ponen con los
 * tokens del gráfico que lo abrió, que en el de tema oscuro no son los de la página.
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

  // El ancho "container" solo se recalcula con el tamaño de la ventana.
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
