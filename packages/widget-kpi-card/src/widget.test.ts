import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract, type WidgetExample } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(
    readFileSync(new URL(`../schemas/kpi-card.v${version}.json`, import.meta.url), "utf8"),
  );
const frozen = { 1: frozenOf(1), 2: frozenOf(2), 3: frozenOf(3), 4: frozenOf(4) };

type Data = NonNullable<PageWidget["data"]>;
type Examples = Parameters<typeof checkWidgetContract>[1]["examples"];

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { measures: [{ name: "total", agg: "sum", field: "venta" }] },
  slots: { value: ["total"] },
};

/** Version 3 (ADR 0264): the same examples of 2, and one that compares with another period. */
const withComparison = (examples: Examples): Examples => {
  const three: Record<string, WidgetExample> = {
    ...examples[2],
    compared: {
      parts: {
        options: {},
        data: { ...data, compare: { against: { kind: "previous_period" } } },
      },
    },
  };
  // Version 4 (ADR 0335) keeps the sparkline of those straight, and brings one that curves.
  return {
    ...examples,
    3: three,
    4: { ...straight(three), curved: { parts: { options: { smooth: true }, data } } },
  };
};

/** What the conversion to 4 does with an example: the lines, straight as they were. */
const straight = (all: Readonly<Record<string, WidgetExample>>): Record<string, WidgetExample> =>
  Object.fromEntries(
    Object.entries(all).map(([name, { parts, ...rest }]) => [
      name,
      { ...rest, parts: { ...parts, options: { smooth: false, ...(parts.options as object) } } },
    ]),
  );

describe("kpi-card", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: withComparison({
        1: {
          basic: { parts: { options: {}, data } },
          complete: {
            parts: {
              options: {
                format: "currency",
                decimals: 0,
                abbreviate: "always",
                goodWhen: "down",
                showChange: true,
                showGoal: true,
                showTrend: false,
                accent: "chart3",
              },
              data: {
                ...data,
                shape: {
                  measures: [
                    { name: "total", agg: "sum", field: "venta" },
                    { name: "anterior", agg: "sum", field: "venta" },
                    { name: "meta", agg: "sum", field: "venta" },
                  ],
                },
                slots: { value: ["total"], against: ["anterior"], goal: ["meta"] },
                extra: {
                  trend: {
                    shape: {
                      groupBy: ["dia"],
                      measures: [{ name: "total", agg: "sum", field: "venta" }],
                    },
                    slots: { axis: ["dia"], values: ["total"] },
                  },
                },
              },
            },
          },
        },
        2: {
          basic: { parts: { options: {}, data } },
          complete: {
            parts: {
              options: {
                format: "currency",
                decimals: 0,
                abbreviate: "always",
                goodWhen: "down",
                showChange: true,
                showGoal: true,
                showTrend: false,
                accent: "chart3",
              },
              data: {
                ...data,
                shape: {
                  measures: [
                    { name: "total", agg: "sum", field: "venta" },
                    { name: "anterior", agg: "sum", field: "venta" },
                    { name: "meta", agg: "sum", field: "venta" },
                  ],
                },
                slots: { value: ["total"], against: ["anterior"], goal: ["meta"] },
                extra: {
                  trend: {
                    shape: {
                      groupBy: ["dia"],
                      measures: [{ name: "total", agg: "sum", field: "venta" }],
                    },
                    slots: { axis: ["dia"], values: ["total"] },
                  },
                },
              },
            },
          },
          // Only in version 2: tapping the indicator writes the metric selector.
          selects: {
            parts: {
              options: {},
              data,
              interactions: [
                { on: "select", action: "set_variable", variable: "metrica" },
                {
                  on: "select",
                  action: "set_variable",
                  variable: "elegido",
                  from: { kind: "point", field: "total" },
                },
              ],
            },
            variables: {
              metrica: {
                type: "field",
                label: "Métrica",
                default: "total",
                choices: [{ field: "total" }, { field: "tickets" }],
              },
              elegido: { type: "number", label: "Valor elegido", default: null },
            },
          },
        },
      }),
    });
    expect(report).toEqual([]);
  });
});
