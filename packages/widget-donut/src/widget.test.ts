import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(readFileSync(new URL(`../schemas/donut.v${version}.json`, import.meta.url), "utf8"));

type Examples = NonNullable<Parameters<typeof checkWidgetContract>[1]["examples"][1]>;
type Data = NonNullable<PageWidget["data"]>;

const measures = [{ name: "total", agg: "sum" as const, field: "venta" }];
const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { groupBy: ["canal"], measures },
  slots: { category: ["canal"], value: ["total"] },
};

const first: Examples = {
  basic: { parts: { options: {}, data } },
  complete: {
    parts: {
      options: {
        shape: "pie",
        showTotal: false,
        totalLabel: "Venta neta",
        showLegend: false,
        legendValues: "share",
        maxSlices: 12,
        format: "currency",
        decimals: 1,
        abbreviate: "always",
      },
      data,
    },
  },
};

/** Version 2 (ADR 0405) takes those of 1 as they were, and what is only its own. */
const asItWas = (examples: Examples): Examples =>
  Object.fromEntries(
    Object.entries(examples).map(([name, example]) => [
      name,
      { ...example, parts: widget.upgrades[1]?.(example.parts) ?? example.parts },
    ]),
  );

const nested: Examples[string] = {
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
      shape: { groupBy: ["canal", "producto"], measures },
      slots: { category: ["canal"], within: ["producto"], value: ["total"] },
    },
  },
};

describe("donut", () => {
  it("keeps the contract of a widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozenOf(1), 2: frozenOf(2) },
      examples: { 1: first, 2: { ...asItWas(first), nested } },
    });
    expect(report).toEqual([]);
  });
});
