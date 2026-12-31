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

/** What the conversion to 3 writes on a page that was made before it. */
const BEFORE = {
  figures: "axis",
  headline: "none",
  differences: "none",
  rest: "bar",
  fill: "full",
  lastInFull: false,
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
    const second: Record<string, WidgetExample> = {
      ...first,
      bySign: {
        parts: {
          options: { bySign: true, showValueAxis: false, note: "over or short of goal" },
          data,
        },
      },
    };
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozenOf(1), 2: frozenOf(2), 3: frozenOf(3) },
      examples: {
        1: first,
        // The new options go off: every example of 1 is valid the same in 2.
        2: second,
        // One made before keeps its look: its axis, its colors and its bar for the others.
        3: {
          ...Object.fromEntries(
            Object.entries(second).map(([name, example]) => [
              name,
              {
                ...example,
                parts: { ...example.parts, options: { ...BEFORE, ...example.parts.options } },
              },
            ]),
          ),
          plain: { parts: { options: {}, data } },
          compared: {
            parts: {
              options: { goodWhen: "down", differences: "percent", comparedName: "the plan" },
              data: { ...data, compare: { against: { kind: "previous_period" } } },
            },
          },
          limited: {
            parts: {
              options: {
                headline: "met",
                limitMoves: true,
                references: [{ label: "Most", kind: "value", value: 30 }],
              },
              data,
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
