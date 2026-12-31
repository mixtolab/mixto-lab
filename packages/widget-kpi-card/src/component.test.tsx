import { readFileSync } from "node:fs";
import type { WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import KpiCard from "./component";

type Language = "es" | "en";

/** The app texts, the same a person sees: none is copied here. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const main = (against: unknown, goal: unknown = "2000000"): WidgetResult => ({
  columns: [
    { name: "total", type: "decimal", role: "measure" },
    { name: "anterior", type: "decimal", role: "measure" },
    { name: "meta", type: "decimal", role: "measure", format: "currency", decimals: 0 },
  ],
  rows: [["1500000.5", against, goal]],
  slots: { value: ["total"], against: ["anterior"], goal: ["meta"] },
  restRow: null,
  rowsBeforeLimit: 1,
  truncated: false,
});

const trend: WidgetResult = {
  columns: [
    { name: "dia", type: "date", role: "dimension" },
    { name: "total", type: "decimal", role: "measure" },
  ],
  // Out of order on purpose: the sparkline goes from the oldest to the newest.
  rows: [
    ["2026-03-03", "30"],
    ["2026-03-01", "10"],
    ["2026-03-02", "20"],
  ],
  slots: { axis: ["dia"], values: ["total"] },
  restRow: null,
  rowsBeforeLimit: 3,
  truncated: false,
};

/** What the viewer passes to a widget whose page gives interactions to `select`. */
const selecting = (value: string): WidgetInteractions => ({
  events: { select: { writes: ["metrica"], selects: [], clears: [], opens: false } },
  variables: {
    metrica: {
      name: "metrica",
      label: "Métrica",
      type: "field",
      itemType: null,
      value,
      isDefault: false,
      choices: [
        { field: "ventas", label: "Ventas" },
        { field: "tickets", label: "Tickets" },
        { field: "total", label: "Total" },
      ],
    },
  },
  emit: () => undefined,
});

function render(
  language: Language,
  data: WidgetViewProps<ReactNode>["data"],
  options: unknown = {},
  problems: string[] = [],
  interactions?: WidgetInteractions,
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "kpi-card",
    options,
    data,
    locale: language,
    // The workspace writes in `es` with the currency EUR, whatever the screen language.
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
      <KpiCard {...props} />
    </NextIntlClientProvider>,
  ).replace(/\s/g, " ");
}

