/// <reference path="./lang.d.ts" />
/**
 * What the layer uses of the library, registered by modules: the app only loads this. A new module
 * brings default colors of its own, so it goes in with its case in `drawn.test.ts`.
 */
import {
  BarChart,
  BoxplotChart,
  FunnelChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
  TreeChart,
  TreemapChart,
} from "echarts/charts";
import {
  AriaComponent,
  DataZoomInsideComponent,
  GridComponent,
  LegendPlainComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  RadarComponent,
  TooltipComponent,
  VisualMapContinuousComponent,
} from "echarts/components";
import {
  env,
  format,
  graphic,
  init,
  PRIORITY,
  registerLayout,
  registerLocale,
  registerUpdateLifecycle,
  registerVisual,
  use,
} from "echarts/core";
import { LabelLayout } from "echarts/features";
import langES from "echarts/i18n/langES-obj.js";
import { CanvasRenderer } from "echarts/renderers";
import { airBars, type BarAirModels } from "./bar-air";
import { type PieceModels, shadeBars } from "./bar-pieces";
import { type BarShapeModels, roundBarEnds } from "./bar-shape";
import { type CurveModels, type CurveViews, curveLines } from "./line-curve";
import { type LineAreaModels, type LineEndModels, showLineEnds, softenLineAreas } from "./line-end";
import { keepLineColors, type LineModels } from "./line-highlight";
import {
  type ColorModels,
  colorSeriesByPlace,
  keepRadarColors,
  type PaletteModels,
  paintSankeyNodes,
} from "./series-colors";
import {
  restoreSpokenValues,
  type SpokenModels,
  writeSpokenValues,
  writeTooltipNames,
} from "./spoken-values";
import "./time-scale";
import "./tooltip-font";

use([
  BarChart,
  BoxplotChart,
  FunnelChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
  TreeChart,
  TreemapChart,
  AriaComponent,
  DataZoomInsideComponent,
  GridComponent,
  LegendPlainComponent,
  // The marks over a series: reference lines, bands and annotations (ADR 0194).
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  RadarComponent,
  TooltipComponent,
  VisualMapContinuousComponent,
  // What pushes apart two labels (`labelLayout`). `echarts/core` registers it on loading, but its
  // package does not declare that effect and a bundler drops it: the app was left without it.
  LabelLayout,
  // Canvas only: the library's vector drawing writes the font as a `style` attribute.
  CanvasRenderer,
]);
registerLocale("ES", langES);
// Right before the library hands out the series colors.
registerVisual(PRIORITY.VISUAL.GLOBAL - 1, (models: unknown) =>
  colorSeriesByPlace(models as PaletteModels),
);
// After the library hands out the colors and before it builds the pieces.
registerVisual(PRIORITY.VISUAL.COMPONENT, (models: unknown) =>
  keepLineColors(models as LineModels),
);

registerVisual(PRIORITY.VISUAL.COMPONENT, (models: unknown) =>
  paintSankeyNodes(models as ColorModels),
);
// The radar hands out a color per figure, and that happens later than the handout per series.
registerVisual(PRIORITY.VISUAL.CHART_ITEM + 1, (models: unknown) =>
  keepRadarColors(models as ColorModels),
);

// The air between bars, once the library knows where each one goes.
registerLayout(PRIORITY.VISUAL.PROGRESSIVE_LAYOUT + 1, (models: unknown) =>
  airBars(models as BarAirModels),
);
// The tip of each bar, according to where it grows.
registerVisual(PRIORITY.VISUAL.COMPONENT, (models: unknown) =>
  roundBarEnds(models as BarShapeModels),
);
// How strong each bar measured against something is, once its color is known.
registerVisual(PRIORITY.VISUAL.COMPONENT, (models: unknown) => shadeBars(models as PieceModels));
// The fill under a line, on the series that asked for it.
registerVisual(PRIORITY.VISUAL.COMPONENT, (models: unknown) =>
  softenLineAreas(models as LineAreaModels),
);
// Of the points of a line only the last is seen: it goes after the handout of color per point.
registerVisual(PRIORITY.VISUAL.CHART_ITEM + 1, (models: unknown) =>
  showLineEnds(models as LineEndModels),
);

