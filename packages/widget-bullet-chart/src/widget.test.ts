import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(
    readFileSync(new URL(`../schemas/bullet-chart.v${version}.json`, import.meta.url), "utf8"),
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

/** Version 2 (ADR 0376) takes those of 1 with the bullet they had, and what is only its own. */
const asItWas = (examples: Examples): Examples =>
  Object.fromEntries(
    Object.entries(examples).map(([name, example]) => [
      name,
      { ...example, parts: widget.upgrades[1]?.(example.parts) ?? example.parts },
    ]),
  );

const first: Examples = {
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
};

const zones: Examples[string] = {
  parts: {
    options: {
      form: "path",
      zones: [
        { name: "Baja", is: "watch" },
        { name: "Buena", from: 15, is: "good" },
        { from: 24, is: "bad" },
      ],
      tint: "all",
      fillOut: false,
      redOut: false,
      showFarthest: false,
      showSummary: false,
      figures: "none",
      showBack: false,
      showCard: false,
    },
    data: {
      ...data,
      shape: { groupBy: ["fecha"], measures: [{ name: "total", agg: "sum", field: "venta" }] },
      slots: { axis: ["fecha"], value: ["total"] },
    },
  },
};

const several: Examples[string] = {
  parts: {
    options: { order: "name", shown: "out", limit: 5 },
    data: {
      ...data,
      shape: {
        groupBy: ["tienda"],
        measures: [
          { name: "total", agg: "sum", field: "venta" },
          { name: "malo", agg: "sum", field: "minimo" },
          { name: "bueno", agg: "sum", field: "maximo" },
        ],
      },
      slots: { label: ["tienda"], value: ["total"], ranges: ["malo", "bueno"] },
    },
  },
};

describe("bullet-chart", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: { 1: first, 2: { ...asItWas(first), zones, several } },
    });
    expect(report).toEqual([]);
  });
});
