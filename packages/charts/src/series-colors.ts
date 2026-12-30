/**
 * Two color handouts the library does on its own and a theme cannot correct (ADR 0194). Both stages
 * run after the library hands out the colors and before it builds the pieces, like that of the
 * lines (`line-highlight.ts`).
 *
 * - **Sankey.** The library paints each node with a mix of the palette colors according to its
 *   value: a color that is not in the theme. Here each node takes a color of the palette by its
 *   order, and the palette starts again when it runs out.
 * - **Series.** The library hands out a color per series name: two series with the same name came
 *   out with the same color, and the layer's legend, which paints by place, said something else.
 *   Here each series takes its color by its place, before the handout (`colorSeriesByPlace`).
 * - **Bars with their value inside.** The ink depends on the color the bar was given (`inkBars`).
 * - **Radar.** On highlighting a figure the library lightens its stroke, and the series cannot say
 *   which color it is left in because each figure has its own. Here each figure receives, for the
 *   highlight, the color the library assigned to it. That also holds for the symbols, if the option
 *   asks for them: without this stage their fill is lightened too.
 */

import { contrastRatio } from "@mixto/core";
import { CONTINUES, FOLLOWS, INKS, PLACE, UNPLACED, UNSPOKEN } from "./declared";

interface Visuals {
  setVisual(key: string, value: unknown): void;
}

interface Style {
  fill?: unknown;
  stroke?: unknown;
}

export interface ColorModels {
  eachSeriesByType(
    type: "sankey",
    each: (series: { get(key: "color"): unknown; getGraph(): { nodes: Visuals[] } }) => void,
  ): void;
  eachSeriesByType(
    type: "radar",
    each: (series: {
      getData(): {
        count(): number;
        getItemVisual(index: number, key: "style"): Style;
        getRawDataItem(index: number): unknown;
      };
    }) => void,
  ): void;
}

export function paintSankeyNodes(models: ColorModels): void {
  models.eachSeriesByType("sankey", (series) => {
    const palette = series.get("color");
    if (!Array.isArray(palette) || palette.length === 0) return;
    for (const [index, node] of series.getGraph().nodes.entries()) {
      const color: unknown = palette[index % palette.length];
      node.setVisual("color", color);
      node.setVisual("style", { fill: color });
    }
  });
}

/** `bindValues` delivers each radar figure as an object of its own: here it can be written. */
export function keepRadarColors(models: ColorModels): void {
  models.eachSeriesByType("radar", (series) => {
    const data = series.getData();
    for (let index = 0; index < data.count(); index += 1) {
      const item = data.getRawDataItem(index);
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const style = data.getItemVisual(index, "style");
      const color = style.stroke ?? style.fill;
      const own = item as { emphasis?: { lineStyle?: object; areaStyle?: object } };
      own.emphasis = {
        ...own.emphasis,
        lineStyle: { ...own.emphasis?.lineStyle, color },
        areaStyle: { ...own.emphasis?.areaStyle, color },
      };
    }
  });
}

/** What is used of a series of bars that writes inside them. */
export interface InkModels {
  eachSeriesByType(
    type: "bar",
    each: (series: {
      option: { label?: object; emphasis?: { label?: object } };
      get(key: typeof INKS): unknown;
      getData(): { getVisual(key: "style"): { fill?: unknown } | undefined };
    }) => void,
  ): void;
}

/** What is written inside a bar goes in the ink of the theme that reads best over its color. */
export function inkBars(models: InkModels): void {
  models.eachSeriesByType("bar", (series) => {
    const inks = series.get(INKS);
    const fill = series.getData().getVisual("style")?.fill;
    if (!Array.isArray(inks) || typeof fill !== "string") return;
    const [color] = (inks as string[]).sort(
      (a, b) => (contrastRatio(b, fill) ?? 0) - (contrastRatio(a, fill) ?? 0),
    );
    const { option } = series;
    option.label = { ...option.label, color };
    option.emphasis = { ...option.emphasis, label: { ...option.emphasis?.label, color } };
  });
}

/** What is used of each series for the handout by place. */
interface PaletteSeries {
  name: string;
  get(
    key:
      | typeof CONTINUES
      | typeof FOLLOWS
      | typeof PLACE
      | typeof UNPLACED
      | typeof UNSPOKEN
      | "color",
  ): unknown;
  getColorFromPalette(name: string, scope: unknown, count?: number): unknown;
}

export interface PaletteModels {
  /** All the series, also those the legend turns off (`eachSeries` skips them). */
  eachRawSeries(each: (series: PaletteSeries) => void): void;
}

/** Which color of the palette each series takes in this drawing. */
const placeOf = new WeakMap<PaletteSeries, number>();

/**
 * Each series takes the color of the palette of its place, not that of its name: the one it asks
 * for (`PLACE`, `declared.ts`) or, without one, the one that follows from how many series go
 * before. The gray ones count too: the legend of a widget paints by place, and a line that turns
 * gray does not change the color of the others (ADR 0329). A projection takes that of the series it
 * continues: the earlier one with its same name (`CONTINUES`); a comparison one, that of the series
 * right before (`FOLLOWS`); what only holds up other bars (`spacer`) or only writes the total of a
 * stack (`stackTotal`) has no place.
 *
 * It runs before the library's handout, which gives a color to whoever asks first and asks for the
 * color of each series without a scope (`scope`); that of each data item carries that of its series
 * and still goes by name. The series is the same between one redraw and another: it is wrapped only
 * once, and its place is calculated on each drawing. It walks all the series, also the turned off
 * ones, because the library asks for the color of all of them.
 */
export function colorSeriesByPlace(models: PaletteModels): void {
  const earlier: Array<{ name: string; place: number }> = [];
  let next = 0;
  models.eachRawSeries((series) => {
    if (series.get(UNSPOKEN) === true || series.get(UNPLACED) === true) return;
    const continued =
      series.get(CONTINUES) === true
        ? earlier.findLast((one) => one.name === series.name)?.place
        : series.get(FOLLOWS) === true
          ? earlier.at(-1)?.place
          : undefined;
    let place = continued;
    if (place === undefined) {
      const asked = series.get(PLACE);
      place = typeof asked === "number" ? asked : next;
      earlier.push({ name: series.name, place });
      next += 1;
    }
    const wrapped = placeOf.has(series);
    placeOf.set(series, place);
    if (wrapped) return;
    const original = series.getColorFromPalette;
    series.getColorFromPalette = function (name, scope, count) {
      const own = placeOf.get(this);
      const palette = this.get("color");
      if ((scope === null || scope === undefined) && own !== undefined && Array.isArray(palette)) {
        const color: unknown = palette[own % palette.length];
        if (color !== undefined) return color;
      }
      return original.call(this, name, scope, count);
    };
  });
}
