import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/declarative-chart.v1.json", import.meta.url), "utf8"),
);

type Data = NonNullable<PageWidget["data"]>;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: {
    groupBy: ["dia"],
    measures: [
      { name: "total", agg: "sum", field: "venta" },
      { name: "plan", agg: "sum", field: "meta" },
    ],
  },
  slots: { axis: ["dia"], values: ["total", "plan"] },
};

describe("declarative-chart", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: {
            parts: {
              options: { layers: [{ kind: "bar" }] },
              data: { ...data, slots: { axis: ["dia"], values: ["total"] } },
            },
          },
          complete: {
            parts: {
              options: {
                layers: [
                  { kind: "area", name: "Venta neta", stack: "venta" },
                  { kind: "line", name: "Plan" },
                ],
                format: "currency",
                decimals: 0,
                abbreviate: "always",
                references: [{ label: "Meta", kind: "value", value: 100 }],
                valueBands: [{ label: "Sano", from: 10, to: 20 }],
                periodBands: [{ label: "Feria", from: "2026-03-02", to: "2026-03-04" }],
                annotations: [{ label: "Pico", at: "2026-03-03", series: 1 }],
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
