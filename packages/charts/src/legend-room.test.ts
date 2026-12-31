/**
 * The library legend and the drawing of a chart without a grid of its own (ADR 0194, «What
 * remains»): the legend takes its own room, and nothing of the drawing goes under it.
 */
import { type ChartTheme, chartTheme, factoryTheme } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { openChart } from "./chart";
import type { ChartOption } from "./option";
import { SVG_SURFACE, svgOf } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

const theme = chartTheme(factoryTheme, "light");

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Piece {
  readonly invisible?: boolean;
  readonly parent?: Piece | null;
  readonly style?: { text?: unknown };
  getBoundingRect(): { clone(): Rect };
  getComputedTransform(): unknown;
}
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
  applyTransform(transform: unknown): void;
}

type Opened = ReturnType<typeof openChart>;

/** The box of the legend, and that of all that is painted apart from it. */
function boxes({ chart }: Opened) {
  svgOf(chart);
  const inside = chart as unknown as {
    getModel(): { getComponent(type: "legend"): unknown };
    getViewOfComponentModel(model: unknown): { group: Piece };
  };
  const { group } = inside.getViewOfComponentModel(inside.getModel().getComponent("legend"));
  const legend: Box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const rest: Box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const list = chart.getZr().storage.getDisplayList(true) as unknown as Piece[];
  for (const piece of list) {
    if (piece.invisible) continue;
    const rect = piece.getBoundingRect().clone();
    if (rect.width === 0 && rect.height === 0) continue;
    rect.applyTransform(piece.getComputedTransform());
    let owner: Piece | null | undefined = piece;
    while (owner && owner !== group) owner = owner.parent;
    // The canvas background is not a mark of the drawing.
    if (rect.width >= chart.getWidth() && rect.height >= chart.getHeight()) continue;
    const box = owner ? legend : rest;
    box.left = Math.min(box.left, rect.x);
    box.top = Math.min(box.top, rect.y);
    box.right = Math.max(box.right, rect.x + rect.width);
    box.bottom = Math.max(box.bottom, rect.y + rect.height);
  }
  return { legend, rest };
}

function open(
  option: ChartOption,
  size: { width?: number; height?: number } = {},
  look: ChartTheme = theme,
): Opened {
  const settings = { theme: look, option, values: MARKED, language: "es", motion: false } as const;
  return openChart(null, settings, { ...SVG_SURFACE, ...size });
}

const lines = (count: number, name = "Norte", legend: object = {}): ChartOption => ({
  legend,
  xAxis: { type: "category", data: ["Uno", "Dos", "Tres"] },
  yAxis: { type: "value" },
  series: Array.from({ length: count }, (_, at) => ({
    type: "line" as const,
    name: `${name} ${at}`,
    data: [3 + at, 5, 2],
  })),
});

/** The library adds to a stroke's box its room for the cursor. */
const SLACK = 1;

const CASES: ReadonlyArray<readonly [string, ChartOption, { width?: number }]> = [
  ["one series", lines(1), {}],
  ["two series", lines(2), {}],
  ["twenty series", lines(20), {}],
  ["twenty series in a narrow box", lines(20), { width: 360 }],
  ["names longer than half the box", lines(3, "Una región con un nombre muy largo"), {}],
  ["names of two lines", lines(4, "Norte\nSur"), {}],
  ["one row", { ...lines(1), series: [{ type: "line", name: "Norte", data: [3] }] }, {}],
  ["no rows", { ...lines(1), series: [{ type: "line", name: "Norte", data: [] }] }, {}],
  [
    "line breaks written in the legend",
    lines(3, "Norte", { data: ["Norte 0", "", "Norte 1", "\n", "Norte 2"] }),
    {},
  ],
];

describe.each(CASES)("a library legend with %s", (_, option, size) => {
  it("stays under the drawing", () => {
    const chart = open(option, size);
    const { legend, rest } = boxes(chart);
    expect(rest.bottom).toBeLessThanOrEqual(legend.top + SLACK);
    // No more room than the margin of the theme and the air around the legend.
    expect(legend.top - rest.bottom).toBeLessThanOrEqual(4 * theme.space);
    chart.handle.dispose();
  });
});

describe("the room of a library legend", () => {
  it("follows the box when it changes size, also resized by the library alone", () => {
    const chart = open(lines(20));
    const wide = boxes(chart);
    chart.chart.resize({ width: 360, height: 460 });
    const narrow = boxes(chart);
    expect(narrow.legend.top).toBeLessThan(wide.legend.top);
    expect(narrow.rest.bottom).toBeLessThanOrEqual(narrow.legend.top + SLACK);
    chart.chart.resize({ width: 700, height: 460 });
    expect(boxes(chart)).toEqual(wide);
    chart.handle.dispose();
  });

  it("follows the data and the theme", () => {
    const chart = open(lines(2));
    chart.handle.setOption(lines(20));
    let now = boxes(chart);
    expect(now.rest.bottom).toBeLessThanOrEqual(now.legend.top + SLACK);
    chart.handle.setTheme({ ...theme, font: { ...theme.font, size: theme.font.size * 2 } });
    now = boxes(chart);
    expect(now.rest.bottom).toBeLessThanOrEqual(now.legend.top + SLACK);
    chart.handle.dispose();
  });

  it("goes above a legend put at the top", () => {
    const chart = open(lines(20, "Norte", { top: 0 }));
    const { legend, rest } = boxes(chart);
    expect(rest.top).toBeGreaterThanOrEqual(legend.bottom - SLACK);
    chart.handle.dispose();
  });

  it.each(["left", "right"] as const)("goes beside a standing legend at the %s", (side) => {
    const chart = open(lines(30, "Norte", { orient: "vertical", [side]: 0 }));
    const { legend, rest } = boxes(chart);
    if (side === "left") expect(rest.left).toBeGreaterThanOrEqual(legend.right - SLACK);
    else expect(rest.right).toBeLessThanOrEqual(legend.left + SLACK);
    chart.handle.dispose();
  });

  it("leaves a drawing when the legend does not fit the box", () => {
    const chart = open(lines(60, "Una región con un nombre muy largo"), { height: 200 });
    const { rest } = boxes(chart);
    expect(rest.bottom - rest.top).toBeGreaterThan(200 * 0.25);
    chart.handle.dispose();
  });

  it.each([
    ["a grid of its own", { grid: { bottom: 7 } }],
    ["margins of its own", { margins: { top: 7, right: 7, bottom: 7, left: 7, inset: 0 } }],
    ["a legend that is not shown", { legend: { show: false } }],
  ])("is not kept in an option with %s", (_, own) => {
    const option = { ...lines(20), ...own };
    const without = { ...option, legend: { show: false } };
    const gridOf = ({ chart }: Opened) =>
      (
        chart as unknown as {
          getModel(): {
            getComponent(type: "grid"): { coordinateSystem: { getRect(): { height: number } } };
          };
        }
      )
        .getModel()
        .getComponent("grid")
        .coordinateSystem.getRect().height;
    const one = open(option);
    const other = open(without);
    expect(gridOf(one)).toBe(gridOf(other));
    one.handle.dispose();
    other.handle.dispose();
  });

  it("changes nothing in a chart without a legend or without axes", () => {
    const pie: ChartOption = {
      legend: {},
      series: [{ type: "pie", data: [{ name: "a", value: 1 }] }],
    };
    expect(() => open(pie).handle.dispose()).not.toThrow();
    expect(() => open({ legend: {}, series: [] }).handle.dispose()).not.toThrow();
  });
});
