import { readFileSync } from "node:fs";
import { checkChartOption } from "@mixto/charts";
import { factoryTheme } from "@mixto/core";
import { tolerantFormatter, type ValueFormat } from "@mixto/core/format";
import type { WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { donutOption } from "./chart";
import Donut from "./component";
import { readDonut } from "./model";

type Language = "es" | "en";

/** Los textos de la app, los mismos que ve una persona: aquí no se copia ninguno. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const result = (rows: unknown[][]): WidgetResult => ({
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

const rows = [
  ["Tienda", "600"],
  ["Web", "300"],
  ["Teléfono", "100"],
];

const ENVIRONMENT = { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 } as const;
const nbsp = (text: string) => text.replaceAll("_", "\u00a0");

function render(
  language: Language,
  main: WidgetResult,
  options: unknown = {},
  interactions?: WidgetInteractions,
) {
  const problems: string[] = [];
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "donut",
    options,
    data: { main, extra: {} },
    locale: language,
    format: {
      environment: ENVIRONMENT,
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
        <Donut {...props} />
      </ChartThemeProvider>
    </NextIntlClientProvider>,
  );
  return { html, text: html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "), problems };
}

/** Lo que el widget le pasa al gráfico, para mirar qué nombres le da (ADR 0193). */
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

/** La columna `from` con el nombre técnico `ventas_netas` y, si se da, un rótulo. */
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

/** Lo que el widget dibuja: su HTML y la opción que le pasó al gráfico, como texto. */
function seen(language: Language, main: WidgetResult, options: unknown = {}): string {
  drawn.length = 0;
  const { html, problems } = render(language, main, options);
  expect(problems).toEqual([]);
  return html + JSON.stringify(drawn);
}

describe("la dona", () => {
  it("dibuja el total en el hueco y la lista de partes con su valor y su parte", () => {
    const { html, text, problems } = render("es", result(rows));
    expect(html).toContain('<figure aria-label="Las partes de un total"');
    expect(text).toContain("1000 € Total");
    expect(text).toContain("Tienda 600 € · 60,0 %");
    expect(text).toContain("Teléfono 100 € · 10,0 %");
    expect(problems).toEqual([]);
  });

  it("en inglés, con sus textos y un nombre propio bajo el total", () => {
    const { text, problems } = render("en", result(rows), { totalLabel: "Ventas" });
    expect(text).toContain("1000 € Ventas");
    const blank = render("en", result(rows), { totalLabel: "  " });
    expect(blank.text).toContain("1000 € Total");
    expect(problems).toEqual([]);
  });

  it("entera no lleva total, y la lista dice solo lo que se pide", () => {
    const { text } = render("es", result(rows), { shape: "pie", legendValues: "share" });
    expect(text).not.toContain("Total");
    expect(text).toContain("Web 30,0 %");
    expect(text).not.toContain("300 €");
    expect(render("es", result(rows), { showLegend: false }).text).not.toContain("Tienda");
  });

  it("lo que pasa del tope se junta en «Otros» y lo que no es mayor que cero se dice", () => {
    const many = [...rows, ["Feria", "0"], ["Correo", null]];
    const es = render("es", result(many), { maxSlices: 2 });
    expect(es.text).toContain("Otros 400 € · 40,0 %");
    expect(es.text).toContain("2 filas sin un valor mayor que cero no se dibujan.");
    const en = render("en", result(many), { maxSlices: 2 });
    expect(en.text).toContain("Other 400 € · 40,0 %");
    expect(en.text).toContain("2 rows without a value above zero are not drawn.");
    expect([...es.problems, ...en.problems]).toEqual([]);
  });

  it("sin ninguna parte mayor que cero lo dice y no dibuja", () => {
    const { html, text } = render("es", result([["Tienda", "0"]]));
    expect(html).not.toContain("<figure");
    expect(text).toContain("No hay ninguna parte mayor que cero.");
  });

  it("su opción la acepta la capa: datos y disposición, sin estilo ni formateadores", () => {
    const model = readDonut(result(rows), 8);
    for (const shape of ["donut", "pie"] as const) {
      const option = donutOption(model, ["Tienda", "Web", "Teléfono"], "ventas", shape, {
        kind: "currency",
        decimals: 0,
        compact: false,
      });
      expect(() => checkChartOption(option)).not.toThrow();
    }
  });
});

describe("la dona: el nombre de una columna (ADR 0193)", () => {
  it("sin rótulo no dibuja el nombre técnico: dice la clave neutra", () => {
    const es = seen("es", technical(result(rows), "ventas"), {});
    expect(es).not.toContain("ventas_netas");
    expect(es).toContain("Valor");
    const en = seen("en", technical(result(rows), "ventas"), {});
    expect(en).not.toContain("ventas_netas");
    expect(en).toContain("Value");
  });

  it("con rótulo, el rótulo", () => {
    const es = seen("es", technical(result(rows), "ventas", "Ventas netas"), {});
    expect(es).not.toContain("ventas_netas");
    expect(es).toContain("Ventas netas");
  });
});

describe("la dona: la lista y el aviso escriben igual el mismo valor (ADR 0193)", () => {
  /** Lo que la capa escribe en el aviso: la forma de la serie con la función única. */
  const tooltipText = (value: number) => {
    const series = (drawn.at(-1) as { series: { valueFormat?: ValueFormat }[] }).series[0];
    const shape = series?.valueFormat;
    if (!shape) throw new Error("la serie no trae su forma");
    const written = tolerantFormatter(ENVIRONMENT).of(shape)(value);
    if (!written.ok) throw new Error(written.reason);
    return written.text;
  };

  it("con un total de más de un millón y partes de menos, ninguna se abrevia en ninguno", () => {
    const text = seen(
      "es",
      result([
        ["Tienda", "600000"],
        ["Web", "300000"],
        ["Feria", "300000"],
      ]),
    );
    expect(tooltipText(300000)).toBe(nbsp("300.000_€"));
    expect(text).toContain(tooltipText(300000));
    expect(text).not.toContain("mil");
  });

  it("con una parte de más de un millón, las dos abrevian todas igual", () => {
    const text = seen(
      "es",
      result([
        ["Tienda", "2000000"],
        ["Web", "300000"],
      ]),
    );
    expect(tooltipText(300000)).toBe(nbsp("300_mil_€"));
    expect(text).toContain(tooltipText(300000));
    expect(text).toContain(tooltipText(2000000));
  });
});

describe("la dona: el nombre del gráfico dice cómo se elige (ADR 0205)", () => {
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
