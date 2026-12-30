/**
 * The style of a chart, built only with the chart tokens of the active theme (`chartTheme` of
 * `@mixto/core`). There is no color, font or font size written here: what the library would bring
 * by default is overridden with a token. `drawn.test.ts` looks at the drawing and goes red if
 * something painted does not come from the theme (ADR 0142).
 */
import { type ChartTheme, chartScale, mixedColors } from "@mixto/core";
import { toHex } from "./color";

/** The stroke of a highlighted radar figure: one more than at rest. */
const EMPHASIS_LINE_WIDTH = 3;
/** The air above and below the name of a group of the rectangle tree. */
const GROUP_NAME_PADDING = 4;
/** How much a band lets one see of what is behind it. */
const BAND_OPACITY = 0.5;
/** The point of an annotation, in pixels. */
const MARK_POINT_SIZE = 8;
/** The air of a label with a background: top and bottom, and at the sides. */
const CHIP_PADDING = [2, 4];
/** The thickness of the outline of a label that cannot carry a background, in pixels. */
const HALO_WIDTH = 3;
/**
 * Where the label of a reference line goes: inside the drawing, over its start. At the end is where
 * the series end and their marks go (a record, the last value): there the labels overlapped, above
 * all in a narrow cell (ADR 0215).
 */
export const MARK_LINE_LABEL_POSITION = "insideStartTop";

const INK_PERCENT = 42;

/** `color` moved toward `other` by `percent`, both already in hexadecimal. */
function mix(color: string, other: string, percent: number): string {
  const channel = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  const mixed = [1, 3, 5].map((at) => {
    const value = channel(color, at) * (1 - percent / 100) + channel(other, at) * (percent / 100);
    return Math.round(value).toString(16).padStart(2, "0");
  });
  return `#${mixed.join("")}`;
}

/** The color of a line as a letter: the same one with more ink, so it reads. */
export const inkOf = (theme: ChartTheme) => (color: unknown) =>
  mix(toHex(String(color)), toHex(theme.text), INK_PERCENT);

/** The grays for a muted line and for a target (ADR 0296), from the same colors as the page's. */
export function declaredTones(theme: ChartTheme) {
  return {
    muted: mix(toHex(theme.axis), toHex(theme.text), mixedColors.chartMuted.percent),
    guide: toHex(theme.axisLabel),
    ground: toHex(theme.background),
    ink: toHex(theme.text),
    up: toHex(theme.trend.up),
    down: toHex(theme.trend.down),
  };
}

