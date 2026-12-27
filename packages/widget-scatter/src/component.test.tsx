import { readFileSync } from "node:fs";
import { checkChartOption } from "@mixto/charts";
import { factoryTheme } from "@mixto/core";
import type { WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { axisScale, niceStep, quadrantArea, scatterOption } from "./chart";
import Scatter, { scatterPicks } from "./component";
import { readScatter } from "./model";

type Language = "es" | "en";

/** Los textos de la app, los mismos que ve una persona: aquí no se copia ninguno. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const result = (rows: unknown[][], grouped = false): WidgetResult => ({
  columns: [
    { name: "tienda", type: "text", role: "dimension" },
    { name: "zona", type: "text", role: "dimension" },
    { name: "visitas", type: "integer", role: "measure" },
    { name: "ventas", type: "decimal", role: "measure", format: "currency", decimals: 0 },
  ],
  rows,
  slots: {
    x: ["visitas"],
    y: ["ventas"],
    label: ["tienda"],
    ...(grouped ? { group: ["zona"] } : {}),
  },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

// Promedio de visitas 25 y de ventas 250: un punto en cada cuadrante.
const rows = [
  ["Centro", "Norte", "40", "400"],
  ["Puerto", "Norte", "10", "400"],
  ["Plaza", "Sur", "10", "100"],
  ["Mercado", "Sur", "40", "100"],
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
    type: "scatter",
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
        <Scatter {...props} />
      </ChartThemeProvider>
    </NextIntlClientProvider>,
  );
  return { html, text: html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "), problems };
}

const AVERAGE = { line: "average", value: null } as const;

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

describe("la dispersión", () => {
  it("cuenta los puntos de cada cuadrante, con el nombre que se le dio o el de fábrica", () => {
    const es = render("es", result(rows), { topRight: "Estrellas" });
    expect(es.html).toContain('<figure aria-label="Dos medidas, un punto por fila"');
    expect(es.text).toContain("Estrellas: 1 punto");
    expect(es.text).toContain("Abajo a la izquierda: 1 punto");
    const en = render("en", result(rows), { topRight: "  " });
    expect(en.text).toContain("Top right: 1 point");
    expect([...es.problems, ...en.problems]).toEqual([]);
  });

  it("sin cuentas, sin una línea o sin grupos, no dice lo que no hay", () => {
    expect(render("es", result(rows), { showCounts: false }).text).not.toContain("punto");
    expect(render("es", result(rows), { xLine: "none" }).text).not.toContain("punto");
    expect(render("es", result(rows)).text).not.toContain("Norte");
    expect(render("es", result(rows, true)).text).toContain("Norte");
    expect(render("es", result(rows, true), { showLegend: false }).text).not.toContain("Norte");
  });

  it("dice lo que no dibuja, y sin ningún punto no dibuja", () => {
    const many = [
      ...rows,
      ["Feria", "Sur", null, "3"],
      ...rows,
      ...rows,
      ["Kiosco", "Sur", "1", "1"],
    ];
    const es = render("es", result(many), { maxPoints: 10 });
    expect(es.text).toContain("1 fila sin sus dos medidas no se dibuja.");
    expect(es.text).toContain("3 puntos más no se dibujan.");
    const en = render("en", result(many), { maxPoints: 10 });
    expect(en.text).toContain("1 row without both measures is not drawn.");
    expect(en.text).toContain("3 more points are not drawn.");
    const empty = render("es", result([["Feria", "Sur", null, "3"]]));
    expect(empty.html).not.toContain("<figure");
    expect(empty.text).toContain("No hay ningún punto con sus dos medidas.");
    expect([...es.problems, ...en.problems, ...empty.problems]).toEqual([]);
  });

  it("cada cuadrante va de la esquina de las líneas al borde, con su nombre en la de fuera", () => {
    expect(quadrantArea("topRight", 2, 5, "A")).toEqual([
      { name: "A", label: { position: "insideTopRight" }, xAxis: 2, yAxis: 5 },
      {},
    ]);
    expect(quadrantArea("topLeft", 2, 5, "B")).toEqual([
      { name: "B", label: { position: "insideTopLeft" }, yAxis: 5 },
      { xAxis: 2 },
    ]);
    expect(quadrantArea("bottomLeft", 2, 5, "C")).toEqual([
      { name: "C", label: { position: "insideBottomLeft" } },
      { xAxis: 2, yAxis: 5 },
    ]);
    expect(quadrantArea("bottomRight", 2, 5, "D")).toEqual([
      { name: "D", label: { position: "insideBottomRight" }, xAxis: 2 },
      { yAxis: 5 },
    ]);
  });

  it("su opción la acepta la capa: las líneas y los cuadrantes van una vez, en la primera serie", () => {
    const model = readScatter(result(rows, true), { x: AVERAGE, y: AVERAGE }, 500, 6);
    const option = scatterOption(
      model,
      {
        groups: ["Norte", "Sur"],
        points: [
          ["Centro", "Puerto"],
          ["Plaza", null],
        ],
        quadrants: { topRight: "Estrellas", topLeft: null, bottomLeft: null, bottomRight: null },
      },
      { x: { kind: "number", decimals: 0, compact: false }, y: null },
    );
    expect(() => checkChartOption(option)).not.toThrow();
    const [first, second] = option.series;
    expect(first?.markLine).toEqual({
      symbol: "none",
      data: [
        { xAxis: 25, valueIs: "computed" },
        { yAxis: 250, valueIs: "computed" },
      ],
    });
    expect(first?.markArea).toEqual({
      filled: false,
      data: [quadrantArea("topRight", 25, 250, "Estrellas")],
    });
    expect(second?.markLine).toBeUndefined();
    // Cada punto declara su fila (ADR 0205), con nombre o sin él.
    expect(second?.data).toEqual([
      { name: "Plaza", value: [10, 100], row: 2 },
      { value: [40, 100], row: 3 },
    ]);
  });
});

describe("la dispersión: el nombre de una columna (ADR 0193)", () => {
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

describe("la dispersión: el eje deja aire y alcanza la línea (ADR 0193)", () => {
  it("el paso es el de la librería: 1, 2, 3, 5 o 10 por una potencia de diez", () => {
    expect([6, 60, 0.6, 1.2, 1.8, 3.2, 8].map(niceStep)).toEqual([5, 50, 0.5, 1, 2, 3, 10]);
  });

  it("entre el dato menor o mayor y el borde queda al menos medio paso, y el borde es una marca", () => {
    // Los de la vista de prueba: 10 a 40 visitas y 100 a 400 de venta.
    expect(axisScale([10, 20, 30, 40], 25)).toEqual({ min: 5, max: 45, interval: 5 });
    expect(axisScale([100, 200, 300, 400], 250)).toEqual({ min: 50, max: 450, interval: 50 });
    expect(axisScale([10, 20, 30], null)).toEqual({ min: 5, max: 35, interval: 5 });
    // Datos apenas bajo cero: el borde de arriba es cero, no menos cero.
    expect(Object.is(axisScale([-92, -12], null).max, 0)).toBe(true);
    expect(Object.is(axisScale([-40], null).max, 0)).toBe(true);
    expect(axisScale([14, 40], null)).toEqual({ min: 10, max: 45, interval: 5 });
    expect(axisScale([5, 5], null)).toEqual({ min: 0, max: 10, interval: 5 });
    expect(axisScale([0, 0], null)).toEqual({ min: -1, max: 1, interval: 1 });
    expect(axisScale([], 500)).toEqual({});
    for (const values of [
      [10, 40],
      [0.2, 0.9],
      [-300, 1200],
      [7, 7.5],
    ]) {
      const { min = 0, max = 0, interval = 1 } = axisScale(values, null);
      expect(Math.min(...values) - min).toBeGreaterThanOrEqual(interval / 2 - 1e-9);
      expect(max - Math.max(...values)).toBeGreaterThanOrEqual(interval / 2 - 1e-9);
    }
  });

  it("una línea puesta a mano fuera de los puntos queda dentro del eje, en una cifra redonda", () => {
    expect(axisScale([10, 20, 30], 100)).toEqual({ min: 0, max: 120, interval: 20 });
    expect(axisScale([10, 20, 30], -50)).toEqual({ min: -60, max: 40, interval: 20 });
    expect(axisScale([5, 5], 5.5)).toEqual({ min: 4.9, max: 5.6, interval: 0.1 });
    const reach = axisScale([1200, 1500], 4000);
    expect(reach.max).toBeGreaterThanOrEqual(4000);
  });

  it("la opción lleva el alcance en el eje de la línea, y la cuenta habla de esa línea", () => {
    const model = readScatter(
      result(rows),
      { x: { line: "value", value: 1000 }, y: { line: "average", value: null } },
      500,
      6,
    );
    const option = scatterOption(
      model,
      {
        groups: [""],
        points: [],
        quadrants: { topRight: null, topLeft: null, bottomLeft: null, bottomRight: null },
      },
      { x: null, y: null },
    );
    const xAxis = option.xAxis as { max?: number };
    expect(xAxis.max).toBeGreaterThanOrEqual(1000);
    expect(() => checkChartOption(option)).not.toThrow();
    // La línea a mano lo declara; la del promedio, que sale de una cuenta.
    expect((option.series[0]?.markLine as { data?: unknown } | undefined)?.data).toEqual([
      { xAxis: 1000, valueIs: "entered" },
      { yAxis: model.yLine, valueIs: "computed" },
    ]);
    // Todos los puntos quedan a la izquierda de la línea, que ahora se ve.
    expect((model.counts?.topRight ?? 0) + (model.counts?.bottomRight ?? 0)).toBe(0);
  });
});

describe("la dispersión: el clic (ADR 0205)", () => {
  it("un punto emite solo su fila: no manda el campo de x ni el de y como valor", () => {
    const picked: [number, string | undefined][] = [];
    const onPick = scatterPicks({
      pick: (row, value) => picked.push([row, value]),
      isChosen: () => false,
    });
    onPick?.({ row: 3, series: 0 });
    expect(picked).toEqual([[3, undefined]]);
  });
});

describe("la dispersión: el nombre del gráfico dice cómo se elige (ADR 0205)", () => {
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
