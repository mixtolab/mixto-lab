/**
 * Dibuja un gráfico de la capa en Node, como dibujo vectorial, y junta lo pintado: en reposo,
 * con cada serie y cada dato resaltados, con el aviso abierto y con el cursor encima de todo lo
 * que le responde.
 */
import type { ChartTheme } from "@mixto/core";
import { SVGRenderer } from "echarts/renderers";
import { vi } from "vitest";
import { openChart } from "../chart";
import { env, init, use } from "../lib";
import type { ChartOption } from "../option";
import type { ChartValues } from "../value-format";
import { MARKED } from "./marked-values";

use([SVGRenderer]);

const SIZE = { width: 700, height: 460 };
export const SVG_SURFACE = { renderer: "svg", ssr: true, ...SIZE } as const;

/**
 * En Node la librería no arma el aviso. Se le dice que no está en Node y que tiene una caja: el
 * aviso `richText` se dibuja entero con las piezas del gráfico, sin tocar ningún DOM.
 */
export function withTooltip(): () => void {
  const probe = init(null, undefined, SVG_SURFACE);
  const box = vi.spyOn(Object.getPrototypeOf(probe), "getDom").mockReturnValue({} as never);
  probe.dispose();
  const node = env.node;
  env.node = false;
  return () => {
    env.node = node;
    box.mockRestore();
  };
}

type Chart = ReturnType<typeof openChart>["chart"];

export function svgOf(chart: Chart): string {
  // El resaltado se aplica a las piezas en el cuadro siguiente de la animación, y en Node no hay
  // cuadros: sin esto, ningún resaltado llega al dibujo.
  chart.getZr().animation.trigger("frame", 16);
  chart.getZr().flush();
  return chart.renderToSVGString();
}

interface Pointer {
  dispatch(name: string, event: object): void;
}

/** El cursor en el centro de cada pieza que responde a él. */
function pointerTargets(chart: Chart): Array<{ zrX: number; zrY: number }> {
  const seen = new Set<string>();
  for (const element of chart.getZr().storage.getDisplayList(true)) {
    if (element.silent || element.invisible) continue;
    const rect = element.getBoundingRect().clone();
    if (element.transform) rect.applyTransform(element.transform);
    const x = Math.round(rect.x + rect.width / 2);
    const y = Math.round(rect.y + rect.height / 2);
    if (x >= 0 && y >= 0 && x <= SIZE.width && y <= SIZE.height) seen.add(`${x},${y}`);
  }
  return [...seen].map((point) => {
    const [zrX = 0, zrY = 0] = point.split(",").map(Number);
    return { zrX, zrY };
  });
}

export interface Frames {
  rest: string;
  /** Una por cada serie y cada dato resaltados. */
  highlighted: string[];
  /** Una por cada dato con su aviso abierto. */
  tooltip: string[];
  /** Una por cada dato elegido, que además está resaltado. */
  selected: string[];
  /** Una por cada punto donde se puso el cursor. */
  hovered: string[];
}

export function drawFrames(
  theme: ChartTheme,
  option: ChartOption,
  values: ChartValues = MARKED,
): Frames {
  const settings = { theme, option, values, language: "es", motion: false } as const;
  const { chart } = openChart(null, settings, SVG_SURFACE);
  const frames: Frames = {
    rest: svgOf(chart),
    highlighted: [],
    tooltip: [],
    selected: [],
    hovered: [],
  };
  for (const [seriesIndex, series] of option.series.entries()) {
    const length = Array.isArray(series.data) ? series.data.length : 0;
    chart.dispatchAction({ type: "highlight", seriesIndex });
    frames.highlighted.push(svgOf(chart));
    chart.dispatchAction({ type: "downplay", seriesIndex });
    for (let dataIndex = 0; dataIndex < length; dataIndex += 1) {
      chart.dispatchAction({ type: "highlight", seriesIndex, dataIndex });
      chart.dispatchAction({ type: "showTip", seriesIndex, dataIndex });
      frames.tooltip.push(svgOf(chart));
      // Elegido: solo cambia algo en una serie que admite elegir.
      chart.dispatchAction({ type: "select", seriesIndex, dataIndex });
      frames.selected.push(svgOf(chart));
      chart.dispatchAction({ type: "unselect", seriesIndex, dataIndex });
      chart.dispatchAction({ type: "downplay", seriesIndex, dataIndex });
      chart.dispatchAction({ type: "hideTip" });
    }
  }
  const pointer = chart.getZr().handler as unknown as Pointer;
  for (const point of pointerTargets(chart)) {
    pointer.dispatch("mousemove", { ...point, preventDefault() {}, stopPropagation() {} });
    frames.hovered.push(svgOf(chart));
  }
  chart.dispose();
  return frames;
}

