import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(
    readFileSync(new URL(`../schemas/goal-gauge.v${version}.json`, import.meta.url), "utf8"),
  );
const frozen = { 1: frozenOf(1), 2: frozenOf(2) };

type Examples = NonNullable<Parameters<typeof checkWidgetContract>[1]["examples"][1]>;

type Data = NonNullable<PageWidget["data"]>;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { measures: [{ name: "total", agg: "sum", field: "venta" }] },
  slots: { value: ["total"] },
};

/** Version 2 (ADR 0367) takes those of 1 with the thin arc they had, and one along its dates. */
const asItWas = (examples: Examples): Examples =>
  Object.fromEntries(
    Object.entries(examples).map(([name, example]) => [
      name,
      {
        ...example,
        parts: { ...example.parts, options: { form: "plain", ...example.parts.options } },
      },
    ]),
  );

const dated: Examples[string] = {
  parts: {
    options: {
      form: "path",
      fill: false,
      goalName: "Presupuesto",
      target: "limit",
      goalRows: "each",
      until: "year",
      showPace: false,
      close: "last",
      showRange: false,
      showSummary: false,
      lead: "share",
      figures: "axis",
      showCard: false,
    },
    data: {
      ...data,
      shape: {
        groupBy: ["fecha"],
        measures: [
          { name: "total", agg: "sum", field: "venta" },
          { name: "meta", agg: "sum", field: "venta" },
        ],
      },
      slots: { axis: ["fecha"], value: ["total"], goal: ["meta"] },
    },
  },
};

const first: Examples = {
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
};

describe("goal-gauge", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: { 1: first, 2: { ...asItWas(first), dated } },
    });
    expect(report).toEqual([]);
  });
});
