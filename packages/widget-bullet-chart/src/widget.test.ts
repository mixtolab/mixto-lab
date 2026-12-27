import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/bullet-chart.v1.json", import.meta.url), "utf8"),
);

type Data = NonNullable<PageWidget["data"]>;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { measures: [{ name: "total", agg: "sum", field: "venta" }] },
  slots: { value: ["total"] },
};

describe("bullet-chart", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: { parts: { options: {}, data } },
          complete: {
            parts: {
              options: {
                goal: 1000,
                ranges: [400, 800, 1200],
                format: "number",
                decimals: 1,
                abbreviate: "always",
                goodWhen: "down",
                accent: "chart3",
                highlightReached: false,
                showGoal: false,
                showScale: false,
              },
              data: {
                ...data,
                shape: {
                  measures: [
                    { name: "total", agg: "sum", field: "venta" },
                    { name: "meta", agg: "sum", field: "meta" },
                    { name: "malo", agg: "sum", field: "minimo" },
                    { name: "bueno", agg: "sum", field: "maximo" },
                  ],
                },
                slots: { value: ["total"], goal: ["meta"], ranges: ["malo", "bueno"] },
              },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