/** El dibujo sin lo que la librería numera de nuevo cada vez: dos iguales se ven iguales. */
export function picture(svg: string): string {
  return svg.replace(/<style\b[\s\S]*?<\/style>/g, "").replace(/ class="[^"]*"|zr\d+-[\w-]+/g, "");
}

/** `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` o `rgba()` como `r,g,b`; nulo si no se ve. */
export function rgbOf(color: string): string | null {
  if (color === "none" || color === "transparent") return null;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    if (full.slice(6) === "00") return null;
    return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16)).join(",");
  }
  const parts = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(color);
  if (!parts) return color;
  return parts[4] === "0" ? null : `${parts[1]},${parts[2]},${parts[3]}`;
}

export interface Painted {
  colors: Set<string>;
  /** Los pasos de un degradado: la librería mezcla entre los colores que recibe. */
  stops: Set<string>;
  families: Set<string>;
  sizes: Set<string>;
}

const COLOR_ATTRIBUTES = [
  ["fill", "fill-opacity"],
  ["stroke", "stroke-opacity"],
  ["flood-color", "flood-opacity"],
] as const;

/** Una recta horizontal sola: no tiene área, así que su relleno no pinta nada. */
const FLAT_PATH = /^M\S+ (\S+)L\S+ \1$/;

export function painted(svg: string): Painted {
  const found: Painted = {
    colors: new Set(),
    stops: new Set(),
    families: new Set(),
    sizes: new Set(),
  };
  // Los recortes no se pintan; las reglas `:hover` son del dibujo sin navegador: aquí el cursor
  // encima se prueba de verdad.
  const visible = svg.replace(/<(clipPath|style)\b[\s\S]*?<\/\1\s*>/g, "");
  for (const [, tag = ""] of visible.matchAll(/<([a-zA-Z][^>]*)>/g)) {
    const attributes = new Map(
      [...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, name = "", value = ""]) => [name, value]),
    );
    if (attributes.get("opacity") === "0") continue;
    for (const [name, opacity] of COLOR_ATTRIBUTES) {
      const value = attributes.get(name);
      if (value === undefined || value.startsWith("url(")) continue;
      if (attributes.get(opacity) === "0") continue;
      if (name === "stroke" && attributes.get("stroke-width") === "0") continue;
      if (name === "fill" && FLAT_PATH.test(attributes.get("d") ?? "")) continue;
      const rgb = rgbOf(value);
      if (rgb !== null) found.colors.add(rgb);
    }
    const stop = attributes.get("stop-color");
    const stopRgb = stop === undefined ? null : rgbOf(stop);
    if (stopRgb !== null) found.stops.add(stopRgb);
    const style = attributes.get("style") ?? "";
    for (const [, name, value = ""] of style.matchAll(/(font[\w-]*):([^;]+)/g)) {
      if (name === "font-family") found.families.add(value.trim());
      if (name === "font-size") found.sizes.add(value.trim());
      if (name === "font") {
        const short = /([\d.]+px)\s+(.+)$/.exec(value.trim());
        found.sizes.add(short?.[1] ?? value);
        found.families.add(short?.[2] ?? value);
      }
    }
  }
  return found;
}
