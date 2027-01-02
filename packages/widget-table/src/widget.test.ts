import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract, type WidgetExample } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { MAX_COLUMNS } from "./options";

const frozenOf = (version: number): unknown =>
  JSON.parse(readFileSync(new URL(`../schemas/table.v${version}.json`, import.meta.url), "utf8"));
const frozen = Object.fromEntries(
  [1, 2, 3, 4, 5, 6, 7, 8, 9].map((version) => [version, frozenOf(version)]),
);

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

/** Version 6 (ADR 0311): the quiet look, with its views, and a tap on a row that chooses it. */
const quiet: WidgetExample = {
  parts: {
    options: {
      look: "plain",
      showHeader: false,
      views: [{ label: "Short", column: 1, when: "below", value: 0 }],
      columns: [
        { display: "glyph", names: [{ value: "Centro", icon: "building", accent: "chart2" }] },
        {
          signed: true,
          toneBy: 0,
          display: "progress",
          upTo: 1.25,
          rules: [{ when: "below", value: 0.95, tone: "danger", label: "Behind" }],
        },
      ],
    },
    data,
    interactions: [
      {
        on: "select",
        action: "set_variable",
        variable: "elegida",
        from: { kind: "point", field: "tienda" },
      },
    ],
  },
  variables: { elegida: { type: "text", label: "Elegida", default: null } },
};

/** What the conversion to 4 does with an example: the bar, off if it did not say otherwise. */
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

/** What the conversion to 7 does with an example: the lines, straight as they were. */
const straight = (all: Readonly<Record<string, WidgetExample>>): Record<string, WidgetExample> =>
  Object.fromEntries(
    Object.entries(all).map(([name, { parts, ...rest }]) => [
      name,
      { ...rest, parts: { ...parts, options: { smooth: false, ...(parts.options as object) } } },
    ]),
  );

/**
 * What the conversion to 8 does with an example: one that brought no totals says it has none, and
 * one that brought some, which columns go without.
 */
const sayingTotals = (
  all: Readonly<Record<string, WidgetExample>>,
): Record<string, WidgetExample> =>
  Object.fromEntries(
    Object.entries(all).map(([name, { parts, ...rest }]) => [
      name,
      (parts.data as Data).extra?.totals === undefined
        ? {
            ...rest,
            parts: { ...parts, options: { ...(parts.options as object), showTotals: false } },
          }
        : { ...rest, parts },
    ]),
  );

/** What the conversion to 9 does with an example: it says what its table looked like. */
const asItLooked = (all: Readonly<Record<string, WidgetExample>>): Record<string, WidgetExample> =>
  Object.fromEntries(
    Object.entries(all).map(([name, { parts, ...rest }]) => {
      const { search, ...options } = parts.options as { search?: boolean };
      const before = {
        look: "lines",
        abbreviate: "never",
        totalsPlace: "end",
        selectable: true,
      };
      const said = { ...before, ...options, search: search === false ? "never" : "always" };
      return [name, { ...rest, parts: { ...parts, options: said } }];
    }),
  );

/** Version 9 (ADR 0450): the compact look, and a column that says its figure, its change or both. */
const compact: WidgetExample = {
  parts: {
    options: {
      look: "compact",
      touch: "open",
      initialsOf: 0,
      silhouetteColor: "chart2",
      sortBy: 1,
      sortOf: "change",
      search: "auto",
      facts: [{ says: "before", name: "Last year" }, { says: "rank" }],
      columns: [
        { label: "Store" },
        { group: "Sales", shows: "change", changeAs: "difference", goodWhen: "down" },
      ],
    },
    data: {
      ...data,
      compare: { against: { kind: "previous_period" as const } },
      extra: {
        totals: {
          shape: { measures: [sum("venta")] },
          slots: { values: ["venta"] },
          compare: { against: { kind: "previous_period" as const } },
        },
      },
    },
  },
};

