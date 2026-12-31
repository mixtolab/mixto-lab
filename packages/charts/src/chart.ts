/**
 * A chart on screen. Whoever uses it gives it data and the active theme; it never sees the library.
 */
import type { ChartTheme } from "@mixto/core";
import { roundStackEnds } from "./bar-shape";
import { categoryLabels } from "./category-labels";
import { toHex } from "./color";
import type { PlotColumns } from "./columns";
import { type EndLabels, endLabels } from "./end-labels";
import { chartAfterFonts, type FontFaceLike } from "./fonts";
import { type ColumnsChart, levelEnds } from "./level-ends";
import { drawingOf, init, textWidth } from "./lib";
import { bringPoints, type LineTipModels, leadLines, lineTips } from "./line-tip";
import { type PlotEdges, type PlotMargins, plotEdges } from "./margins";
import { type ChartOption, type DrawMotion, drawableOption } from "./option";
import { type ChartPick, listenPicks } from "./pick";
import { type ChartPoint, listenPoints, pointAt } from "./point";
import { sameOption, snapshot } from "./same-option";
import { chartStyle, declaredTones, inkOf } from "./style";
import { type Unfolding, type UnfoldModels, unfold } from "./unfold";
import type { ChartValues } from "./value-format";

export type ChartLanguage = "es" | "en";

export interface ChartSettings {
  theme: ChartTheme;
  option: ChartOption;
  language: ChartLanguage;
  /** How numbers and dates are written: the workspace's format function. */
  values: ChartValues;
  /**
   * False when the person asks for less motion: the chart is not animated. With a pace, its first
   * drawing follows it and a point leads each line (ADR 0302).
   */
  motion: boolean | DrawMotion;
  /**
   * Each click on a point with a declared row (`row`), or on a category of a chart with an axis
   * tooltip (`pick.ts`, ADR 0205). Without it, the chart does not listen to clicks.
   */
  onPick?: ((pick: ChartPick) => void) | undefined;
  /** Each time another column is pointed at; `null` when none is (`point.ts`). */
  onPoint?: ((point: ChartPoint | null) => void) | undefined;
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
  /** Points at a category as the cursor would; `null` stops pointing. */
  point(index: number | null): void;
  dispose(): void;
}

/** What is set on a drawn chart once its size is known. */
type PlotRoom = { readonly grid: Partial<PlotEdges>; readonly series?: EndLabels["series"] };

