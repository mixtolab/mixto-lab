import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(
    readFileSync(new URL(`../schemas/percent-bars.v${version}.json`, import.meta.url), "utf8"),
  );

type Examples = NonNullable<Parameters<typeof checkWidgetContract>[1]["examples"][1]>;
type Data = NonNullable<PageWidget["data"]>;

const total = [{ name: "total", agg: "sum" as const, field: "venta" }];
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
const bySeries: Data = {
  ...data,
  shape: { groupBy: ["tienda", "canal"], measures: total },
  slots: { category: ["tienda"], series: ["canal"], values: ["total"] },
};

const first: Examples = {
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
      data: bySeries,
    },
  },
};

/** Version 2 (ADR 0441) takes those of 1 as they were, and what is only its own. */
const asItWas = (examples: Examples): Examples =>
  Object.fromEntries(
    Object.entries(examples).map(([name, example]) => [
      name,
      { ...example, parts: widget.upgrades[1]?.(example.parts) ?? example.parts },
    ]),
  );

const own: Examples = {
  "a single bar": {
    parts: {
      options: {
        says: "change",
        goodWhen: "up",
        facts: [{ says: "up", name: "La que empuja" }, { says: "down" }],
        columns: [{ says: "value" }, { says: "change", name: "Contra el plan" }],
        names: [{ value: "Web", accent: "chart3" }],
      },
      data: {
        ...data,
        shape: { groupBy: ["canal"], measures: total },
        slots: { category: ["canal"], values: ["total"] },
      },
    },
  },
  several: {
    parts: {
      options: {
        subject: "Web",
        against: "change",
        maxBars: 8,
        figures: [{ says: "value" }, { says: "points", name: "Contra el plan" }],
      },
      data: bySeries,
    },
  },
};

describe("percent-bars", () => {
  it("keeps the contract of a widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozenOf(1), 2: frozenOf(2) },
      examples: { 1: first, 2: { ...asItWas(first), ...own } },
    });
    expect(report).toEqual([]);
  });
});
