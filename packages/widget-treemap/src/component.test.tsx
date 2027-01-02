import { readFileSync } from "node:fs";
import { checkChartOption } from "@mixto/charts";
import { factoryTheme } from "@mixto/core";
import type { WidgetData, WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { treemapOption } from "./chart";
import Treemap from "./component";
import { readTreemap } from "./model";
import { LABELS } from "./options";

type Language = "es" | "en";

/** The app texts, the same a person sees: none is copied here. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const one = (rows: unknown[][]): WidgetResult => ({
  columns: [
    { name: "canal", type: "text", role: "dimension" },
    { name: "ventas", type: "decimal", role: "measure", format: "currency", decimals: 0 },
  ],
  rows,
  slots: { category: ["canal"], value: ["ventas"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

const two = (rows: unknown[][]): WidgetResult => ({
  columns: [
    { name: "zona", type: "text", role: "dimension" },
    { name: "canal", type: "text", role: "dimension" },
    { name: "ventas", type: "decimal", role: "measure", format: "currency", decimals: 0 },
  ],
  rows,
  slots: { category: ["zona", "canal"], value: ["ventas"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

const rows = [
  ["Tienda", "600"],
  ["Web", "300"],
  ["Teléfono", "100"],
];

function render(
  language: Language,
  main: WidgetResult,
  options: unknown = {},
  interactions?: WidgetInteractions,
) {
  const problems: string[] = [];
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "treemap",
    options,
    data: { main, extra: {} },
    locale: language,
    format: {
      environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
    ...(interactions ? { interactions } : {}),
  };
  const html = renderToStaticMarkup(
    <NextIntlClientProvider
      locale={language}
      messages={messages(language)}
      timeZone="UTC"
      onError={(error) => problems.push(error.message)}
    >
      <ChartThemeProvider tokens={factoryTheme}>
        <Treemap {...props} />
      </ChartThemeProvider>
    </NextIntlClientProvider>,
  );
  return { html, text: html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "), problems };
}

const MONEY = { kind: "currency", decimals: 0, compact: false } as const;

/** What the widget passes to the chart, to look at which names it gives (ADR 0193). */
const drawn = vi.hoisted(() => [] as unknown[]);
vi.mock("@mixto/widgets-kit/chart", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mixto/widgets-kit/chart")>();
  return {
    ...actual,
    WidgetChart: (props: Parameters<typeof actual.WidgetChart>[0]) => {
      drawn.push(props.option);
      return actual.WidgetChart(props);
    },
  };
});

/** The `from` column with the technical name `ventas_netas` and, if given, a label. */
function technical(main: WidgetResult, from: string, label?: string): WidgetResult {
  const rename = (name: string) => (name === from ? "ventas_netas" : name);
  return {
    ...main,
    columns: main.columns.map((column) =>
      column.name === from
        ? { ...column, name: "ventas_netas", ...(label === undefined ? {} : { label }) }
        : column,
    ),
    slots: Object.fromEntries(
      Object.entries(main.slots).map(([slot, fields]) => [slot, fields.map(rename)]),
    ),
  };
}

/** What the widget draws: its HTML and the option it passed to the chart, as text. */
function seen(language: Language, main: WidgetResult, options: unknown = {}): string {
  drawn.length = 0;
  const { html, problems } = render(language, main, options);
  expect(problems).toEqual([]);
  return html + JSON.stringify(drawn);
}

const twoRows = [
  ["Norte", "Tienda", "600"],
  ["Norte", "Web", "300"],
  ["Sur", "Tienda", "200"],
];

const alone = (main: WidgetResult): WidgetData => ({ main, extra: {} });

