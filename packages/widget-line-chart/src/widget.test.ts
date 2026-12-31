import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(
    readFileSync(new URL(`../schemas/line-chart.v${version}.json`, import.meta.url), "utf8"),
  );

type Data = NonNullable<PageWidget["data"]>;
type Examples = Parameters<typeof checkWidgetContract>[1]["examples"];

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { groupBy: ["dia"], measures: [{ name: "total", agg: "sum", field: "venta" }] },
  slots: { axis: ["dia"], values: ["total"] },
};

/** Version 2 (ADR 0264): the examples of 1 and one that compares with another period. */
const withComparison = (examples: Examples): Examples => ({
  ...examples,
  2: {
    // What the conversion does with each: without a chosen fill, it stays without.
    ...Object.fromEntries(
      Object.entries(examples[1] ?? {}).map(([name, example]) => [
        name,
        {
          ...example,
          parts: { ...example.parts, options: { area: "none", ...example.parts.options } },
        },
      ]),
    ),
    compared: {
      parts: {
        options: {},
        data: { ...data, compare: { against: { kind: "previous_period" } } },
      },
    },
  },
});

/** Version 3 takes every example of 2 as converted, and one with a muted line and a goal. */
const withStyles = (examples: Examples): Examples => ({
  ...examples,
  3: {
    ...Object.fromEntries(
      Object.entries(examples[2] ?? {}).map(([name, example]) => [
        name,
        {
          ...example,
          parts: {
            ...example.parts,
            options: { endValues: false, fromZero: true, ...example.parts.options },
          },
        },
      ]),
    ),
    styled: { parts: { options: { styles: ["solid", "muted", "target"] }, data } },
  },
});

/** Version 4 takes every example of 3 as converted: without a chosen fill, with the one it had. */
const withoutFill = (examples: Examples): Examples => ({
  ...examples,
  4: {
    ...Object.fromEntries(
      Object.entries(examples[3] ?? {}).map(([name, example]) => [
        name,
        {
          ...example,
          parts: { ...example.parts, options: { area: "filled", ...example.parts.options } },
        },
      ]),
    ),
    plain: { parts: { options: {}, data } },
  },
});

/** Version 5 takes every example of 4 as it is, and one with a color chosen for its second line. */
const withColors = (examples: Examples): Examples => ({
  ...examples,
  5: { ...examples[4], colored: { parts: { options: { colors: ["auto", "chart5"] }, data } } },
});

describe("line-chart", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozenOf(1), 2: frozenOf(2), 3: frozenOf(3), 4: frozenOf(4), 5: frozenOf(5) },
      examples: withColors(
        withoutFill(
          withStyles(
            withComparison({
              1: {
                basic: { parts: { options: {}, data } },
                complete: {
                  parts: {
                    options: {
                      area: "filled",
                      names: ["Venta neta"],
                      showLegend: false,
                      format: "currency",
                      decimals: 0,
                      abbreviate: "always",
                      references: [{ label: "Meta", kind: "value", value: 100 }],
                      valueBands: [{ label: "Sano", from: 10, to: 20 }],
                      periodBands: [{ label: "Feria", from: "2026-03-02", to: "2026-03-04" }],
                      annotations: [{ label: "Pico", at: "2026-03-03", series: 0 }],
                    },
                    data: {
                      ...data,
                      shape: {
                        groupBy: ["dia"],
                        measures: [
                          { name: "total", agg: "sum", field: "venta" },
                          { name: "plan", agg: "sum", field: "meta" },
                        ],
                      },
                      slots: { axis: ["dia"], values: ["total"], projection: ["plan"] },
                    },
                  },
                },
              },
            }),
          ),
        ),
      ),
    });
    expect(report).toEqual([]);
  });
});
