import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(readFileSync(new URL(`../schemas/scatter.v${version}.json`, import.meta.url), "utf8"));
const frozen = { 1: frozenOf(1), 2: frozenOf(2) };

type Examples = NonNullable<Parameters<typeof checkWidgetContract>[1]["examples"][1]>;
type Data = NonNullable<PageWidget["data"]>;

const measures = [
  { name: "trafico", agg: "sum", field: "tickets" },
  { name: "total", agg: "sum", field: "venta" },
] as const;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { groupBy: ["tienda"], measures: [...measures] },
  slots: { x: ["trafico"], y: ["total"] },
};
const grouped: Data = {
  ...data,
  shape: { groupBy: ["tienda", "canal"], measures: [...measures] },
  slots: { x: ["trafico"], y: ["total"], label: ["tienda"], group: ["canal"] },
};

const first: Examples = {
  basic: { parts: { options: {}, data } },
  complete: {
    parts: {
      options: {
        xLine: "value",
        yLine: "median",
        xValue: 1200,
        yValue: null,
        topRight: "Estrellas",
        topLeft: "Promesas",
        bottomLeft: "Dudas",
        bottomRight: "Rentables",
        showCounts: false,
        showLegend: false,
        xDecimals: 0,
        yDecimals: 1,
        maxPoints: 200,
        maxGroups: 4,
      },
      data: grouped,
    },
  },
};

/** Version 2 (ADR 0413) takes those of 1 as they were, and what is only its own. */
const asItWas = (examples: Examples): Examples =>
  Object.fromEntries(
    Object.entries(examples).map(([name, example]) => [
      name,
      { ...example, parts: widget.upgrades[1]?.(example.parts) ?? example.parts },
    ]),
  );

const usual: Examples[string] = {
  parts: {
    options: {
      normal: "center",
      band: "wide",
      least: 12,
      overColor: "high",
      facts: [{ says: "most", name: "La más lejana" }, { says: "typical" }],
      list: "under",
      groupFigures: [{ says: "strip" }, { says: "out", name: "Fuera" }],
      yScale: "times",
      xFormat: "currency",
    },
    data: grouped,
  },
};

describe("scatter", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: { 1: first, 2: { ...asItWas(first), usual } },
    });
    expect(report).toEqual([]);
  });
});