describe("el árbol de rectángulos", () => {
  it("dibuja el gráfico con su nombre en es y en en", () => {
    const es = render("es", one(rows));
    expect(es.html).toContain('<figure aria-label="Las partes de un total, en rectángulos"');
    const en = render("en", one(rows));
    expect(en.html).toContain('<figure aria-label="The parts of a whole, as rectangles"');
    expect([...es.problems, ...en.problems]).toEqual([]);
  });

  it("lo que no es mayor que cero se dice, y sin ninguna parte no dibuja", () => {
    const es = render("es", one([...rows, ["Feria", "0"], ["Correo", null]]));
    expect(es.text).toContain("2 filas sin un valor mayor que cero no se dibujan.");
    const en = render("en", one([...rows, ["Feria", "-4"], ["Correo", "0"]]));
    expect(en.text).toContain("1 row without a value above zero is not drawn.");
    expect(en.text).toContain("1 part below zero is not drawn, but it takes 4 € off the total.");
    const empty = render("es", one([["Tienda", "0"]]));
    expect(empty.html).not.toContain("<figure");
    expect(empty.text).toContain("No hay ninguna parte mayor que cero.");
    expect([...es.problems, ...en.problems, ...empty.problems]).toEqual([]);
  });

  it("says how much is taken off below zero, and no rectangle says a share", () => {
    drawn.length = 0;
    const back = one([...rows, ["Devoluciones", "-250"]]);
    const { text, html, problems } = render("es", back, { labels: "share" });
    expect(text).toContain("1 parte bajo cero no se dibuja, pero resta 250 € al total.");
    expect(html).toContain('<figure aria-label="La cifra de cada parte, en rectángulos"');
    expect(drawn.at(-1)).toMatchObject({
      series: [{ labelShows: "name", wholeValue: 750, data: [{ value: [600, 600] }, {}, {}] }],
    });
    expect(() =>
      checkChartOption(drawn.at(-1) as Parameters<typeof checkChartOption>[0]),
    ).not.toThrow();
    expect(problems).toEqual([]);
  });

  it("con un nivel, cada parte es un rectángulo y «Otros» junta lo que pasa del tope", () => {
    const model = readTreemap(alone(one(rows)), 2);
    const option = treemapOption(
      model,
      { groups: [""], leaves: [["Tienda", "Otros"]] },
      { label: "Ventas", value: "Valor" },
      "value",
      MONEY,
    );
    const series = option.series[0];
    // Each single-row leaf declares it (ADR 0205); «Otros» gathers several and has none.
    expect(series?.data).toEqual([
      { name: "Tienda", value: 600, row: 0 },
      { name: "Otros", value: 400 },
    ]);
    expect(series?.upperLabel).toBeUndefined();
  });

  it("con dos niveles, cada grupo lleva sus partes y «Otros» va suelto al final", () => {
    const model = readTreemap(
      alone(
        two([
          ["Norte", "Tienda", "600"],
          ["Norte", "Web", "300"],
          ["Sur", "Tienda", "200"],
          ["Sur", "Web", "100"],
          ["Este", "Web", "50"],
        ]),
      ),
      4,
    );
    const option = treemapOption(
      model,
      { groups: ["Norte", "Sur", "Otros"], leaves: [["Tienda", "Web"], ["Tienda"], ["Otros"]] },
      { label: "Ventas", value: "Valor" },
      "share",
      MONEY,
    );
    const series = option.series[0];
    // Only the leaves declare their row: a group is not a row, and «Otros» gathers two (ADR 0205).
    expect(series?.data).toEqual([
      {
        name: "Norte",
        value: 900,
        children: [
          { name: "Tienda", value: 600, row: 0 },
          { name: "Web", value: 300, row: 1 },
        ],
      },
      { name: "Sur", value: 200, children: [{ name: "Tienda", value: 200, row: 2 }] },
      { name: "Otros", value: 150 },
    ]);
    expect(series?.upperLabel).toEqual({ show: true });
    // The click chooses, it does not zoom into the group.
    expect(series?.nodeClick).toBe(false);
  });

  it("dice a la capa qué lleva cada rectángulo, y la capa acepta cada opción", () => {
    const model = readTreemap(alone(one(rows)), 30);
    for (const labels of LABELS) {
      const option = treemapOption(
        model,
        { groups: [""], leaves: [["Tienda", "Web", "Teléfono"]] },
        { label: "Ventas", value: "Valor" },
        labels,
        MONEY,
      );
      expect(option.series[0]?.labelShows).toBe(labels);
      expect(() => checkChartOption(option)).not.toThrow();
    }
  });
});

