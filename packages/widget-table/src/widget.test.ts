import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract, type WidgetExample } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { MAX_COLUMNS } from "./options";

const frozenOf = (version: number): unknown =>
  JSON.parse(readFileSync(new URL(`../schemas/table.v${version}.json`, import.meta.url), "utf8"));
const frozen = { 1: frozenOf(1), 2: frozenOf(2), 3: frozenOf(3), 4: frozenOf(4), 5: frozenOf(5) };

type Data = NonNullable<PageWidget["data"]>;

const sum = (name: string, field = name) => ({ name, agg: "sum", field }) as const;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { groupBy: ["tienda"], measures: [sum("venta")] },
  slots: { columns: ["tienda", "venta"] },
};

const examples = {
  basic: { parts: { options: {}, data } },
  complete: {
    parts: {
      options: {
        columns: [
          { label: "Zona" },
          { label: "Tienda", display: "auto", align: "start" },
          {
            label: "Venta",
            format: "currency",
            decimals: 0,
            display: "bar",
            accent: "chart2",
            rules: [{ when: "below", value: 0, tone: "danger" }],
          },
          { label: "Variación", display: "change", against: 0, goodWhen: "up" },
          { label: "Tendencia", display: "trend" },
        ],
        abbreviate: "never",
        rows: "pages",
        pageSize: 50,
        height: "tall",
        phone: "pinned",
        pinFirst: true,
        sortable: true,
        showTotals: true,
        chooseColumns: false,
        expanded: true,
      },
      data: {
        ...data,
        shape: {
          groupBy: ["zona", "tienda"],
          measures: [sum("venta"), sum("venta_antes")],
        },
        slots: {
          columns: ["zona", "tienda", "venta", "venta", "venta"],
          against: ["venta_antes"],
        },
        extra: {
          totals: {
            shape: { measures: [sum("venta")] },
            slots: { values: ["venta"] },
          },
          groups: {
            shape: { groupBy: ["zona"], measures: [sum("venta")] },
            slots: { key: ["zona"], values: ["venta"] },
          },
          trend: {
            shape: { groupBy: ["tienda", "dia"], measures: [sum("venta")] },
            slots: { key: ["tienda"], axis: ["dia"], values: ["venta"] },
          },
        },
      },
    },
  },
};

const states = {
  parts: {
    options: {
      columns: [
        {
          display: "status",
          marks: [{ value: "Centro", tone: "success", icon: "check" }],
        },
        { display: "progress", full: 100 },
      ],
    },
    data,
  },
};

/** Lo que hace la conversión a la 4 con un ejemplo: la barra, apagada si no dijo otra cosa. */
function withoutBars(all: Readonly<Record<string, WidgetExample>>) {
  return Object.fromEntries(
    Object.entries(all).map(([name, { parts }]) => [
      name,
      { parts: { ...parts, options: { bars: false, ...(parts.options as object) } } },
    ]),
  );
}

/** Version 5 takes the examples of 4 as converted: no icons on the names of a table made before. */
function withoutIcons(all: Record<string, WidgetExample>) {
  return Object.fromEntries(
    Object.entries(all).map(([name, { parts }]) => [
      name,
      { parts: { ...parts, options: { headerIcons: false, ...(parts.options as object) } } },
    ]),
  );
}

describe("table", () => {
  it("pasa la suite del contrato de widget", async () => {
    // Lo de la versión 2 con sus tres opciones apagadas: vale igual en la 3.
    const fixed = {
      parts: { options: { search: false, columnFilters: false, selectable: false }, data },
    };
    const version4 = {
      ...withoutBars({ ...examples, fixed, states }),
      compared: {
        parts: {
          options: {},
          data: { ...data, compare: { against: { kind: "previous_period" as const } } },
        },
      },
    };
    const report = await checkWidgetContract(widget, {
      frozen,
      // Las opciones nuevas de la versión 2 tienen valor de fábrica: los ejemplos de la 1 valen
      // igual en la 2, y uno más las apaga.
      examples: {
        1: examples,
        2: { ...examples, fixed },
        // La 3 suma estados y avance por columna.
        3: { ...examples, fixed, states },
        // La conversión a la 4 apaga la barra: sus ejemplos la traen apagada.
        4: version4,
        5: {
          ...withoutIcons(version4),
          marked: {
            parts: {
              options: { columns: [{ display: "tile" }, { display: "avatar" }] },
              data: { ...data, slots: { columns: ["tienda", "venta"] } },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });

  it("admite hasta el tope de columnas y no una más", async () => {
    const fields = (count: number) => Array.from({ length: count }, (_, i) => `v${i}`);
    const example = (count: number) => ({
      parts: {
        options: {},
        data: {
          ...data,
          shape: { measures: fields(count).map((name) => sum(name)) },
          slots: { columns: fields(count) },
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
          4: withoutBars({ basic: example(count) }),
          5: withoutIcons(withoutBars({ basic: example(count) })),
        },
      });
    expect(await run(MAX_COLUMNS)).toEqual([]);
    const over = await run(MAX_COLUMNS + 1);
    expect(over.map((problem) => problem.path)).toEqual([
      "/examples/1/basic/parts/data/slots/columns",
      "/examples/2/basic/parts/data/slots/columns",
      "/examples/3/basic/parts/data/slots/columns",
      "/examples/4/basic/parts/data/slots/columns",
      "/examples/5/basic/parts/data/slots/columns",
    ]);
  });
});