registerVisual(PRIORITY.VISUAL.COMPONENT + 1, (models: unknown) =>
  writeTooltipNames(models as SpokenModels),
);
// Before and after the screen reader summary, which writes the values as they arrive.
registerVisual(PRIORITY.VISUAL.ARIA - 1, (models: unknown) =>
  writeSpokenValues(models as SpokenModels),
);
registerVisual(PRIORITY.VISUAL.ARIA + 1, (models: unknown) =>
  restoreSpokenValues(models as SpokenModels),
);

// Once the pieces of the lines are there and before they are painted.
registerUpdateLifecycle("series:afterupdate", (models: unknown, views: unknown) =>
  curveLines(models as CurveModels<unknown>, views as CurveViews<unknown>),
);

/** How wide a text is with that font (`"12px Geist"`), measured as the drawing measures it. */
const textWidth = (text: string, font: string): number => format.getTextRect(text, font).width;

type Point = InstanceType<typeof graphic.Circle>;
/** Something the layer puts on a chart by itself. */
export type Loose =
  | Point
  | InstanceType<typeof graphic.Line>
  | InstanceType<typeof graphic.Rect>
  | InstanceType<typeof graphic.Text>;
type Moves = Parameters<Point["animateTo"]>[1];

/** Where the layer draws something of its own over a chart. */
export interface Drawing {
  add(piece: Loose): void;
  remove(piece: Loose): void;
  readonly storage: { getDisplayList(): readonly DrawnPiece[] };
}

/** A piece of the drawing, with the group that uncovers it. */
export interface DrawnPiece {
  readonly type: string;
  readonly parent?: {
    getClipPath(): { readonly shape: { readonly x?: number; readonly width?: number } } | undefined;
  };
}

/** The drawing of a chart, to put a loose point on it. */
const drawingOf = (chart: ReturnType<typeof init>): Drawing => chart.getZr() as unknown as Drawing;

/** A curve written as in CSS: the library reads it, although its types only name its own. */
const cssEasing = (easing: string) => easing as NonNullable<NonNullable<Moves>["easing"]>;

/** A loose point over everything else, that does not answer the pointer. */
const dot = (radius: number, style: Readonly<Record<string, unknown>>) =>
  new graphic.Circle({ shape: { cx: 0, cy: 0, r: radius }, style, silent: true, z: 10 });

type Look = Readonly<Record<string, unknown>>;
interface Level {
  readonly from: number;
  readonly to: number;
  readonly y: number;
}

/** A stretch of a line without slope, with the look of that line. */
const level = ({ from, to, y }: Level, style: Look, z: number): Loose =>
  new graphic.Line({ shape: { x1: from, y1: y, x2: to, y2: y }, style, silent: true, z, z2: 10 });

/** What is filled between a level stretch and `floor`. */
const under = ({ from, to, y, floor }: Level & { floor: number }, style: Look, z: number): Loose =>
  new graphic.Rect({
    shape: { x: from, y: Math.min(y, floor), width: to - from, height: Math.abs(floor - y) },
    style,
    silent: true,
    z,
    z2: 0,
  });

/** A rectangle between two heights, round at the end it goes to. */
const block = (
  { left, right, from, to }: Record<"left" | "right" | "from" | "to", number>,
  style: Look,
  z: number,
  round = 0,
): Loose =>
  new graphic.Rect({
    shape: {
      x: left,
      y: Math.min(from, to),
      width: right - left,
      height: Math.abs(to - from),
      r: to < from ? [round, round, 0, 0] : [0, 0, round, round],
    },
    style,
    silent: true,
    z,
    z2: 0,
  });

/** A text over everything else, with each of its lines cut with an ellipsis where it does not fit. */
const words = (
  text: string,
  { width, ...style }: Look & { readonly x: number; readonly y: number; readonly width: number },
): Loose =>
  new graphic.Text({
    style: { ...style, text, width, overflow: "truncate", ellipsis: "…", lineWidth: 3 },
    silent: true,
    z: 9,
  });

export { block, cssEasing, dot, drawingOf, env, init, level, textWidth, under, use, words };
