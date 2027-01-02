import { readFileSync } from "node:fs";
import { checkChartOption } from "@mixto/charts";
import { factoryTheme } from "@mixto/core";
import type { WidgetData, WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { percentBarsOption } from "./chart";
import PercentBars, { percentBarsPicks } from "./component";
import { readPercentBars } from "./model";

type Language = "es" | "en";
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const result = (rows: unknown[][]): WidgetResult => ({
  columns: [
    { name: "tienda", type: "text", role: "dimension" },
    { name: "canal", type: "text", role: "dimension" },
    { name: "venta", type: "decimal", role: "measure" },
  ],
  rows,
  slots: { category: ["tienda"], series: ["canal"], values: ["venta"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

const rows = [
  ["Centro", "Contado", "30"],
  ["Centro", "Crédito", "70"],
  ["Norte", "Contado", "50"],
  ["Norte", "Crédito", "-5"],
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
    type: "percent-bars",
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
        <PercentBars {...props} />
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

/** What the widget draws: its HTML and the option it passed to the chart, as text. */
function seen(language: Language, main: WidgetResult, options: unknown = {}): string {
  drawn.length = 0;
  const { html, problems } = render(language, main, options);
  expect(problems).toEqual([]);
  return html + JSON.stringify(drawn);
}

/** Two measures as series, without a series column: the legend names them. */
const measures = (labels: readonly (string | undefined)[]): WidgetResult => ({
  columns: [
    { name: "tienda", type: "text", role: "dimension" },
    ...["ventas_netas", "costo_total"].map((name, i) => ({
      name,
      type: "decimal" as const,
      role: "measure" as const,
      ...(labels[i] === undefined ? {} : { label: labels[i] }),
    })),
  ],
  rows: [
    ["Centro", "60", "40"],
    ["Puerto", "30", "70"],
  ],
  slots: { category: ["tienda"], values: ["ventas_netas", "costo_total"] },
  restRow: null,
  rowsBeforeLimit: 2,
  truncated: false,
});
const alone = (main: WidgetResult): WidgetData => ({ main, extra: {} });

describe("las barras al 100 %", () => {
  it("dibuja la figura con la leyenda de sus series y dice lo negativo, en es y en en", () => {
    const es = render("es", result(rows));
    expect(es.html).toContain('<figure aria-label="La parte de cada serie en cada barra"');
    expect(es.text).toContain("Contado Crédito");
    expect(es.text).toContain("1 valor negativo no entra a ninguna barra.");
    const en = render("en", result(rows), { showLegend: false });
    expect(en.html).toContain('<figure aria-label="The share of each series in each bar"');
    expect(en.text).not.toContain("Contado");
    expect(en.text).toContain("1 negative value is left out of every bar.");
    expect([...es.problems, ...en.problems]).toEqual([]);
  });

  it("las series que pasan del tope se juntan en «Otros»", () => {
    const more = [...rows, ["Centro", "Vale", "5"], ["Centro", "Cheque", "5"]];
    expect(render("es", result(more), { maxSeries: 2 }).text).toContain("Contado Otros");
    expect(render("en", result(more), { maxSeries: 2 }).text).toContain("Contado Other");
  });

  it("sin barras lo dice y no dibuja", () => {
    const { html, text } = render("es", result([]));
    expect(html).not.toContain("<figure");
    expect(text).toContain("No hay ninguna barra que dibujar.");
  });

  it("su opción la acepta la capa: una pila de valores que la capa dibuja en partes, en las dos orientaciones", () => {
    const model = readPercentBars(alone(result(rows)), 12, 6);
    for (const orientation of ["horizontal", "vertical"] as const) {
      for (const labels of [true, false]) {
        const option = percentBarsOption(
          model,
          ["Centro", "Norte"],
          ["Contado", "Crédito"],
          orientation,
          labels,
        );
        expect(() => checkChartOption(option)).not.toThrow();
      }
    }
    const option = percentBarsOption(
      model,
      ["Centro", "Norte"],
      ["Contado", "Crédito"],
      "vertical",
      false,
    );
    // The value is the value (the tooltip says it); the layer draws the share and writes it on the
    // label. Each single-row segment declares it (ADR 0205); that of Norte·Crédito, negative, draws no
    // row.
    expect(option.series.map((series) => series.data)).toEqual([
      [
        { value: 30, row: 0 },
        { value: 50, row: 2 },
      ],
      [{ value: 70, row: 1 }, 0],
    ]);
    expect(option.series.every((s) => s.shareStack === true && s.labelShows === "share")).toBe(
      true,
    );
    expect(option.yAxis).toMatchObject({ min: 0, max: 1 });
  });
});

describe("las barras al 100 %: el nombre de una serie que es una medida (ADR 0193)", () => {
  it("sin rótulo no dibuja el nombre técnico: dice la serie por su lugar", () => {
    const es = seen("es", measures([undefined, undefined]));
    expect(es).not.toMatch(/ventas_netas|costo_total/);
    expect(es).toContain("Serie 1");
    expect(es).toContain("Serie 2");
    expect(seen("en", measures([undefined, undefined]))).toContain("Series 2");
  });

  it("con rótulo, el rótulo; sin él, solo esa va por su lugar", () => {
    const es = seen("es", measures(["Ventas netas", undefined]));
    expect(es).not.toMatch(/ventas_netas|costo_total/);
    expect(es).toContain("Ventas netas");
    expect(es).toContain("Serie 2");
  });
});

describe("las barras al 100 %: el clic (ADR 0205)", () => {
  /** What the widget emits with each click: the row and, if it goes, the field. */
  function emitted(model: ReturnType<typeof readPercentBars>, fields: readonly string[]) {
    const picked: [number, string | undefined][] = [];
    const onPick = percentBarsPicks(model, fields, {
      pick: (row, value) => picked.push([row, value]),
      isChosen: () => false,
    });
    return { onPick, picked };
  }

  /**
   * The category the layer delivers on touching the gap of a bar: the row shared by those of its
   * segments that declare it (`pick.ts`). With only one among them, that one.
   */
  function categoryPicks(model: ReturnType<typeof readPercentBars>) {
    const option = percentBarsOption(model, model.categories.map(String), [], "vertical", false);
    return model.categories.flatMap((_, at) => {
      const rows = new Set(
        option.series.flatMap((series) => {
          const item: unknown = Array.isArray(series.data) ? series.data[at] : undefined;
          const row =
            item !== null && typeof item === "object" ? (item as { row?: unknown }).row : undefined;
          return typeof row === "number" ? [row] : [];
        }),
      );
      const [row] = [...rows];
      return rows.size === 1 && row !== undefined ? [{ row, series: null }] : [];
    });
  }

  it("con la ranura de series, tocar la categoría no entrega la fila de una serie que nadie tocó", () => {
    const cases = [
      // North with Web (one row) and Tienda (two rows that add up).
      readPercentBars(
        alone(
          result([
            ["Norte", "Web", "10"],
            ["Norte", "Tienda", "20"],
            ["Norte", "Tienda", "30"],
            ["Sur", "Web", "5"],
            ["Sur", "Tienda", "5"],
          ]),
        ),
        12,
        6,
      ),
      // Cap of two series with three channels: Web and «Otros».
      readPercentBars(
        alone(
          result([
            ["Norte", "Web", "10"],
            ["Norte", "Tienda", "20"],
            ["Norte", "Teléfono", "30"],
            ["Sur", "Web", "10"],
            ["Sur", "Tienda", "20"],
            ["Sur", "Teléfono", "30"],
          ]),
        ),
        12,
        2,
      ),
      // A channel that only exists in one zone.
      readPercentBars(
        alone(
          result([
            ["Norte", "Web", "10"],
            ["Sur", "Web", "10"],
            ["Sur", "Tienda", "20"],
          ]),
        ),
        12,
        6,
      ),
    ];
    for (const model of cases) {
      const categories = categoryPicks(model);
      // The layer would deliver a row: the test looks at the real case.
      expect(categories.length).toBeGreaterThan(0);
      const { onPick, picked } = emitted(model, ["venta"]);
      for (const pick of categories) onPick?.(pick);
      expect(picked).toEqual([]);
      // A single-row segment is chosen, with the measure's field.
      onPick?.({ row: 0, series: 0 });
      expect(picked).toEqual([[0, "venta"]]);
    }
  });

  it("sin la ranura, cada serie manda el campo de su medida, y una categoría de una sola fila se elige", () => {
    const model = readPercentBars(alone(measures([])), 12, 6);
    const { onPick, picked } = emitted(model, ["ventas_netas", "costo_total"]);
    onPick?.({ row: 1, series: 1 });
    onPick?.({ row: 0, series: 0 });
    onPick?.({ row: 1, series: null });
    expect(picked).toEqual([
      [1, "costo_total"],
      [0, "ventas_netas"],
      [1, undefined],
    ]);
  });
});

describe("las barras al 100 %: el nombre del gráfico dice cómo se elige (ADR 0205)", () => {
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

describe("las barras al 100 %: medidas en monedas o unidades distintas (ADR 0223)", () => {
  const inUnits = (first: string, second: string): WidgetResult => {
    const base = measures(["Peso", "Bultos"]);
    const units = [first, second];
    return {
      ...base,
      columns: base.columns.map((column, i) =>
        i === 0 ? column : { ...column, format: "number" as const, unit: units[i - 1] },
      ),
    };
  };

  it("no dibuja partes de un todo que no existe, y lo dice", () => {
    const es = render("es", inUnits("kg", "cajas"));
    expect(es.html).not.toContain("<figure");
    expect(es.text).toContain("están en monedas o unidades distintas");
    expect(render("en", inUnits("kg", "cajas")).text).toContain("different currencies or units");
    expect(es.problems).toEqual([]);
  });

  it("en la misma unidad sí las dibuja", () => {
    expect(render("es", inUnits("kg", "kg")).html).toContain("<figure");
  });
});

describe("the 100 % bars of what is not added up (ADR 0403)", () => {
  const average: WidgetResult = {
    ...result(rows),
    columns: result(rows).columns.map((column) =>
      column.role === "measure" ? { ...column, agg: "avg" as const } : column,
    ),
  };

  it("say it and which chart serves, instead of drawing a 100 % that is not", () => {
    const es = render("es", average);
    expect(es.html).not.toContain("<figure");
    expect(es.text).toContain("no hace un 100 %. Prueba con las barras.");
    const en = render("en", average);
    expect(en.text).toContain("it doesn’t make 100%. Try the bar chart.");
    expect([...es.problems, ...en.problems]).toEqual([]);
  });
});