/** The same room, still without writing anything in it. */
const withoutEnds = ({ grid, series = [] }: PlotRoom): PlotRoom => ({
  grid,
  series: series.map(({ endLabel }) =>
    endLabel === undefined ? {} : { endLabel: { ...endLabel, show: false } },
  ),
});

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
  let drawn = settings.option;
  let shown = option;
  let { font } = settings.theme;
  let theme = settings.theme;
  /** The lines are still being drawn: a point goes at their tip, without its value beside it. */
  let leading = typeof settings.motion === "object";
  let clearTips: (() => void) | null = null;
  /** The parts that are still opening: bars, a ring, the cells of a heat map. */
  let unfolding: Unfolding | null = null;
  // The library hands its model to its own extensions, but not in its types.
  const models = () =>
    (chart as unknown as { getModel(): LineTipModels & UnfoldModels }).getModel();
  const measured = (text: string) => textWidth(text, `${font.size}px ${font.family}`);
  const ends = levelEnds(chart as unknown as ColumnsChart, drawingOf(chart));
  /** The ends of the lines go with them, frame by frame (`level-ends.ts`). */
  const syncEnds = () =>
    ends.sync((drawn.columns as PlotColumns | undefined) ?? null, {
      font,
      ink: inkOf(theme),
      ground: declaredTones(theme).ground,
      quiet: declaredTones(theme).guide,
      rule: toHex(theme.axis),
      widthOf: measured,
    });
  let following = false;
  const keepEnds = () => {
    if (!following && drawn.columns !== undefined) {
      following = true;
      chart.on("rendered", syncEnds);
    }
    syncEnds();
  };
  /** The room of the values at the end of the lines, and the margins somebody asked for. */
  const roomForPlot = (): PlotRoom | null => {
    const width = chart.getWidth();
    const margins = drawn.margins as PlotMargins | undefined;
    if (!margins) return endLabels(shown, { width, margin: theme.space, widthOf: measured });
    const columns = drawn.columns as PlotColumns | undefined;
    const box = { width, height: chart.getHeight() };
    const grid = plotEdges(margins, columns, theme.space, box);
    // What is at the edge of the box is not of the drawing: the values fit in what is left.
    const margin = margins.right === null && !columns ? theme.space : 0;
    const outside = grid.right - margin;
    const inner = width - outside - (grid.left - margin);
    const ends = endLabels(shown, { width: inner, margin, widthOf: measured });
    if (!ends) return { grid };
    return { grid: { ...grid, right: outside + ends.grid.right }, series: ends.series };
  };
  /**
   * How many names fit on the axis depends on the width and the font: it is adjusted on drawing, on
   * measuring again and on changing theme (which is also when the font arrives).
   */
  const fitLabels = () => {
    // The room for the values at the end of the lines comes first: it narrows the plot.
    const room = roomForPlot();
    if (room) chart.setOption(leading ? withoutEnds(room) : room);
    const labels = categoryLabels(shown, {
      positionOf: (index) => chart.convertToPixel({ xAxisIndex: 0 }, index),
      widthOf: measured,
    });
    if (labels) chart.setOption(labels);
    keepEnds();
  };
  /**
   * Draws the whole option. If its lines write a value at their end, or it has margins of its own,
   * it is only left with the library, and that room draws both at once: drawn before, the plot
   * would narrow in full view.
   */
  const draw = () => {
    chart.setOption(shown, { notMerge: true, lazyUpdate: roomForPlot() !== null });
    fitLabels();
  };
  draw();
  const settle = () => {
    leading = false;
    unfolding?.finish();
    unfolding = null;
    if (!clearTips) return;
    clearTips();
    clearTips = null;
    bringPoints(models());
  };
  const arrived = () => {
    leading = false;
    if (unfolding) unfolding.redraw(fitLabels);
    else fitLabels();
  };
  if (typeof settings.motion === "object") {
    unfolding = unfold(models, drawingOf(chart), settings.motion);
    const tips = lineTips(models());
    if (tips.length > 0) clearTips = leadLines(drawingOf(chart), tips, settings.motion, arrived);
    else arrived();
  }
  if (settings.onPoint) listenPoints(chart, settings.onPoint);
  // Whoever touches the chart wants what they see there: it ends up first, and only then does the
  // library look for the point. Half open, a part is not yet under the finger that goes for it.
  if (settings.onPick) {
    element?.addEventListener("pointerdown", settle, { capture: true });
    listenPicks(chart, () => drawn, settings.onPick);
  }
  let current = snapshot(settings.option);
  const handle: ChartHandle = {
    setOption(next) {
      if (sameOption(current, next)) return;
      settle();
      shown = finished(settings, next, theme);
      current = snapshot(next);
      drawn = next;
      draw();
    },
    setTheme(next) {
      theme = next;
      settle();
      chart.setTheme(chartStyle(theme));
      // The grays of a muted line and a target are part of the option, not of the library's theme.
      shown = finished(settings, drawn, theme);
      font = theme.font;
      draw();
    },
    resize() {
      // Whoever watches the box tells its size on starting, when nothing changed yet. Measuring
      // again would end what the chart is still drawing, in its first frame.
      if (element?.clientWidth === chart.getWidth()) {
        if (element.clientHeight === chart.getHeight()) return;
      }
      settle();
      chart.resize();
      fitLabels();
    },
    point: (index) => pointAt(chart, index),
    dispose() {
      element?.removeEventListener("pointerdown", settle, { capture: true });
      settle();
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
