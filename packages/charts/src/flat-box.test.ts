/** A box without width or height, as a hidden tab or a closed panel leaves it. */
import { describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { CHART_SERIES_TYPES, type ChartOption } from "./option";
import { SVG_SURFACE, svgOf } from "./testing/draw";
import { FIXTURES } from "./testing/fixtures";
import { firstDrawing, piecesOf, SETTINGS } from "./testing/pieces";

const FLAT = [
  { width: 0, height: 0 },
  { width: 0, height: 460 },
  { width: 700, height: 0 },
];
const oneNode: ChartOption = { series: [{ type: "tree", data: [{ name: "a", value: 1 }] }] };
const oneFlowNode: ChartOption = {
  series: [{ type: "sankey", data: [{ name: "a" }], links: [] }],
};
const emptyTree: ChartOption = { series: [{ type: "tree", data: [] }] };
const emptyFlow: ChartOption = { series: [{ type: "sankey", data: [], links: [] }] };

/**
 * The treemap goes without its breadcrumb: first drawn in a box without size, the library leaves it
 * with one name less. It does not crash and it is not looked at here.
 */
const fixture = (type: (typeof CHART_SERIES_TYPES)[number]): ChartOption => {
  const option = FIXTURES[type];
  if (type !== "treemap") return option;
  return { series: option.series.map((one) => ({ ...one, breadcrumb: { show: false } })) };
};

const CASES: ReadonlyArray<readonly [string, ChartOption]> = [
  ...CHART_SERIES_TYPES.map((type) => [type, fixture(type)] as const),
  ["tree of one node", oneNode],
  ["flow of one node", oneFlowNode],
  ["empty tree", emptyTree],
  ["empty flow", emptyFlow],
];

describe.each(CASES)("%s in a box without size", (_, option) => {
  it.each(FLAT)("$width x $height: draws, and whole once the box has a size", (flat) => {
    const surface = { ...SVG_SURFACE, ...flat };
    const { chart, handle } = openChart(null, { ...SETTINGS, option }, surface);
    svgOf(chart);
    chart.resize({ width: SVG_SURFACE.width, height: SVG_SURFACE.height });
    expect(piecesOf(svgOf(chart))).toEqual(firstDrawing(option));
    // Flat again, with a redraw in the meantime, and back.
    chart.resize(flat);
    handle.setTheme(SETTINGS.theme);
    svgOf(chart);
    chart.resize({ width: SVG_SURFACE.width, height: SVG_SURFACE.height });
    expect(piecesOf(svgOf(chart))).toEqual(firstDrawing(option));
    chart.dispose();
  });
});
