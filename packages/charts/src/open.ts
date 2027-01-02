/**
 * A chart already with the library: the modules its option needs have to be registered
 * (`modules.ts`).
 */
import type { ChartTheme } from "@mixto/core";
import { barPieces, type PiecesChart } from "./bar-around";
import { hasPieces } from "./bar-pieces";
import { roundStackEnds } from "./bar-shape";
import { categoryLabels, withoutNames } from "./category-labels";
import { toHex } from "./color";
import type { PlotColumns } from "./columns";
import { type EndLabels, endLabels } from "./end-labels";
import { askLegendRoom } from "./legend-room";
import { type ColumnsChart, levelEnds } from "./level-ends";
import { drawingOf, init, repaintAll, textWidth } from "./lib";
import { bringPoints, type LineTipModels, leadLines, lineTips } from "./line-tip";
import { outerRoom, type PlotEdges, type PlotMargins, plotEdges } from "./margins";
import { type ChartOption, type DrawMotion, drawableOption } from "./option";
import { type ChartPick, listenPicks } from "./pick";
import { type ChartPoint, listenPoints, pointAt } from "./point";
import { sameOption, snapshot } from "./same-option";
import { hasStems, type StemsChart, stems } from "./stems";
import { chartStyle, declaredTones, inkOf } from "./style";
import { type Unfolding, type UnfoldModels, unfold } from "./unfold";
import type { ChartValues } from "./value-format";
import { type StepModels, valueSteps } from "./value-steps";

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
  /** Puts on the canvas again what was already drawn: the browser may have let go of it (`on-screen.ts`). */
  repaint(): void;
  /** Points at a category as the cursor would; `null` stops pointing. */
  point(index: number | null): void;
  /** At which height of the box a value of the first axis goes, in pixels, and the other way. */
  heightOf(value: number): number | null;
  valueAt(height: number): number | null;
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

/** The height of a line of text, in letters. */
const LINE_HEIGHT = 1.2;

/** How the axis of the values writes zero. */
function zeroOf({ yAxis }: Record<string, unknown>): string {
  const [axis] = [yAxis].flat();
  const { axisLabel } = (axis ?? {}) as { axisLabel?: { formatter?: (value: number) => string } };
  return axisLabel?.formatter?.(0) ?? "0";
}

/** The option as it is delivered to the library, with the tip of each stack of bars. */
function finished(settings: ChartSettings, option: ChartOption, theme: ChartTheme) {
  const drawable = drawableOption(option, settings.motion, settings.values, declaredTones(theme));
  // Margins somebody asked for already say where the drawing goes (ADR 0339).
  const roomy = option.margins === undefined ? askLegendRoom(drawable, theme.space) : drawable;
  return roundStackEnds(roomy);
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
    (chart as unknown as { getModel(): LineTipModels & UnfoldModels & StepModels }).getModel();
  const measured = (text: string) => textWidth(text, `${font.size}px ${font.family}`);
  const ends = levelEnds(chart as unknown as ColumnsChart, drawingOf(chart));
  const around = barPieces(chart as unknown as PiecesChart, drawingOf(chart));
  const standing = stems(chart as unknown as StemsChart, drawingOf(chart));
  /** The ends of the lines and what goes around the bars go with them, frame by frame. */
  const syncEnds = () => {
    const columns = (drawn.columns as PlotColumns | undefined) ?? null;
    const tones = declaredTones(theme);
    ends.sync(columns, {
      font,
      ink: inkOf(theme),
      ground: tones.ground,
      quiet: tones.guide,
      rule: toHex(theme.axis),
      widthOf: measured,
    });
    around({
      ...tones,
      palette: theme.categorical.map(toHex),
      font,
      text: tones.ink,
      start: columns?.start ?? null,
      zero: zeroOf(shown),
    });
    standing();
  };
  let following = false;
  const keepEnds = () => {
    // What goes around the bars grows with them, also when they are read on an axis.
    if (!following && (drawn.columns !== undefined || hasPieces(shown) || hasStems(shown))) {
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
    // Bars take all the height of their columns and lines do not: what each one keeps is in its grid.
    const kept = columns ? (shown.grid as Partial<PlotEdges>) : undefined;
    const edges = plotEdges(margins, columns, theme.space, box, kept);
    const grid = { ...edges, ...outerRoom(margins, columns) };
    // What is at the edge of the box is not of the drawing: the values fit in what is left.
    const margin = margins.right === null && !columns ? theme.space : 0;
    const outside = grid.right - margin;
    const inner = width - outside - (grid.left - margin);
    const ends = endLabels(shown, { width: inner, margin, widthOf: measured });
    if (!ends) return { grid };
    return { grid: { ...grid, right: outside + ends.grid.right }, series: ends.series };
  };
  const box = () => ({
    width: chart.getWidth(),
    height: chart.getHeight(),
    margin: theme.space,
    line: Math.round(font.size * LINE_HEIGHT),
    widthOf: measured,
  });
  /** Left with the library, that draws it with what comes next. */
  const later = (more: Record<string, unknown> | null | undefined) => {
    if (more) chart.setOption(more, { lazyUpdate: true });
  };
  const fitNames = () => {
    chart.setOption(withoutNames(shown));
    const names = categoryLabels(shown, {
      ...box(),
      positionOf: (index, axis) => chart.convertToPixel({ [`${axis}Index`]: 0 }, index),
      weekStart: settings.values.weekStart,
    });
    if (names) chart.setOption(names);
  };
  /**
   * What fits written depends on the width and the font: it is adjusted on drawing, on measuring
   * again and on changing theme (which is also when the font arrives).
   */
  const fitLabels = () => {
    // In a box without size, as a hidden tab leaves it, there is nothing to measure yet.
    if (chart.getWidth() === 0 || chart.getHeight() === 0) {
      chart.setOption({});
      return;
    }
    // The room for what is written beside the data comes first: it narrows the plot.
    const room = roomForPlot();
    later(room && leading ? withoutEnds(room) : room);
    fitNames();
    valueSteps(shown, models, (steps) => chart.setOption(steps), measured);
    keepEnds();
  };
  /**
   * Draws the whole option. It is only left with the library, and the room for what is written draws
   * both at once: drawn before, the plot would narrow in full view.
   */
  const draw = () => {
    chart.setOption(shown, { notMerge: true, lazyUpdate: true });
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
    unfolding = unfold(models, drawingOf(chart), {
      ...settings.motion,
      across: drawn.columns === undefined ? undefined : chart.getWidth(),
    });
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
    repaint: () => repaintAll(chart),
    point: (index) => pointAt(chart, index),
    heightOf: (value) => {
      const height: unknown = chart.convertToPixel({ yAxisIndex: 0 }, value);
      return typeof height === "number" && Number.isFinite(height) ? height : null;
    },
    valueAt: (height) => {
      const value: unknown = chart.convertFromPixel({ yAxisIndex: 0 }, height);
      return typeof value === "number" && Number.isFinite(value) ? value : null;
    },
    dispose() {
      element?.removeEventListener("pointerdown", settle, { capture: true });
      settle();
      chart.dispose();
    },
  };
  return { chart, handle };
}
