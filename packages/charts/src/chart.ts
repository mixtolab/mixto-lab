/**
 * A chart on screen. Whoever uses it gives it data and the active theme; it never sees the library.
 */
import type { ChartTheme } from "@mixto/core";
import { roundStackEnds } from "./bar-shape";
import { categoryLabels } from "./category-labels";
import { endLabels } from "./end-labels";
import { chartAfterFonts, type FontFaceLike } from "./fonts";
import { init, textWidth } from "./lib";
import { type ChartOption, drawableOption } from "./option";
import { type ChartPick, listenPicks } from "./pick";
import { sameOption, snapshot } from "./same-option";
import { chartStyle, declaredTones } from "./style";
import type { ChartValues } from "./value-format";

export type ChartLanguage = "es" | "en";

export interface ChartSettings {
  theme: ChartTheme;
  option: ChartOption;
  language: ChartLanguage;
  /** How numbers and dates are written: the workspace's format function. */
  values: ChartValues;
  /** False when the person asks for less motion: the chart is not animated. */
  motion: boolean;
  /**
   * Each click on a point with a declared row (`row`), or on a category of a chart with an axis
   * tooltip (`pick.ts`, ADR 0205). Without it, the chart does not listen to clicks.
   */
  onPick?: ((pick: ChartPick) => void) | undefined;
}

export interface ChartHandle {
  /**
   * Changes the data. It replaces the whole option: what does not come, goes. With the same option
   * as before it does nothing.
   */
  setOption(option: ChartOption): void;
  /** Redraws with another theme, with the same data and without reloading. */
  setTheme(theme: ChartTheme): void;
  /** Measures its box again. */
  resize(): void;
  dispose(): void;
}

/** The option as it is delivered to the library, with the tip of each stack of bars. */
function finished(settings: ChartSettings, option: ChartOption, theme: ChartTheme) {
  return roundStackEnds(
    drawableOption(option, settings.motion, settings.values, declaredTones(theme)),
  );
}

/**
 * The common part of `createChart` and of the drawing tests, which also need the library instance
 * to look at what was painted. It does not leave through `index.ts`.
 */
export function openChart(
  element: HTMLElement | null,
  settings: ChartSettings,
  surface: Parameters<typeof init>[2],
) {
  const locale = settings.language === "es" ? "ES" : "EN";
  // The option is checked first: one that cannot be drawn does not leave a half chart on the page.
  const option = finished(settings, settings.option, settings.theme);
  const chart = init(element, chartStyle(settings.theme), { ...surface, locale });
  chart.setOption(option);
  let drawn = settings.option;
  let shown = option;
  let { font } = settings.theme;
  let theme = settings.theme;
  const measured = (text: string) => textWidth(text, `${font.size}px ${font.family}`);
  /**
   * How many names fit on the axis depends on the width and the font: it is adjusted on drawing, on
   * measuring again and on changing theme (which is also when the font arrives).
   */
  const fitLabels = () => {
    // The room for the values at the end of the lines comes first: it narrows the plot.
    const ends = endLabels(shown, {
      width: chart.getWidth(),
      margin: theme.space,
      widthOf: measured,
    });
    if (ends) chart.setOption(ends);
    const labels = categoryLabels(shown, {
      positionOf: (index) => chart.convertToPixel({ xAxisIndex: 0 }, index),
      widthOf: measured,
    });
    if (labels) chart.setOption(labels);
  };
  fitLabels();
  if (settings.onPick) listenPicks(chart, () => drawn, settings.onPick);
  let current = snapshot(settings.option);
  const handle: ChartHandle = {
    setOption(next) {
      if (sameOption(current, next)) return;
      shown = finished(settings, next, theme);
      chart.setOption(shown, { notMerge: true });
      current = snapshot(next);
      drawn = next;
      fitLabels();
    },
    setTheme(next) {
      theme = next;
      chart.setTheme(chartStyle(theme));
      // The grays of a muted line and a target are part of the option, not of the library's theme.
      shown = finished(settings, drawn, theme);
      chart.setOption(shown, { notMerge: true });
      font = theme.font;
      fitLabels();
    },
    resize() {
      chart.resize();
      fitLabels();
    },
    dispose() {
      chart.dispose();
    },
  };
  return { chart, handle };
}

/** The font faces the page declares. */
function pageFaces() {
  const faces: FontFaceLike[] = [];
  document.fonts.forEach((face) => {
    faces.push(face);
  });
  return faces;
}

/**
 * A chart drawn on a canvas inside `element`, which has to have width and height. It is drawn when
 * the theme font is loaded (`fonts.ts`); the handle is delivered at once.
 */
export function createChart(element: HTMLElement, settings: ChartSettings): ChartHandle {
  return chartAfterFonts(
    settings,
    (ready) => openChart(element, ready, { renderer: "canvas" }).handle,
    pageFaces,
  );
}
