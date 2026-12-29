import { readFileSync } from "node:fs";
import { checkChartOption } from "@mixto/charts";
import { factoryTheme } from "@mixto/core";
import type { WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { heatmapOption, scaleRoom } from "./chart";
import Heatmap from "./component";
import { readHeatmap } from "./model";

/** Some unit of spacing and some font: the place of the scale comes from them. */
const ROOM = { space: 8, letter: 14 } as const;

type Language = "es" | "en";

const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const result = (rows: unknown[][]): WidgetResult => ({
  columns: [
    { name: "dia", type: "text", role: "dimension" },
    { name: "hora", type: "text", role: "dimension" },
    { name: "pedidos", type: "integer", role: "measure" },
  ],
  rows,
  slots: { x: ["dia"], y: ["hora"], value: ["pedidos"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

const rows = [
  ["Lunes", "Mañana", "12"],
  ["Lunes", "Tarde", "30"],
  ["Martes", "Mañana", "7"],
  ["Martes", "Tarde", null],
  ["Lunes", "Mañana", "99"],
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
    type: "heatmap",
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
        <Heatmap {...props} />
      </ChartThemeProvider>
    </NextIntlClientProvider>,
  );
  return { html, text: html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "), problems };
}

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

describe("el mapa de calor", () => {
  it("dibuja la figura con su nombre y dice lo que no dibuja, en es y en en", () => {
    const es = render("es", result(rows));
    expect(es.html).toContain('<figure aria-label="Una medida en el cruce de dos dimensiones"');
    expect(es.text).toContain("1 fila sin valor no se dibuja.");
    expect(es.text).toContain("1 cruce repetido no se dibuja: vale el primero.");
    const en = render("en", result(rows), { maxColumns: 2, maxRows: 2 });
    expect(en.html).toContain('<figure aria-label="A measure where two dimensions cross"');
    expect(en.text).toContain("1 repeated cell is not drawn: the first one counts.");
    expect([...es.problems, ...en.problems]).toEqual([]);
  });

  it("pasado el tope cuenta las columnas y filas que no muestra", () => {
    const wide = [...rows, ["Miércoles", "Noche", "1"]];
    const { text } = render("es", result(wide), { maxColumns: 2, maxRows: 2 });
    expect(text).toContain("1 columna más no se muestra.");
    expect(text).toContain("1 fila más no se muestra.");
  });

  it("sin ningún cruce con valor lo dice y no dibuja", () => {
    const { html, text } = render("es", result([["Lunes", "Mañana", null]]));
    expect(html).not.toContain("<figure");
    expect(text).toContain("No hay ningún cruce con valor.");
  });

  it("su opción la acepta la capa, con la escala y los valores que se piden", () => {
    const model = readHeatmap(result(rows), "min", 31, 24);
    const texts = { xs: ["Lunes", "Martes"], ys: ["Mañana", "Tarde"], seriesName: "pedidos" };
    const shape = { kind: "number", decimals: 0, compact: false } as const;
    for (const flags of [
      [true, true],
      [false, false],
    ] as const) {
      const option = heatmapOption(model, texts, flags[0], flags[1], shape, ROOM);
      expect(() => checkChartOption(option)).not.toThrow();
    }
    const option = heatmapOption(model, texts, false, true, null, ROOM);
    expect(option.visualMap).toMatchObject({ min: 7, max: 30, show: true });
    // The place of the scale comes from the theme: with another unit or another font, it changes.
    // It goes on top, where there are no column labels, and the grid leaves it its place.
    expect(option.visualMap).toMatchObject({ top: 8, itemWidth: 14, textGap: 8, padding: 0 });
    expect(option.visualMap).not.toHaveProperty("bottom");
    expect(option.grid).toEqual({ top: scaleRoom(ROOM) });
    expect(scaleRoom(ROOM)).toBe(30);
    const big = heatmapOption(model, texts, false, true, null, { space: 12, letter: 21 });
    expect(big.grid).toEqual({ top: 45 });
    expect(heatmapOption(model, texts, false, false, null, ROOM).grid).toBeUndefined();
    // Each cell declares the row that draws it (ADR 0205): that of Martes·Tarde has no value and is
    // not there, and the second Lunes·Mañana (row 4) does not count.
    expect(option.series[0]?.data).toEqual([
      { value: [0, 0, 12], row: 0 },
      { value: [0, 1, 30], row: 1 },
      { value: [1, 0, 7], row: 2 },
    ]);
  });
});

describe("el mapa de calor: el nombre de una columna (ADR 0193)", () => {
  it("sin rótulo no dibuja el nombre técnico: dice la clave neutra", () => {
    const es = seen("es", technical(result(rows), "pedidos"), {});
    expect(es).not.toContain("ventas_netas");
    expect(es).toContain("Valor");
    const en = seen("en", technical(result(rows), "pedidos"), {});
    expect(en).not.toContain("ventas_netas");
    expect(en).toContain("Value");
  });

  it("con rótulo, el rótulo", () => {
    const es = seen("es", technical(result(rows), "pedidos", "Ventas netas"), {});
    expect(es).not.toContain("ventas_netas");
    expect(es).toContain("Ventas netas");
  });
});

describe("el mapa de calor: el nombre del gráfico dice cómo se elige (ADR 0205)", () => {
  it("con interacciones en `select`, dice que se elige con un clic o un toque", () => {
    const interactions: WidgetInteractions = {
      events: { select: { writes: ["metrica"], selects: [], clears: [], opens: false } },
      variables: {},
      emit: () => {},
    };
    const label = (language: Language) =>
      /<figure aria-label="([^"]*)"/.exec(
        render(language, result(rows), {}, interactions).html,
      )?.[1];
    expect(label("es")).toMatch(
      /\. Se elige un punto o una categoría con un clic o un toque; con el teclado, todavía no\.$/,
    );
    expect(label("en")).toMatch(/not with the keyboard yet\.$/);
    expect(render("es", result(rows)).html).not.toContain("Se elige");
  });
});
