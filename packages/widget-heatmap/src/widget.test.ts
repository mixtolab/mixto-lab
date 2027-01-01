import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(readFileSync(new URL(`../schemas/heatmap.v${version}.json`, import.meta.url), "utf8"));
const frozen = { 1: frozenOf(1), 2: frozenOf(2) };

type Examples = NonNullable<Parameters<typeof checkWidgetContract>[1]["examples"][1]>;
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

const first: Examples = {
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
};

/** Version 2 (ADR 0396) takes those of 1 as they were, and what is only its own. */
const asItWas = (examples: Examples): Examples =>
  Object.fromEntries(
    Object.entries(examples).map(([name, example]) => [
      name,
      { ...example, parts: widget.upgrades[1]?.(example.parts) ?? example.parts },
    ]),
  );

const measures = [{ name: "media", agg: "avg" as const, field: "venta" }];
const averages: Examples[string] = {
  parts: {
    options: { paint: "under", limit: 85, painted: "under", mark: "low", order: "figure" },
    data: {
      ...data,
      shape: { groupBy: ["tienda", "canal"], measures },
      slots: { x: ["tienda"], y: ["canal"], value: ["media"] },
      extra: {
        rows: {
          shape: { groupBy: ["canal"], measures },
          slots: { y: ["canal"], value: ["media"] },
        },
        columns: {
          shape: { groupBy: ["tienda"], measures },
          slots: { x: ["tienda"], value: ["media"] },
        },
        whole: { shape: { measures }, slots: { value: ["media"] } },
      },
    },
  },
};

describe("heatmap", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: { 1: first, 2: { ...asItWas(first), averages } },
    });
    expect(report).toEqual([]);
  });
});
