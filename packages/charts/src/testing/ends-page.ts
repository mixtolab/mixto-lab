/** What the app loads, bundled: how high the last values of two lines that end together are. */
import { chartTheme, factoryTheme } from "@mixto/core";
import { SVGRenderer } from "echarts/renderers";
import { openChart } from "../chart";
import { use } from "../lib";
import { MARKED } from "./marked-values";

use([SVGRenderer]);

export function endHeights(): number[] {
  const { chart } = openChart(
    null,
    {
      theme: chartTheme(factoryTheme, "light"),
      values: MARKED,
      language: "en",
      motion: false,
      option: {
        xAxis: { type: "category", data: ["a", "b"] },
        yAxis: { type: "value" },
        series: [
          { type: "line", data: [27, 6.97], lastValue: true },
          { type: "line", data: [7, 7], lastValue: true },
        ],
      },
    },
    { renderer: "svg", ssr: true, width: 700, height: 460 },
  );
  chart.getZr().flush();
  return chart
    .getZr()
    .storage.getDisplayList(true)
    .flatMap((element) => {
      const text = (element as { style?: { text?: unknown } }).style?.text;
      if (element.invisible || (text !== "‹number 6.97›" && text !== "‹number 7›")) return [];
      const box = element.getBoundingRect().clone();
      box.applyTransform(element.getComputedTransform());
      return box.x > chart.getWidth() / 2 ? [box.y] : [];
    });
}
