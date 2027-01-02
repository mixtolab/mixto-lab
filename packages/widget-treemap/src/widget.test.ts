import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(readFileSync(new URL(`../schemas/treemap.v${version}.json`, import.meta.url), "utf8"));

type Examples = NonNullable<Parameters<typeof checkWidgetContract>[1]["examples"][1]>;
type Data = NonNullable<PageWidget["data"]>;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { groupBy: ["canal"], measures: [{ name: "total", agg: "sum", field: "venta" }] },
  slots: { category: ["canal"], value: ["total"] },
};
const nested: Data = {
  ...data,
  shape: { ...data.shape, groupBy: ["linea", "canal"] },
  slots: { category: ["linea", "canal"], value: ["total"] },
};

const first: Examples = {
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
      data: nested,
    },
  },
};

/** Version 2 (ADR 0442) takes those of 1 as they were, and what is only its own. */
const asItWas = (examples: Examples): Examples =>
  Object.fromEntries(
    Object.entries(examples).map(([name, example]) => [
      name,
      { ...example, parts: widget.upgrades[1]?.(example.parts) ?? example.parts },
    ]),
  );

const own: Examples = {
  "what moved each one": {
    parts: {
      options: {
        says: "change",
        goodWhen: "up",
        figures: [{ says: "value" }, { says: "percent" }],
        facts: [{ says: "up", name: "La que empuja" }, { says: "down" }],
        names: [{ value: "Web", accent: "chart3" }],
        maxParts: 20,
      },
      data,
    },
  },
  "inside each part": {
    parts: {
      options: { titles: [{ says: "value" }, { says: "share" }], gather: false },
      data: nested,
    },
  },
};

describe("treemap", () => {
  it("keeps the contract of a widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozenOf(1), 2: frozenOf(2) },
      examples: { 1: first, 2: { ...asItWas(first), ...own } },
    });
    expect(report).toEqual([]);
  });
});