export function chartStyle(theme: ChartTheme) {
  const categorical = theme.categorical.map(toHex);
  const sequential = theme.sequential.map(toHex);
  const background = toHex(theme.background);
  const text = toHex(theme.text);
  const axisColor = toHex(theme.axis);
  const axisLabel = toHex(theme.axisLabel);
  const grid = toHex(theme.grid);
  const tooltip = {
    background: toHex(theme.tooltip.background),
    text: toHex(theme.tooltip.text),
    border: toHex(theme.tooltip.border),
  };
  const font = { fontFamily: theme.font.family, fontSize: theme.font.size };
  const body = { ...font, color: text };
  const muted = { ...font, color: axisLabel };
  /** The library puts no shadow where the blur is zero. */
  const noShadow = { shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0 };
  /**
   * The handle with which the pointer of an axis is dragged, which is turned on without writing
   * style.
   */
  const handle = { color: axisColor, ...noShadow };
  const axis = {
    axisPointer: { handle },
    axisLine: { lineStyle: { color: axisColor } },
    axisTick: { lineStyle: { color: axisColor } },
    minorTick: { lineStyle: { color: axisColor } },
    axisLabel: muted,
    nameTextStyle: muted,
    splitLine: { lineStyle: { color: grid } },
    minorSplitLine: { lineStyle: { color: grid } },
    splitArea: { areaStyle: { color: [background, background] } },
  };
  /**
   * With the cursor on top the library lightens the mark color on its own, and the lightened one is
   * not in the theme. `inherit` leaves the fill as it is; what is highlighted is marked with a
   * border of the text color, and on a line with its thickness.
   */
  const highlight = {
    itemStyle: { color: "inherit", borderColor: text, ...noShadow },
    label: body,
  };
  /**
   * What is picked is marked with the border: by default the library puts a zero width border on
   * it.
   */
  const select = { itemStyle: { borderColor: text, borderWidth: 2 }, label: body };
  /**
   * A label that goes over a data color (a heat map cell, a tree rectangle): it carries its own
   * background, that of the page, so it reads over any color of the palette and at both ends of the
   * scale, in light and in dark.
   */
  const chip = { ...body, backgroundColor: background, padding: CHIP_PADDING };
  /**
   * The same idea where the background does not serve. The library stretches the label box of a
   * tree rectangle to the whole rectangle, so a background would cover it whole and its color would
   * not be seen. There the text carries an outline of the page color: it reads over any color of
   * the palette and the rectangle keeps its own.
   */
  const haloed = { ...body, textBorderColor: background, textBorderWidth: HALO_WIDTH };
  const marks = {
    label: body,
    labelLine: { lineStyle: { color: axisColor } },
    emphasis: highlight,
    select,
  };
  return {
    color: categorical,
    backgroundColor: background,
    textStyle: body,
    legend: {
      textStyle: body,
      inactiveColor: grid,
      inactiveBorderColor: grid,
      lineStyle: { inactiveColor: grid },
      selectorLabel: { ...body, borderColor: axisColor },
      emphasis: { selectorLabel: { ...body, backgroundColor: background } },
    },
    // The layer fixes the grid: without this the library's default margins stay (a sixth of the
    // width on the left and 80 px below), which leave a gap under the drawing. The drawing, with
    // the names of its axes, fits at one theme space unit from the canvas edge.
    grid: {
      borderColor: grid,
      left: theme.space,
      right: theme.space,
      top: theme.space,
      bottom: theme.space,
      outerBoundsMode: "same",
    },
    tooltip: {
      ...noShadow,
      backgroundColor: tooltip.background,
      borderColor: tooltip.border,
      textStyle: { ...font, color: tooltip.text },
      axisPointer: {
        lineStyle: { color: axisColor },
        crossStyle: { color: axisColor },
        shadowStyle: { color: grid, opacity: 0.35 },
        label: { ...font, color: tooltip.text, backgroundColor: tooltip.background, ...noShadow },
      },
    },
    axisPointer: {
      lineStyle: { color: axisColor },
      label: { ...font, color: tooltip.text, backgroundColor: tooltip.background, ...noShadow },
      handle,
    },
    categoryAxis: axis,
    // Some five marks, not the ten the library looks for: the exact figure is said by the tooltip,
    // and the axis only gives the scale.
    // On a narrow chart with sideways bars the amounts do not fit one next to the other: the ones
    // that would be written over another are left out.
    valueAxis: {
      ...axis,
      splitNumber: chartScale.valueTicks,
      axisLabel: { ...axis.axisLabel, hideOverlap: true },
    },
    // How wide a mark is depends on what it says: the one that would go over another is left out.
    timeAxis: { ...axis, axisLabel: { ...axis.axisLabel, hideOverlap: true, showMinLabel: true } },
    logAxis: axis,
    visualMap: {
      textStyle: muted,
      inRange: { color: sequential },
      inactiveColor: grid,
      outOfRange: { color: [grid] },
      handleStyle: { color: background, borderColor: axisColor },
      indicatorStyle: { color: background, borderColor: axisColor, ...noShadow },
      emphasis: { handleStyle: { borderColor: text } },
    },
    line: {
      ...marks,
      // The default symbol is hollow and its fill is a fixed white. Of the points only the last is
      // seen, with its ring of the background color (`line-end.ts`); the others are there so they
      // can be picked and appear under the cursor.
      symbol: "circle",
      symbolSize: 2 * chartScale.endPointRadius,
      // On an axis with more categories than names the library leaves out the points without a name,
      // and with them the last one and the one alone between two gaps.
      showAllSymbol: true,
      lineStyle: { width: chartScale.lineWidth, join: "round", cap: "round" },
      // The fill under a line does not go here: for the library, the theme bringing `areaStyle` is
      // asking for it, and all lines would come out with fill. `line-end.ts` lightens it, only on
      // the series that asked for it.
      endLabel: body,
      emphasis: { ...highlight, itemStyle: { ...highlight.itemStyle, opacity: 1 } },
    },
    bar: {
      ...marks,
      barMaxWidth: chartScale.barMaxWidth,
      // Bars of the same category go touching: the air between them, and between the parts of a
      // stack, is put by `bar-air.ts`. The rounded tip is put by `bar-shape.ts`, which knows where
      // each bar grows.
      barGap: 0,
      emphasis: { ...highlight, itemStyle: { ...highlight.itemStyle, borderWidth: 1 } },
      backgroundStyle: { color: grid },
    },
    scatter: marks,
    pie: {
      ...marks,
      itemStyle: { borderColor: background, borderWidth: 1 },
      emphasis: { ...highlight, scale: true },
      // The circle left when there is no data.
      emptyCircleStyle: { color: grid },
    },
    funnel: { ...marks, itemStyle: { borderColor: background, borderWidth: 1 } },
    heatmap: { ...marks, label: chip, itemStyle: { borderColor: background, borderWidth: 1 } },
    // The box goes in the background color and its border, in the series one.
    boxplot: { ...marks, itemStyle: { color: background, borderWidth: 1 } },
    // The library looks with the same name for the style of the component (the radar axes) and that
    // of the series, so they go together. The series goes without symbols unless the option asks
    // for a filled figure, which it needs to carry the label of each value (`option.ts`).
    // Highlighted, the figure keeps its color by the stage of `series-colors.ts`. The highlight is
    // seen in the thickness of the stroke.
    radar: {
      ...marks,
      axisName: muted,
      axisLabel: muted,
      axisLine: { lineStyle: { color: axisColor } },
      axisTick: { lineStyle: { color: axisColor } },
      splitLine: { lineStyle: { color: grid } },
      splitArea: { areaStyle: { color: [background, background] } },
      symbol: "none",
      emphasis: { ...highlight, lineStyle: { width: EMPHASIS_LINE_WIDTH } },
    },
    treemap: {
      ...marks,
      label: haloed,
      // The name of a group goes over its frame, which grows with the theme font.
      upperLabel: { ...body, height: theme.font.size + 2 * GROUP_NAME_PADDING },
      // The frame of a group and the separation between rectangles are the page background.
      itemStyle: { borderColor: background, borderWidth: 1, gapWidth: 1 },
      // Highlighted, the frame of a group takes the color of the border, which is that of the text:
      // its name carries the same outline so as not to get lost in it.
      emphasis: { ...highlight, label: haloed, upperLabel: haloed },
      breadcrumb: {
        itemStyle: { color: grid, borderColor: axisColor, ...noShadow, textStyle: body },
        emphasis: { itemStyle: { color: background, borderColor: axisColor, textStyle: body } },
      },
    },
    sankey: {
      ...marks,
      edgeLabel: body,
      // Each flow carries the color of the node it comes from.
      lineStyle: { color: "source" },
      emphasis: { ...highlight, lineStyle: { color: "source" } },
    },
    tree: {
      ...marks,
      symbol: "circle",
      itemStyle: { color: categorical[0], borderColor: background, borderWidth: 1 },
      lineStyle: { color: axisColor },
      emphasis: { ...highlight, lineStyle: { color: axisColor } },
    },
    // The marks over a series (ADR 0194): support, not data. They go in the colors of the axes. The
    // label goes inside the drawing, over the end of the line: the default one goes after the end,
    // outside the grid, where nobody keeps room for it and the canvas edge cuts it.
    markLine: {
      symbol: "none",
      lineStyle: { color: axisLabel, width: 1 },
      label: { ...muted, position: MARK_LINE_LABEL_POSITION },
      emphasis: { lineStyle: { color: text, width: 1 }, label: body },
    },
    markArea: {
      itemStyle: { color: grid, opacity: BAND_OPACITY, borderColor: axisColor },
      // The name of a band goes inside it, at the top: the default one goes above, outside the
      // grid, where the canvas edge cuts it.
      label: { ...muted, position: "insideTop" },
      emphasis: { itemStyle: { color: grid, opacity: BAND_OPACITY }, label: body },
    },
    markPoint: {
      symbol: "circle",
      symbolSize: MARK_POINT_SIZE,
      itemStyle: { color: text, borderColor: background, borderWidth: 1 },
      label: { ...body, position: "top" },
      emphasis: { itemStyle: { color: text, borderColor: background }, label: body },
    },
  };
}
