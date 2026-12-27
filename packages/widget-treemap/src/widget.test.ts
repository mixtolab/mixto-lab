import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/treemap.v1.json", import.meta.url), "utf8"),
);

type Data = NonNullable<PageWidget["data"]>;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { groupBy: ["canal"], measures: [{ name: "total", agg: "sum", field: "venta" }] },
  slots: { category: ["canal"], value: ["total"] },
};

describe("treemap", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: { parts: { options: {}, data } },
          complete: {
            parts: {
              options: {
                labels: "share",
                maxItems: 12,
                format: "currency",
                decimals: 1,
                abbreviate: "always",
              },
              data: {
                ...data,
                shape: { ...data.shape, groupBy: ["linea", "canal"] },
                slots: { category: ["linea", "canal"], value: ["total"] },
              },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