/** Version 8 (ADR 0399): what the table decided by itself, and the width and total of a column. */
const chosen: WidgetExample = {
  parts: {
    options: {
      columns: [
        { label: "Store", width: "wide" },
        { total: false, width: "narrow" },
      ],
      totalsName: "All stores",
      totalsPlace: "start",
      sortBy: 1,
      sortDirection: "ascending",
      rowSpace: "tight",
      striped: true,
      groupCount: false,
    },
    data,
  },
};

describe("table", () => {
  it("pasa la suite del contrato de widget", async () => {
    // That of version 2 with its three options off: it is valid the same in 3.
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
    const version5 = {
      ...withoutIcons(version4),
      marked: {
        parts: {
          options: { columns: [{ display: "tile" }, { display: "avatar" }] },
          data: { ...data, slots: { columns: ["tienda", "venta"] } },
        },
      },
    };
    const version6 = { ...version5, quiet };
    const version7 = {
      ...straight(version6),
      curved: { parts: { options: { smooth: true }, data } },
    };
    const version8 = { ...sayingTotals(version7), chosen };
    const report = await checkWidgetContract(widget, {
      frozen,
      // The new options of version 2 have a factory value: the examples of 1 are valid the same in
      // 2, and one more turns them off.
      examples: {
        1: examples,
        2: { ...examples, fixed },
        // 3 adds states and progress per column.
        3: { ...examples, fixed, states },
        // The conversion to 4 turns off the bar: its examples bring it off.
        4: version4,
        5: version5,
        // 6 adds the quiet look and its cells, off: those of 5 are valid the same.
        6: version6,
        // The conversion to 7 (ADR 0339) keeps the sparklines straight, and one more curves them.
        7: version7,
        8: version8,
        9: { ...asItLooked(version8), compact },
      },
    });
    expect(report).toEqual([]);
  });

  it("says which columns went without a total, and nothing of the ones that had it", () => {
    const upgrade = widget.upgrades[7];
    const shape = { groupBy: ["tienda"], measures: [sum("venta"), sum("margen")] };
    const columns = ["tienda", "venta", "margen"];
    const totals = (...values: string[]) => ({
      totals: { shape: { measures: values.map((name) => sum(name)) }, slots: { values } },
    });
    const after = (options: object, extra?: ReturnType<typeof totals>) =>
      upgrade?.({
        options: { ...options },
        data: { ...data, shape, slots: { columns }, ...(extra ? { extra } : {}) } as Data,
      }).options;
    expect(after({})).toEqual({ showTotals: false });
    expect(after({}, totals("venta", "margen"))).toEqual({});
    expect(after({ columns: [{ label: "Store" }] }, totals("venta"))).toEqual({
      columns: [{ label: "Store" }, {}, { total: false }],
    });
  });

  it("leaves a table of before as it looked, whatever it said", () => {
    const upgrade = widget.upgrades[8];
    const after = (options: object) => upgrade?.({ options: { ...options }, data }).options;
    expect(after({})).toEqual({
      look: "lines",
      abbreviate: "never",
      totalsPlace: "end",
      selectable: true,
      search: "always",
    });
    expect(
      after({
        look: "plain",
        search: false,
        selectable: false,
        totalsPlace: "start",
        rows: "pages",
      }),
    ).toEqual({
      look: "plain",
      abbreviate: "never",
      search: "never",
      selectable: false,
      totalsPlace: "start",
      rows: "pages",
    });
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
          6: withoutIcons(withoutBars({ basic: example(count) })),
          7: straight(withoutIcons(withoutBars({ basic: example(count) }))),
          8: sayingTotals(straight(withoutIcons(withoutBars({ basic: example(count) })))),
          9: asItLooked(
            sayingTotals(straight(withoutIcons(withoutBars({ basic: example(count) })))),
          ),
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
      "/examples/6/basic/parts/data/slots/columns",
      "/examples/7/basic/parts/data/slots/columns",
      "/examples/8/basic/parts/data/slots/columns",
      "/examples/9/basic/parts/data/slots/columns",
    ]);
  });
});
