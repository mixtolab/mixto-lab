import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract, type WidgetExample } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { MAX_INDICATORS, MAX_INDICATORS_BEFORE } from "./options";

const frozenOf = (version: number): unknown =>
  JSON.parse(readFileSync(new URL(`../schemas/kpi-row.v${version}.json`, import.meta.url), "utf8"));
const frozen = {
  1: frozenOf(1),
  2: frozenOf(2),
  3: frozenOf(3),
  4: frozenOf(4),
  5: frozenOf(5),
  6: frozenOf(6),
  7: frozenOf(7),
};

type Data = NonNullable<PageWidget["data"]>;
type Examples = Parameters<typeof checkWidgetContract>[1]["examples"];

const sum = (name: string) => ({ name, agg: "sum", field: "venta" }) as const;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { measures: [sum("ventas"), sum("tickets")] },
  slots: { values: ["ventas", "tickets"] },
};

/** Version 3 (ADR 0264): the same examples of 2, and one that compares with another period. */
const withComparison = (examples: Examples): Examples => {
  const three = comparing(examples);
  const four: NonNullable<Examples[4]> = {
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
  };
  // Version 5 (ADR 0311) takes them as they are, and brings the strip with what it counts.
  const five = { ...four, strip };
  // Version 6 (ADR 0339) keeps the mini trends of those straight, and brings one that curves.
  const curved = { parts: { options: { smooth: true }, data } };
  const six = { ...straight(five), curved };
  // Version 7 (ADR 0422) keeps them large, and brings one born as a strip.
  const born = { parts: { options: {}, data } };
  return { ...examples, 3: three, 4: four, 5: five, 6: six, 7: { ...large(six), born } };
};

/** What the conversion to 6 does with an example: the lines, straight as they were. */
const straight = (all: Readonly<Record<string, WidgetExample>>): Record<string, WidgetExample> =>
  Object.fromEntries(
    Object.entries(all).map(([name, { parts, ...rest }]) => [
      name,
      { ...rest, parts: { ...parts, options: { smooth: false, ...(parts.options as object) } } },
    ]),
  );

/** What the conversion to 7 does with an example: one that did not say how it looked keeps it. */
const large = (all: Readonly<Record<string, WidgetExample>>): Record<string, WidgetExample> =>
  Object.fromEntries(
    Object.entries(all).map(([name, { parts, ...rest }]) => [
      name,
      { ...rest, parts: { ...parts, options: { look: "row", ...(parts.options as object) } } },
    ]),
  );

const strip: WidgetExample = {
  parts: {
    options: {
      look: "strip",
      indicators: [
        { label: "Venta", icon: "money" },
        { icon: "target", gap: 0, gapDecimals: 0 },
      ],
      members: { label: "Tiendas con meta", icon: "store" },
      steps: { label: "Semanas con meta", icon: "calendar" },
    },
    data: {
      ...data,
      shape: { measures: [sum("ventas"), sum("tickets"), sum("falta")] },
      slots: { values: ["ventas", "tickets"], gap: ["falta"] },
      extra: {
        members: {
          shape: { groupBy: ["tienda"], measures: [sum("ventas"), sum("meta")] },
          slots: { name: ["tienda"], value: ["ventas"], goal: ["meta"] },
        },
        steps: {
          shape: { groupBy: ["semana"], measures: [sum("ventas"), sum("meta")] },
          slots: { axis: ["semana"], value: ["ventas"], goal: ["meta"] },
        },
      },
    },
  },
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
          5: { basic: upgraded({ basic: example(count) }).basic as ReturnType<typeof example> },
          6: straight(upgraded({ basic: example(count) })),
          7: large(straight(upgraded({ basic: example(count) }))),
        },
      });
    expect(await run(MAX_INDICATORS_BEFORE)).toEqual([]);
    const over = await run(MAX_INDICATORS_BEFORE + 1);
    expect(over.map((problem) => problem.path)).toEqual([
      "/examples/1/basic/parts/data/slots/values",
      "/examples/2/basic/parts/data/slots/values",
      "/examples/3/basic/parts/data/slots/values",
      "/examples/4/basic/parts/data/slots/values",
      "/examples/5/basic/parts/data/slots/values",
      "/examples/6/basic/parts/data/slots/values",
    ]);
    // Since version 7 there is place for twelve.
    const last = async (count: number) =>
      (await run(count)).filter((problem) => problem.path.startsWith("/examples/7/"));
    expect(await last(MAX_INDICATORS)).toEqual([]);
    expect((await last(MAX_INDICATORS + 1)).map((problem) => problem.path)).toEqual([
      "/examples/7/basic/parts/data/slots/values",
    ]);
  });
});

describe("kpi-row, version 7", () => {
  it("is born as a strip, and keeps how one made before looked", () => {
    expect(widget.versions[7]?.options.parse({})).toMatchObject({ look: "strip" });
    const before = (options: object) => widget.upgrades[6]?.({ options } as never)?.options;
    expect(before({ dividers: false })).toEqual({ look: "row", dividers: false });
    expect(before({ look: "strip" })).toEqual({ look: "strip" });
  });
});

describe("kpi-row, version 4", () => {
  it("keeps a row made before at one size: nothing leads it on its own", () => {
    const upgraded = widget.upgrades[3]?.({ options: { dividers: false } } as never);
    expect(upgraded?.options).toEqual({ highlightFirst: false, dividers: false });
  });
});
