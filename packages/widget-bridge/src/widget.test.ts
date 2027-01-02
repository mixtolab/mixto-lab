import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen: unknown = JSON.parse(
  readFileSync(new URL("../schemas/bridge.v1.json", import.meta.url), "utf8"),
);
const data: NonNullable<PageWidget["data"]> = {
  dataset: "ventas",
  params: {},
  shape: { groupBy: ["canal"], measures: [{ name: "total", agg: "sum", field: "venta" }] },
  slots: { category: ["canal"], value: ["total"] },
};

describe("the bridge", () => {
  it("keeps the contract of a widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: { parts: { options: {}, data } },
          "what is inside each cause": {
            parts: {
              options: {
                goodWhen: "up",
                maxSteps: 8,
                columns: [{ says: "before" }, { says: "part", name: "Peso" }],
              },
              data: {
                ...data,
                shape: { ...data.shape, groupBy: ["linea", "canal"] },
                slots: { category: ["linea"], within: ["canal"], value: ["total"] },
              },
            },
          },
          "some steps": {
            parts: {
              options: {
                order: "given",
                subtotals: [{ after: "Costo", name: "Margen bruto" }],
                nowName: "Resultado",
                fromZero: "always",
                direction: "standing",
              },
              data,
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });

  it("is compared from the start: without it there is no way from one figure to another", () => {
    expect(widget.versions[1]?.startsCompared).toBe(true);
  });
});
