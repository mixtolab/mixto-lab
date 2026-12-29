import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { MAX_INDICATORS } from "./options";

const frozenOf = (version: number): unknown =>
  JSON.parse(readFileSync(new URL(`../schemas/kpi-row.v${version}.json`, import.meta.url), "utf8"));
const frozen = { 1: frozenOf(1), 2: frozenOf(2), 3: frozenOf(3), 4: frozenOf(4) };

type Data = NonNullable<PageWidget["data"]>;
type Examples = Parameters<typeof checkWidgetContract>[1]["examples"];

const sum = (name: string) => ({ name, agg: "sum", field: "venta" }) as const;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { measures: [sum("ventas"), sum("tickets")] },
  slots: { values: ["ventas", "tickets"] },
};

/** La versión 3 (ADR 0264): los mismos ejemplos de la 2, y uno que compara con otro período. */
const withComparison = (examples: Examples): Examples => {
  const three = comparing(examples);
  return {
    ...examples,
    3: three,
    4: {
      // The contract wants every example of 3, converted, among those of 4.
      ...upgraded(three),
      withGoals: {
        parts: {
          options: { highlightFirst: false },
          data: {
            ...data,
            shape: { measures: [sum("ventas"), sum("tickets"), sum("meta")] },
            slots: { values: ["ventas", "tickets"], goal: ["meta"] },
          },
        },
      },
    },
  };
};

const upgraded = (examples: NonNullable<Examples[3]>): NonNullable<Examples[4]> =>
  Object.fromEntries(
    Object.entries(examples).map(([name, example]) => [
      name,
      {
        ...example,
        parts: { ...example.parts, options: { highlightFirst: false, ...example.parts.options } },
      },
    ]),
  );

const comparing = (examples: Examples): NonNullable<Examples[3]> => ({
  ...examples[2],
  compared: {
    parts: {
      options: {},
      data: { ...data, compare: { against: { kind: "previous_period" } } },
    },
  },
  trended: {
    parts: {
      options: { showTrend: true },
      data: {
        ...data,
        extra: {
          trend: {
            shape: { groupBy: ["dia"], measures: [sum("ventas"), sum("tickets")] },
            slots: { axis: ["dia"], values: ["ventas", "tickets"] },
          },
        },
      },
    },
  },
});

describe("kpi-row", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: withComparison({
        1: {
          basic: { parts: { options: {}, data } },
          complete: {
            parts: {
              options: {
                indicators: [
                  { label: "Venta neta", goodWhen: "up", format: "currency", decimals: 0 },
                  { label: "Devoluciones", goodWhen: "down" },
                ],
                abbreviate: "never",
                showChange: true,
                dividers: false,
              },
              data: {
                ...data,
                shape: {
                  measures: [
                    sum("ventas"),
                    sum("tickets"),
                    sum("ventas_antes"),
                    sum("tickets_antes"),
                  ],
                },
                slots: {
                  values: ["ventas", "tickets"],
                  against: ["ventas_antes", "tickets_antes"],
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
                indicators: [
                  { label: "Venta neta", goodWhen: "up", format: "currency", decimals: 0 },
                  { label: "Devoluciones", goodWhen: "down" },
                ],
                abbreviate: "never",
                showChange: true,
                dividers: false,
              },
              data: {
                ...data,
                shape: {
                  measures: [
                    sum("ventas"),
                    sum("tickets"),
                    sum("ventas_antes"),
                    sum("tickets_antes"),
                  ],
                },
                slots: {
                  values: ["ventas", "tickets"],
                  against: ["ventas_antes", "tickets_antes"],
                },
              },
            },
          },
          // Solo en la versión 2: el toque en el indicador escribe el selector de métrica.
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
                  from: { kind: "point", field: "ventas" },
                },
              ],
            },
            variables: {
              metrica: {
                type: "field",
                label: "Métrica",
                default: "ventas",
                choices: [{ field: "ventas" }, { field: "tickets" }],
              },
              elegido: { type: "number", label: "Valor elegido", default: null },
            },
          },
        },
      }),
    });
    expect(report).toEqual([]);
  });

  it("admite hasta el tope de indicadores y no uno más", async () => {
    const fields = (count: number) => Array.from({ length: count }, (_, i) => `v${i}`);
    const example = (count: number) => ({
      parts: {
        options: {},
        data: {
          ...data,
          shape: { measures: fields(count).map((name) => sum(name)) },
          slots: { values: fields(count) },
        },
      },
    });
    const run = (count: number) =>
      checkWidgetContract(widget, {
        frozen,
        examples: {
          1: { basic: example(count) },
          2: { basic: example(count) },
          3: { basic: example(count) },
          4: { basic: upgraded({ basic: example(count) }).basic as ReturnType<typeof example> },
        },
      });
    expect(await run(MAX_INDICATORS)).toEqual([]);
    const over = await run(MAX_INDICATORS + 1);
    expect(over.map((problem) => problem.path)).toEqual([
      "/examples/1/basic/parts/data/slots/values",
      "/examples/2/basic/parts/data/slots/values",
      "/examples/3/basic/parts/data/slots/values",
      "/examples/4/basic/parts/data/slots/values",
    ]);
  });
});

describe("kpi-row, version 4", () => {
  it("keeps a row made before at one size: nothing leads it on its own", () => {
    const upgraded = widget.upgrades[3]?.({ options: { dividers: false } } as never);
    expect(upgraded?.options).toEqual({ highlightFirst: false, dividers: false });
  });
});
