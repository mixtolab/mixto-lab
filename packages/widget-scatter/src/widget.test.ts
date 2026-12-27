import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/scatter.v1.json", import.meta.url), "utf8"),
);

type Data = NonNullable<PageWidget["data"]>;

const measures = [
  { name: "trafico", agg: "sum", field: "tickets" },
  { name: "total", agg: "sum", field: "venta" },
] as const;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { groupBy: ["tienda"], measures: [...measures] },
  slots: { x: ["trafico"], y: ["total"] },
};

describe("scatter", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: { parts: { options: {}, data } },
          complete: {
            parts: {
              options: {
                xLine: "value",
                yLine: "median",
                xValue: 1200,
                yValue: null,
                topRight: "Estrellas",
                topLeft: "Promesas",
                bottomLeft: "Dudas",
                bottomRight: "Rentables",
                showCounts: false,
                showLegend: false,
                xDecimals: 0,
                yDecimals: 1,
                maxPoints: 200,
                maxGroups: 4,
              },
              data: {
                ...data,
                shape: { groupBy: ["tienda", "canal"], measures: [...measures] },
                slots: { x: ["trafico"], y: ["total"], label: ["tienda"], group: ["canal"] },
              },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
