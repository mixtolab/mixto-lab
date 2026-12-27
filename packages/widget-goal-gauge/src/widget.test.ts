import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/goal-gauge.v1.json", import.meta.url), "utf8"),
);

type Data = NonNullable<PageWidget["data"]>;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { measures: [{ name: "total", agg: "sum", field: "venta" }] },
  slots: { value: ["total"] },
};

describe("goal-gauge", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: { parts: { options: { goal: 5000 }, data } },
          complete: {
            parts: {
              options: {
                goal: 1000,
                format: "number",
                decimals: 1,
                abbreviate: "always",
                showValue: false,
                accent: "chart2",
                highlightReached: false,
              },
              data: {
                ...data,
                shape: {
                  measures: [
                    { name: "total", agg: "sum", field: "venta" },
                    { name: "meta", agg: "sum", field: "venta" },
                  ],
                },
                slots: { value: ["total"], goal: ["meta"] },
              },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
