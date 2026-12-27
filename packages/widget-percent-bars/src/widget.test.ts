import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/percent-bars.v1.json", import.meta.url), "utf8"),
);

type Data = NonNullable<PageWidget["data"]>;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: {
    groupBy: ["tienda"],
    measures: [
      { name: "contado", agg: "sum", field: "venta" },
      { name: "credito", agg: "sum", field: "venta" },
    ],
  },
  slots: { category: ["tienda"], values: ["contado", "credito"] },
};

describe("percent-bars", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: { parts: { options: {}, data } },
          complete: {
            parts: {
              options: {
                orientation: "vertical",
                showLegend: false,
                showLabels: true,
                maxCategories: 20,
                maxSeries: 4,
              },
              data: {
                ...data,
                shape: {
                  groupBy: ["tienda", "canal"],
                  measures: [{ name: "total", agg: "sum", field: "venta" }],
                },
                slots: { category: ["tienda"], series: ["canal"], values: ["total"] },
              },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
