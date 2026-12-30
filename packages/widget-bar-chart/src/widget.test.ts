import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract, type WidgetExample } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(
    readFileSync(new URL(`../schemas/bar-chart.v${version}.json`, import.meta.url), "utf8"),
  );

type Data = NonNullable<PageWidget["data"]>;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { groupBy: ["dia"], measures: [{ name: "total", agg: "sum", field: "venta" }] },
  slots: { axis: ["dia"], values: ["total"] },
};

describe("bar-chart", () => {
  it("pasa la suite del contrato de widget", async () => {
    const first: Record<string, WidgetExample> = {
      basic: { parts: { options: {}, data } },
      complete: {
        parts: {
          options: {
            stacked: true,
            horizontal: true,
            names: ["Venta neta"],
            showLegend: false,
            format: "currency",
            decimals: 0,
            abbreviate: "always",
            references: [{ label: "Meta", kind: "value", value: 100 }],
            valueBands: [{ label: "Sano", from: 10, to: 20 }],
            periodBands: [{ label: "Feria", from: "2026-03-02", to: "2026-03-04" }],
            annotations: [{ label: "Pico", at: "2026-03-03", series: 0 }],
          },
          data: {
            ...data,
            shape: {
              groupBy: ["dia"],
              measures: [
                { name: "total", agg: "sum", field: "venta" },
                { name: "plan", agg: "sum", field: "meta" },
              ],
            },
            slots: { axis: ["dia"], values: ["total", "plan"] },
          },
        },
      },
    };
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozenOf(1), 2: frozenOf(2) },
      examples: {
        1: first,
        // The new options go off: every example of 1 is valid the same in 2.
        2: {
          ...first,
          bySign: {
            parts: {
              options: { bySign: true, showValueAxis: false, note: "over or short of goal" },
              data,
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
