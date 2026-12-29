/** The amounts under a chart with sideways bars are never written one over another. */
import { chartTheme, factoryTheme } from "@mixto/core";
import { setPlatformAPI } from "echarts/core";
import { expect, it } from "vitest";
import { openChart } from "./chart";
import type { ChartOption } from "./option";
import { SVG_SURFACE } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

/** Node has no letters: each character takes what the theme's letter takes in a browser, about. */
const CHAR = 6.8;
setPlatformAPI({ measureText: (text) => ({ width: (text?.length ?? 0) * CHAR }) });

const AMOUNT = "100 M CLP";

/** The boxes of the amounts of the axis, from left to right, on a chart so wide. */
function amounts(width: number) {
  const values = {
    ...MARKED,
    format: { ...MARKED.format, of: () => () => ({ ok: true as const, text: AMOUNT }) },
  };
  const option: ChartOption = {
    xAxis: { type: "value" },
    yAxis: { type: "category", data: ["a", "b", "c"] },
    series: [{ type: "bar", data: [180, 140, 110] }],
  };
  const settings = {
    theme: chartTheme(factoryTheme, "light"),
    option,
    values,
    language: "es",
    motion: false,
  } as const;
  const { chart } = openChart(null, settings, { ...SVG_SURFACE, width });
  chart.getZr().flush();
  const boxes = chart
    .getZr()
    .storage.getDisplayList(true)
    .flatMap((element) => {
      const style = (element as { style?: { text?: unknown } }).style;
      if (element.invisible || element.ignore || style?.text !== AMOUNT) return [];
      const box = element.getBoundingRect().clone();
      box.applyTransform(element.getComputedTransform());
      return [{ left: box.x, right: box.x + box.width }];
    })
    .sort((a, b) => a.left - b.left);
  chart.dispose();
  return boxes;
}

it.each([220, 260])("the amounts under sideways bars do not touch each other at %i px", (width) => {
  const boxes = amounts(width);
  for (const [i, box] of boxes.slice(1).entries()) {
    expect(box.left).toBeGreaterThanOrEqual(boxes[i]?.right ?? 0);
  }
  // Something is still written, and with room all of them are.
  expect(boxes.length).toBeGreaterThanOrEqual(1);
  expect(amounts(700)).toHaveLength(5);
});