describe("el árbol de rectángulos: el nombre de una columna (ADR 0193)", () => {
  it("sin rótulo no dibuja el nombre técnico: dice la clave neutra", () => {
    const es = seen("es", technical(two(twoRows), "ventas"), {});
    expect(es).not.toContain("ventas_netas");
    expect(es).toContain("Valor");
    const en = seen("en", technical(two(twoRows), "ventas"), {});
    expect(en).not.toContain("ventas_netas");
    expect(en).toContain("Value");
  });

  it("con rótulo, el rótulo", () => {
    const es = seen("es", technical(two(twoRows), "ventas", "Ventas netas"), {});
    expect(es).not.toContain("ventas_netas");
    expect(es).toContain("Ventas netas");
  });

  it("con dos niveles y sin rótulo, la raíz no lleva encabezado ni franja vacía", () => {
    const bare = treemapOption(
      readTreemap(alone(two(twoRows)), 4),
      { groups: ["Norte", "Sur"], leaves: [["Tienda", "Web"], ["Tienda"]] },
      { label: null, value: "Valor" },
      "value",
      MONEY,
    );
    expect(bare.series[0]?.name).toBe("Valor");
    expect(bare.series[0]?.levels).toEqual([{ upperLabel: { show: false } }, {}]);
    expect(() => checkChartOption(bare)).not.toThrow();
    const named = treemapOption(
      readTreemap(alone(two(twoRows)), 4),
      { groups: ["Norte", "Sur"], leaves: [["Tienda", "Web"], ["Tienda"]] },
      { label: "Ventas netas", value: "Valor" },
      "value",
      MONEY,
    );
    expect(named.series[0]?.name).toBe("Ventas netas");
    expect(named.series[0]?.levels).toBeUndefined();
  });
});

describe("el árbol de rectángulos: el nombre del gráfico dice cómo se elige (ADR 0205)", () => {
  it("con interacciones en `select`, dice que se elige con un clic o un toque", () => {
    const interactions: WidgetInteractions = {
      events: { select: { writes: ["metrica"], selects: [], clears: [], opens: false } },
      variables: {},
      emit: () => {},
    };
    const label = (language: Language) =>
      /<figure aria-label="([^"]*)"/.exec(render(language, one(rows), {}, interactions).html)?.[1];
    expect(label("es")).toMatch(
      /\. Se elige un punto o una categoría con un clic o un toque; con el teclado, todavía no\.$/,
    );
    expect(label("en")).toMatch(/not with the keyboard yet\.$/);
    expect(render("es", one(rows)).html).not.toContain("Se elige");
  });
});

describe("the treemap of what is not added up (ADR 0403)", () => {
  const average = (main: WidgetResult): WidgetResult => ({
    ...main,
    columns: main.columns.map((column) =>
      column.role === "measure" ? { ...column, agg: "avg" as const } : column,
    ),
  });

  it("says only the name where it would say a share, and is not called the parts of a whole", () => {
    for (const [language, label] of [
      ["es", "La cifra de cada parte, en rectángulos"],
      ["en", "The figure of each part, as rectangles"],
    ] as const) {
      drawn.length = 0;
      const { html, problems } = render(language, average(one(rows)), { labels: "share" });
      expect(html).toContain(`<figure aria-label="${label}"`);
      expect(drawn.at(-1)).toMatchObject({ series: [{ labelShows: "name" }] });
      expect(problems).toEqual([]);
    }
    drawn.length = 0;
    render("es", one(rows), { labels: "share" });
    expect(drawn.at(-1)).toMatchObject({ series: [{ labelShows: "share" }] });
  });

  it("says how many are not drawn, in both languages", () => {
    const many = average(one([...rows, ["Feria", "50"]]));
    const es = render("es", many, { maxItems: 3 });
    expect(es.text).not.toContain("Otros");
    expect(es.text).toContain("2 más no se dibujan: esta cifra no se puede juntar.");
    const en = render("en", many, { maxItems: 3 });
    expect(en.text).toContain("2 more are not drawn: this figure can’t be put together.");
    expect([...es.problems, ...en.problems]).toEqual([]);
  });

  it("gives the layer the area of a group and the figure it says", () => {
    const main = average(
      two([
        ["Norte", "Tienda", "600"],
        ["Norte", "Web", "300"],
      ]),
    );
    const groups: WidgetResult = {
      ...main,
      columns: main.columns.filter((column) => column.name !== "canal"),
      rows: [["Norte", "450"]],
      slots: { category: ["zona"], value: ["ventas"] },
    };
    const whole = {
      ...groups,
      columns: groups.columns.slice(1),
      rows: [["430"]],
      slots: { value: ["ventas"] },
    };
    const model = readTreemap({ main, extra: {}, wholes: { whole, groups } }, 30);
    const option = treemapOption(
      model,
      { groups: ["Norte"], leaves: [["Tienda", "Web"]] },
      { label: "Ventas", value: "Valor" },
      "value",
      MONEY,
    );
    expect(option.series[0]).toMatchObject({
      wholeValue: 430,
      data: [{ name: "Norte", value: [900, 450] }],
    });
    expect(() => checkChartOption(option)).not.toThrow();
  });
});
