/**
 * Draws a chart of the layer in Node, as a vector drawing, and gathers what was painted: at rest,
 * with each series and each datum highlighted, with the tooltip open and with the cursor over all
 * that responds to it.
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
 * In Node the library does not build the tooltip. It is told it is not in Node and that it has a
 * box: the `richText` tooltip is drawn whole with the chart pieces, without touching any DOM.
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
  // The highlight is applied to the pieces on the next animation frame, and in Node there are no
  // frames: without this, no highlight reaches the drawing.
  chart.getZr().animation.trigger("frame", 16);
  chart.getZr().flush();
  return chart.renderToSVGString();
}

interface Pointer {
  dispatch(name: string, event: object): void;
}

/** The cursor at the center of each piece that responds to it. */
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
  /** One per each highlighted series and datum. */
  highlighted: string[];
  /** One per each datum with its tooltip open. */
  tooltip: string[];
  /** One per each chosen datum, which is also highlighted. */
  selected: string[];
  /** One per each point where the cursor was put. */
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
      // Chosen: it only changes something in a series that admits choosing.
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

/** The drawing without what the library numbers anew each time: two equal ones look equal. */
export function picture(svg: string): string {
  return svg.replace(/<style\b[\s\S]*?<\/style>/g, "").replace(/ class="[^"]*"|zr\d+-[\w-]+/g, "");
}

/** `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` or `rgba()` as `r,g,b`; null if not seen. */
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
  /** The steps of a gradient: the library mixes between the colors it receives. */
  stops: Set<string>;
  families: Set<string>;
  sizes: Set<string>;
}

const COLOR_ATTRIBUTES = [
  ["fill", "fill-opacity"],
  ["stroke", "stroke-opacity"],
  ["flood-color", "flood-opacity"],
] as const;

/** A lone horizontal line: it has no area, so its fill paints nothing. */
const FLAT_PATH = /^M\S+ (\S+)L\S+ \1$/;

export function painted(svg: string): Painted {
  const found: Painted = {
    colors: new Set(),
    stops: new Set(),
    families: new Set(),
    sizes: new Set(),
  };
  // Clips are not painted; the `:hover` rules belong to the drawing without a browser: here the
  // cursor over it is really tested.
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
