import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(
    readFileSync(new URL(`../schemas/ranking-list.v${version}.json`, import.meta.url), "utf8"),
  );
const frozen = { 1: frozenOf(1), 2: frozenOf(2), 3: frozenOf(3), 4: frozenOf(4) };

type Examples = Parameters<typeof checkWidgetContract>[1]["examples"];

/**
 * Version 2 takes every example of 1 as converted: one made before says no share and no total.
 * Version 3 (ADR 0311) takes those of 2 as they are, and one with its new look. Version 4 (ADR 0366)
 * takes those of 3 with their lines, and one with the new ones.
 */
const upgraded = (examples: Examples): Examples => {
  const two = converted(examples);
  const three = { ...two, compact };
  return { ...examples, 2: two, 3: three, 4: { ...asItWas(three), lines } };
};

/** What the conversion to 4 does: the lines it had, in the order of its data, and green when up. */
const asItWas = (examples: NonNullable<Examples[3]>): NonNullable<Examples[4]> =>
  Object.fromEntries(
    Object.entries(examples).map(([name, example]) => [
      name,
      {
        ...example,
        parts: {
          ...example.parts,
          options: { look: "bars", order: "given", goodWhen: "up", ...example.parts.options },
        },
      },
    ]),
  );

const lines: NonNullable<Examples[4]>[string] = {
  parts: {
    options: {
      order: "lowest",
      barPlace: "beside",
      strongBars: "all",
      rowHeight: "tight",
      differences: "both",
      changeDecimals: 2,
      comparedName: "Plan",
      goodWhen: "down",
      judgeOpenPeriod: true,
    },
    data: {
      dataset: "ventas",
      params: {},
      shape: { groupBy: ["tienda"], measures: [{ name: "ventas", agg: "sum", field: "venta" }] },
      slots: { label: ["tienda"], value: ["ventas"] },
    },
  },
};

const compact: NonNullable<Examples[3]>[string] = {
  parts: {
    options: {
      look: "compact",
      signed: true,
      detailFormat: "percent",
      detailDecimals: 1,
      names: [{ value: "Centro", icon: "building", accent: "chart2" }],
    },
    data: {
      dataset: "ventas",
      params: {},
      shape: {
        groupBy: ["tienda", "zona"],
        measures: [
          { name: "ventas", agg: "sum", field: "venta" },
          { name: "meta", agg: "sum", field: "venta" },
        ],
        sort: [{ field: "ventas", direction: "desc" }],
      },
      slots: { label: ["tienda"], value: ["ventas"], group: ["zona"], detail: ["meta"] },
    },
  },
};

const converted = (examples: Examples): NonNullable<Examples[2]> =>
  Object.fromEntries(
    Object.entries(examples[1] ?? {}).map(([name, example]) => [
      name,
      {
        ...example,
        parts: {
          ...example.parts,
          options: { showShare: false, showTotal: false, ...example.parts.options },
        },
      },
    ]),
  );

type Data = NonNullable<PageWidget["data"]>;

const sum = (name: string) => ({ name, agg: "sum", field: "venta" }) as const;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: {
    groupBy: ["tienda"],
    measures: [sum("ventas")],
    sort: [{ field: "ventas", direction: "desc" }],
  },
  slots: { label: ["tienda"], value: ["ventas"] },
};

describe("ranking-list", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: upgraded({
        1: {
          basic: { parts: { options: {}, data } },
          complete: {
            parts: {
              options: {
                limit: 5,
                format: "currency",
                decimals: 0,
                abbreviate: "never",
                showPosition: true,
                showBar: true,
                showChange: true,
                goodWhen: "down",
                accent: "chart3",
              },
              data: {
                ...data,
                shape: { ...data.shape, measures: [sum("ventas"), sum("ventas_antes")] },
                slots: { label: ["tienda"], value: ["ventas"], against: ["ventas_antes"] },
              },
            },
          },
        },
      }),
    });
    expect(report).toEqual([]);
  });

  it("pide una sola medida de valor: con dos, el ejemplo no pasa", async () => {
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: upgraded({
        1: {
          basic: {
            parts: {
              options: {},
              data: {
                ...data,
                shape: { ...data.shape, measures: [sum("ventas"), sum("tickets")] },
                slots: { label: ["tienda"], value: ["ventas", "tickets"] },
              },
            },
          },
        },
      }),
    });
    expect(report.map((problem) => problem.path)).toEqual([
      "/examples/1/basic/parts/data/slots/value",
      "/examples/2/basic/parts/data/slots/value",
      "/examples/3/basic/parts/data/slots/value",
      "/examples/4/basic/parts/data/slots/value",
    ]);
  });
});
