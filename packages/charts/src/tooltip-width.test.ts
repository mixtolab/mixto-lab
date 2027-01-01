/** What is read on pointing at a chart is read whole, also in one that is narrower than a name. */
import { chartTheme, factoryTheme } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { withTooltip } from "./testing/draw";
import { MARKED } from "./testing/marked-values";

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

/** The box with what each series is worth, over a chart of that width. */
function boxOver(width: number, name: string, category = "March 2026") {
  const { chart } = openChart(
    null,
    {
      theme: chartTheme(factoryTheme, "light"),
      option: {
        tooltip: { trigger: "axis" },
        xAxis: { type: "category", data: ["a", category] },
        yAxis: { type: "value" },
        series: [{ type: "line", name, data: [10, 1234567] }],
      },
      values: MARKED,
      language: "es",
      motion: false,
    },
    { renderer: "svg", ssr: true, width, height: 180 },
  );
  chart.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: 1 });
  const found = chart
    .getZr()
    .storage.getRoots()
    .find((one) => /\|/.test(String((one as { style?: { text?: string } }).style?.text)));
  if (found === undefined) throw new Error("the box did not open");
  const { x, width: wide } = found.getBoundingRect();
  const { text } = (found as unknown as { style: { text: string } }).style;
  chart.dispose();
  return {
    left: found.x + x,
    right: found.x + x + wide,
    lines: text
      .replace(/\{\w+\|([^}]*)\}/g, "$1")
      .split("\n")
      .map((line) => line.trim().replace(/\s+/g, " ")),
  };
}

describe("the box of what is pointed at", () => {
  const long = "Average of the readings of each station of the network";

  it("fits in a narrow chart: a long name goes on in the next line, and the figure stays whole", () => {
    const box = boxOver(200, long);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(200);
    const [header, ...rest] = box.lines;
    expect(header).toBe("March 2026");
    const figure = boxOver(900, long).lines[1]?.slice(long.length).trim() ?? "";
    expect(figure).not.toBe("");
    expect(rest.length).toBeGreaterThan(1);
    expect(rest.at(-1)?.endsWith(figure)).toBe(true);
    // By its words, and the figure beside the last ones or under them.
    expect(rest.join(" ").replace(` ${figure}`, figure)).toBe(long + figure);
  });

  it("also with one word longer than the chart, or a long category", () => {
    for (const box of [boxOver(200, "M".repeat(60)), boxOver(200, "Rain", `${long}, in March`)]) {
      expect(box.right).toBeLessThanOrEqual(200);
      expect(box.lines.length).toBeGreaterThan(2);
    }
  });

  it("is as it was where it fits", () => {
    const { lines } = boxOver(900, long);
    expect(lines).toHaveLength(2);
    expect(boxOver(400, "Rain").lines).toHaveLength(2);
  });
});
