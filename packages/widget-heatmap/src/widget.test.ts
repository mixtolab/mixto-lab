import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/heatmap.v1.json", import.meta.url), "utf8"),
);

type Data = NonNullable<PageWidget["data"]>;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: {
    groupBy: ["tienda", "canal"],
    measures: [{ name: "total", agg: "sum", field: "venta" }],
  },
  slots: { x: ["tienda"], y: ["canal"], value: ["total"] },
};

describe("heatmap", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: { parts: { options: {}, data } },
          complete: {
            parts: {
              options: {
                showValues: true,
                showScale: false,
                scaleFrom: "zero",
                maxColumns: 12,
                maxRows: 7,
                format: "number",
                decimals: 0,
                abbreviate: "never",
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