const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("la tarjeta de indicador", () => {
  it("escribe la cifra abreviada, la variación, la meta y el minigráfico con el formato del espacio", () => {
    const problems: string[] = [];
    const html = render("es", { main: main("1200000"), extra: { trend } }, {}, problems);
    const text = plain(html);
    // From a million on the figure goes abbreviated; its unit, apart and smaller.
    expect(html).toMatch(/>1,5<span class="text-subtitle font-regular"> M<\/span>/);
    // (1,500,000.5 − 1,200,000) / 1,200,000 = 25.0 %
    expect(text).toContain("+25,0 %");
    expect(text).toContain("vs 1,2 M");
    expect(text).toContain("75,0 % de la meta de 2 M €");
    expect(html).toContain('data-direction="up"');
    expect(html).toContain("text-trend-up");
    expect(problems).toEqual([]);
  });

  it("contra el otro período: con el período en curso va en gris y sin juicio, cerrado dice mejor", () => {
    const compared = (inProgress: boolean): WidgetResult => ({
      ...main("1200000"),
      slots: { value: ["total"] },
      comparison: {
        measures: ["total"],
        values: [["1200000"]],
        against: { kind: "previous_period" },
        periods: {
          current: { from: "2031-03-01", to: "2031-03-31" },
          comparison: { from: "2031-02-01", to: "2031-02-28" },
          inProgress,
        },
      },
    });
    const open = render("es", { main: compared(true), extra: {} });
    expect(plain(open)).toContain("+25,0 % vs 1,2 M");
    expect(plain(open)).not.toContain("mejor");
    expect(open).not.toContain("text-trend");
    expect(plain(open)).toContain("Período en curso");
    const closed = render("es", { main: compared(false), extra: {} });
    expect(plain(closed)).toContain("mejor");
    expect(closed).toContain("text-trend-up");
    expect(plain(closed)).toContain("Comparado con 1 feb 2031 a 28 feb 2031");
  });

  it("la persona elige la forma: sin abreviar, con decimales fijos o como moneda", () => {
    const data = { main: main("1200000"), extra: {} };
    expect(plain(render("es", data, { abbreviate: "never" }))).toContain("1.500.000,5");
    expect(plain(render("es", data, { abbreviate: "never", decimals: 0 }))).toContain("1.500.001 ");
    expect(plain(render("es", data, { decimals: 2 }))).toContain("1,50 M");
    expect(plain(render("es", data, { format: "currency", abbreviate: "never" }))).toContain(
      "1.500.000,50 €",
    );
    // Under a million it does not abbreviate by itself, and with «siempre» it does.
    const small = { main: { ...main("400"), rows: [["950.5", "400", "2000"]] }, extra: {} };
    expect(plain(render("es", small))).toContain("950,5 ");
    expect(plain(render("es", small, { abbreviate: "always", showGoal: false }))).toContain(
      "vs 400",
    );
    const thousands = { main: { ...main("400"), rows: [["182430", "400", "2000"]] }, extra: {} };
    expect(plain(render("es", thousands))).toContain("182.430 ");
    expect(plain(render("es", thousands, { abbreviate: "always" }))).toContain("182,4 mil");
  });

  it("los decimales de la columna no redondean la cifra abreviada", () => {
    // A column of whole amounts (zero decimals): its decimals are those of the unit, not of the
    // million. 1,480,000 € is «1,5 M €», not «1 M €»; 1,500,000 is «1,5 M», not «2 M».
    const whole: WidgetResult = {
      columns: [
        { name: "total", type: "decimal", role: "measure", format: "currency", decimals: 0 },
        { name: "anterior", type: "decimal", role: "measure", decimals: 0 },
        { name: "meta", type: "decimal", role: "measure", format: "currency", decimals: 0 },
      ],
      rows: [["1480000", "1500000", "2350000"]],
      slots: { value: ["total"], against: ["anterior"], goal: ["meta"] },
      restRow: null,
      rowsBeforeLimit: 1,
      truncated: false,
    };
    const text = plain(render("es", { main: whole, extra: {} }));
    expect(text).toContain("1,5 M €");
    expect(text).not.toContain(" 1 M €");
    expect(text).toContain("vs 1,5 M");
    expect(text).not.toContain("vs 2 M");
    expect(text).toContain("de la meta de 2,4 M €");
    // Whole, the figure keeps the column decimals; and if the person sets them, they rule.
    expect(plain(render("es", { main: whole, extra: {} }, { abbreviate: "never" }))).toContain(
      "1.480.000 €",
    );
    expect(plain(render("es", { main: whole, extra: {} }, { decimals: 0 }))).toContain("1 M €");
  });

  it("los valores de más de 15 dígitos se escriben como llegaron, también en el minigráfico", () => {
    // 2^53 + 1: passed through `Number` it would read 9.007.199.254.740.992.
    const big = "9007199254740993";
    const only: WidgetResult = {
      columns: [{ name: "total", type: "integer", role: "measure" }],
      rows: [[big]],
      slots: { value: ["total"] },
      restRow: null,
      rowsBeforeLimit: 1,
      truncated: false,
    };
    const series: WidgetResult = {
      ...trend,
      columns: [
        { name: "dia", type: "date", role: "dimension" },
        { name: "total", type: "integer", role: "measure" },
      ],
      rows: [
        ["2026-03-01", "9007199254740991"],
        ["2026-03-02", big],
        ["2026-03-03", "9007199254740992"],
      ],
    };
    const html = render("es", { main: only, extra: { trend: series } }, { abbreviate: "never" });
    expect(plain(html)).toContain("9.007.199.254.740.993");
    expect(html).toContain(
      "Tendencia de 9.007.199.254.740.991 a 9.007.199.254.740.992, entre 9.007.199.254.740.991 y 9.007.199.254.740.993.",
    );
  });

  it("entre dos porcentajes la variación va en puntos, no como porcentaje de un porcentaje", () => {
    const rate: WidgetResult = {
      columns: [
        { name: "tasa", type: "decimal", role: "measure", format: "percent", decimals: 1 },
        { name: "antes", type: "decimal", role: "measure", format: "percent", decimals: 1 },
      ],
      rows: [["0.238", "0.244"]],
      slots: { value: ["tasa"], against: ["antes"] },
      restRow: null,
      rowsBeforeLimit: 1,
      truncated: false,
    };
    const html = render("es", { main: rate, extra: {} });
    expect(plain(html)).toContain("23,8 %");
    // 23.8 % − 24.4 % = −0.6 points
    expect(plain(html)).toContain("-0,6 pp");
    expect(plain(html)).not.toContain("-2,5 %");
    expect(html).toContain('data-direction="down"');
    // The same if the percentage is asked by the option and not by the column.
    const asked = render("es", { main: main("1200000"), extra: {} }, { format: "percent" });
    expect(plain(asked)).toContain(" pp");
  });

  it("el minigráfico va de lo antiguo a lo nuevo, marca el último punto y trae su tabla", () => {
    const html = render("es", { main: main("1200000"), extra: { trend } });
    expect(html).toContain('role="img"');
    expect(html).toContain("Tendencia de 10 a 30, entre 10 y 30.");
    const days = [...html.matchAll(/<th scope="row">([^<]*)<\/th>/g)].map((m) => m[1]);
    expect(days).toEqual(["1 mar 2026", "2 mar 2026", "3 mar 2026"]);
    // The stroke rises from left to right and the dot is at the last value.
    const straight = render("es", { main: main("1200000"), extra: { trend } }, { smooth: false });
    expect(straight).toContain('d="M0 100 L50 50 L100 0"');
    // By default it curves, level at each value, and ends at the same place.
    expect(html).toContain('d="M0 100 C20 100 30 50 50 50 C70 50 80 0 100 0"');
    expect(html).toContain('d="M100 0h0.01"');
    expect(html).toMatch(/stroke-\(length:--spacing\) stroke-chart-1/);
    expect(render("es", { main: main("1"), extra: { trend } }, { accent: "chart3" })).toContain(
      "stroke-chart-3",
    );
  });

  it("en inglés cambian los textos y no los números del espacio", () => {
    const problems: string[] = [];
    const html = render("en", { main: main("1200000"), extra: { trend } }, {}, problems);
    const text = plain(html);
    expect(text).toContain("vs 1,2 M");
    expect(text).toContain("75,0 % of the 2 M € goal");
    expect(text).toContain("Up");
    expect(html).toContain("Trend from 10 to 30, between 10 and 30.");
    expect(problems).toEqual([]);
  });

  it("una variación mala según la opción y una comparación sin base no dividen por cero", () => {
    expect(render("es", { main: main("1200000"), extra: {} }, { goodWhen: "down" })).toContain(
      "text-trend-down",
    );
    const neither = render("es", { main: main("1200000"), extra: {} }, { goodWhen: "neither" });
    expect(neither).not.toContain("text-trend-down");
    expect(neither).not.toContain("text-trend-up");
    const zero = render("es", { main: main("0"), extra: {} });
    expect(zero).toContain('data-direction="missing"');
    expect(plain(zero)).toContain("Sin comparación");
    expect(plain(zero)).not.toContain("vs ");
    // A missing value is said with the format's text, not with a zero, and not as a figure.
    const missing = render("es", {
      main: { ...main("10"), rows: [[null, "10", "2000"]] },
      extra: {},
    });
    expect(missing).toContain(
      '<span class="text-subtitle font-regular text-muted-foreground">(missing)</span>',
    );
    expect(missing).toContain('data-direction="missing"');
    expect(plain(missing)).not.toContain("de la meta");
  });

  it("lo que la persona apaga no se dibuja aunque sus datos estén", () => {
    const data = { main: main("1200000"), extra: { trend } };
    const all = render("es", data);
    expect(all).toContain("data-direction");
    expect(plain(all)).toContain("de la meta");
    expect(all).toContain('role="img"');
    const off = render("es", data, { showChange: false, showGoal: false, showTrend: false });
    expect(off).not.toContain("data-direction");
    expect(plain(off)).not.toContain("de la meta");
    expect(off).not.toContain("<svg");
    expect(plain(off).trim()).toBe("1,5 M");
  });

  it("sin comparación, sin meta y sin minigráfico solo dibuja el valor", () => {
    const only: WidgetResult = {
      columns: [{ name: "total", type: "integer", role: "measure" }],
      rows: [["42"]],
      slots: { value: ["total"] },
      restRow: null,
      rowsBeforeLimit: 1,
      truncated: false,
    };
    const html = render("es", { main: only, extra: {} });
    expect(plain(html).trim()).toBe("42");
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("data-direction");
  });

  it("con más puntos que el tope deja los últimos", () => {
    const rows = Array.from({ length: 400 }, (_, i) => [
      new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      String(i),
    ]);
    const html = render("es", { main: main("1"), extra: { trend: { ...trend, rows } } });
    expect([...html.matchAll(/<th scope="row">/g)]).toHaveLength(366);
    expect(html).toContain("Tendencia de 34 a 399");
  });

  it("una variación que se escribe 0,0 % no sube ni baja: ni flecha de subida ni color", () => {
    // 1,000,001 against 1,000,000 is +0.0001 %: with one decimal it is written «0,0 %», and the
    // arrow and color have to say the same as the text.
    const tiny: WidgetResult = {
      ...main("1000000"),
      rows: [["1000001", "1000000", "2000000"]],
    };
    const html = render("es", { main: tiny, extra: {} });
    expect(plain(html)).toContain("0,0 %");
    expect(html).toContain('data-direction="flat"');
    expect(html).not.toContain('data-direction="up"');
    expect(html).not.toContain("text-trend-up");
    expect(plain(html)).toContain("Sin cambio");
    expect(plain(html)).not.toContain("mejor");
  });

  it("si la variación es buena o mala se dice con una palabra, no solo con el color", () => {
    // With «good when going down», a rise is bad: red, and with its word in view and for the
    // reader.
    const data = { main: main("1200000"), extra: {} };
    const worse = render("es", data, { goodWhen: "down" });
    expect(worse).toContain('data-tone="danger"');
    expect(plain(worse)).toMatch(/Sube \+25,0 % peor vs 1,2 M/);
    expect(plain(render("en", data, { goodWhen: "down" }))).toMatch(/Up \+25,0 % worse vs 1,2 M/);
    const better = render("es", data);
    expect(better).toContain('data-tone="success"');
    expect(plain(better)).toMatch(/Sube \+25,0 % mejor vs 1,2 M/);
    // Without good or bad, there is no word.
    const neither = plain(render("es", data, { goodWhen: "neither" }));
    expect(neither).toContain("+25,0 %");
    expect(neither).not.toMatch(/mejor|peor/);
  });
  it("con interacciones en `select` la cifra es un botón que se nombra por lo que muestra", () => {
    const words = { es: "(mirar total)", en: "(show total)" };
    for (const language of ["es", "en"] as const) {
      const problems: string[] = [];
      const html = render(
        language,
        { main: main("1000"), extra: {} },
        {},
        problems,
        selecting("total"),
      );
      expect(problems).toEqual([]);
      expect(html).toContain('<button type="button" aria-pressed="true"');
      expect(plain(html)).toContain(words[language]);
    }
    const other = render("es", { main: main("1000"), extra: {} }, {}, [], selecting("ventas"));
    expect(other).toContain('aria-pressed="false"');
    // Without interactions (or in version 1) there is nothing to touch.
    expect(render("es", { main: main("1000"), extra: {} })).not.toContain("<button");
  });
});

describe("la tarjeta de indicador con monedas distintas (ADR 0223)", () => {
  it("no compara ni dice cuánto lleva de la meta: muestra cada cifra en lo suyo", () => {
    const base = main("1200000");
    const currencies = ["USD", "CLP", "CLP"];
    const problems: string[] = [];
    const html = render(
      "es",
      {
        main: {
          ...base,
          columns: base.columns.map((column, i) => ({
            ...column,
            format: "currency" as const,
            currency: currencies[i],
          })),
        },
        extra: {},
      },
      {},
      problems,
    );
    const text = plain(html);
    expect(html).toContain('data-direction="missing"');
    expect(text).toContain("Sin comparación");
    expect(text).not.toContain("de la meta de");
    expect(text).toContain("está en otra moneda o unidad");
    expect(problems).toEqual([]);
  });
});
