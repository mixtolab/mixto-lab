import { readFileSync } from "node:fs";
import { checkChartOption } from "@mixto/charts";
import { factoryTheme } from "@mixto/core";
import type { WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { seriesOption } from "@mixto/widgets-kit/series";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ComboChart, { comboPlan } from "./component";
import { readOptions } from "./options";

type Language = "es" | "en";

/** The app texts, the same a person sees: none is copied here. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const main: WidgetResult = {
  columns: [
    { name: "tienda", type: "text", role: "dimension" },
    { name: "venta", type: "decimal", role: "measure" },
    { name: "tasa", type: "decimal", role: "measure", format: "percent", decimals: 1 },
    { name: "plan", type: "decimal", role: "measure", format: "percent", decimals: 1 },
  ],
  rows: [
    ["Centro", "120", "0.4", null],
    ["Norte", "80", "0.5", "0.6"],
  ],
  slots: { axis: ["tienda"], bars: ["venta"], lines: ["tasa"], projection: ["plan"] },
  restRow: null,
  rowsBeforeLimit: 2,
  truncated: false,
};

function render(
  language: Language,
  data: WidgetViewProps<ReactNode>["data"],
  options: unknown = {},
  problems: string[] = [],
  interactions?: WidgetInteractions,
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "combo-chart",
    options,
    data,
    locale: language,
    format: {
      environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
    interactions,
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={language}
      messages={messages(language)}
      timeZone="UTC"
      onError={(error) => problems.push(error.message)}
    >
      <ChartThemeProvider tokens={factoryTheme}>
        <ComboChart {...props} />
      </ChartThemeProvider>
    </NextIntlClientProvider>,
  );
}

const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("el combinado", () => {
  it("con interacciones en `select`, su nombre dice que se elige con un clic o un toque", () => {
    const interactions: WidgetInteractions = {
      events: { select: { writes: ["metrica"], selects: [], clears: [], opens: false } },
      variables: {},
      emit: () => {},
    };
    const problems: string[] = [];
    const chosen = render("es", { main, extra: {} }, {}, problems, interactions);
    const label = /aria-label="([^"]*)"/.exec(chosen)?.[1] ?? "";
    expect(problems).toEqual([]);
    expect(label).toMatch(
      /\. Se elige un punto o una categoría con un clic o un toque; con el teclado, todavía no\.$/,
    );
    const english = render("en", { main, extra: {} }, {}, problems, interactions);
    expect(/aria-label="([^"]*)"/.exec(english)?.[1]).toMatch(/not with the keyboard yet\.$/);
    // Without interactions it says nothing about choosing.
    expect(render("es", { main, extra: {} })).not.toContain("Se elige");
  });

  it("dice qué dibuja, con las barras y las líneas en la leyenda y la proyección dicha, en es y en en", () => {
    for (const [language, label, note] of [
      ["es", "Gráfico combinado de Venta, tasa", "Punteada: proyección."],
      ["en", "Combined chart of Venta, tasa", "Dashed: projection."],
    ] as const) {
      const problems: string[] = [];
      const html = render(language, { main, extra: {} }, { barNames: ["Venta"] }, problems);
      expect(problems).toEqual([]);
      expect(html).toContain(`aria-label="${label}"`);
      expect(plain(html)).toBe(`Venta tasa ${note}`);
    }
  });

  it("sin datos no dibuja nada (el estado es del visor)", () => {
    expect(render("es", null)).toBe("");
  });

  it("las barras van a la izquierda y las líneas a la derecha, cada eje con su forma", () => {
    const plan = comboPlan(main, readOptions({ stacked: true, rightFormat: "percent" }));
    expect(
      plan.series.map((part) => [part.type, part.valueAxis, part.stack, part.projection]),
    ).toEqual([
      ["bar", 0, "bars", null],
      ["line", 1, null, "projection"],
    ]);
    expect(plan.valueAxes.map((axis) => [axis.slot, axis.form.format])).toEqual([
      ["bars", "auto"],
      ["lines", "percent"],
    ]);
  });

  it("the lines curve between their points, or go straight when asked", () => {
    const curves = (own: object) =>
      (
        seriesOption(main, comboPlan(main, readOptions(own))).series as readonly {
          smooth?: number;
        }[]
      ).map((part) => (part.smooth ?? 0) > 0);
    // The bars first, then the line with its projection.
    expect(curves({})[0]).toBe(false);
    expect(curves({}).slice(1)).not.toContain(false);
    expect(curves({ smooth: false })).not.toContain(true);
  });
});

describe("las marcas del combinado (ADR 0194, punto 4)", () => {
  type Dict = Record<string, unknown>;
  const marked = {
    references: [
      { label: "Meta", kind: "value", value: 1.234567 },
      { label: "Promedio", kind: "average" },
    ],
    valueBands: [{ label: "Sano", from: 10, to: 20 }],
    annotations: [{ label: "Pico", at: "Norte", series: 0 }],
  };

  it("la meta que escribió la persona dice que es puesta; el promedio lo calcula la librería", () => {
    const option = seriesOption(main, comboPlan(main, readOptions(marked)));
    const [first] = option.series;
    const lines = (first?.markLine as Dict | undefined)?.data;
    expect(lines).toEqual([
      { name: "Meta", yAxis: 1.234567, valueIs: "entered" },
      { name: "Promedio", type: "average" },
    ]);
    // The band only says its name and the annotation goes over a value: they do not declare where
    // it comes from.
    const said = JSON.stringify([first?.markArea, first?.markPoint]);
    expect(said).not.toContain("valueIs");
    expect(said).toContain("Pico");
    expect(() => checkChartOption(option)).not.toThrow();
  });
});
