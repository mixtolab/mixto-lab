import { readFileSync } from "node:fs";
import type { WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { type CellHead, CellHeadProvider } from "@mixto/widgets-kit/cell-head";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import KpiRow from "./component";

type Language = "es" | "en";

/** The app texts, the same a person sees: none is copied here. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const result = (overrides: Partial<WidgetResult> = {}): WidgetResult => ({
  columns: [
    { name: "ventas", type: "decimal", role: "measure", format: "currency", decimals: 0 },
    { name: "tickets", type: "integer", role: "measure" },
    { name: "ventas_antes", type: "decimal", role: "measure", format: "currency", decimals: 0 },
    { name: "tickets_antes", type: "integer", role: "measure" },
  ],
  rows: [["1500", "80", "1000", "100"]],
  slots: { values: ["ventas", "tickets"], against: ["ventas_antes", "tickets_antes"] },
  restRow: null,
  rowsBeforeLimit: 1,
  truncated: false,
  ...overrides,
});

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
  main: WidgetResult,
  options: unknown = {},
  problems: string[] = [],
  interactions?: WidgetInteractions,
  extra: Record<string, WidgetResult> = {},
  head: CellHead | null = null,
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "kpi-row",
    // These say how it looks when they do not ask for the strip.
    options: { look: "row", ...(options as object) },
    data: { main, extra },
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
      <CellHeadProvider value={head}>
        <KpiRow {...props} />
      </CellHeadProvider>
    </NextIntlClientProvider>,
  ).replace(/\s/g, " ");
}

const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("la fila de indicadores", () => {
  it("un promedio sin decimales elegidos se escribe corto, con los que elija, esos (ADR 0261)", () => {
    const main = result({
      columns: [{ name: "promedio", type: "decimal", role: "measure", divided: true }],
      rows: [["15189.660119047619047619"]],
      slots: { values: ["promedio"] },
    });
    expect(plain(render("es", main))).toContain("15.189,66 ");
    expect(plain(render("es", main))).not.toContain("15.189,660");
    expect(plain(render("es", main, { indicators: [{ decimals: 4 }] }))).toContain("15.189,6601 ");
  });

  it("sin otra medida, compara con el otro período que trae la forma", () => {
    const main = result({
      slots: { values: ["ventas", "tickets"] },
      comparison: {
        measures: ["ventas"],
        values: [["1200"]],
        against: { kind: "previous_period" },
        periods: {
          current: { from: "2031-03-01", to: "2031-03-31" },
          comparison: { from: "2031-02-01", to: "2031-02-28" },
          inProgress: false,
        },
      },
    });
    const problems: string[] = [];
    const text = plain(render("es", main, {}, problems));
    expect(text).toContain("+25,0 %");
    expect(text).toContain("vs 1200");
    expect(text).toContain("Comparado con 1 feb 2031 a 28 feb 2031");
    // What was not compared shows no variation.
    expect(text.split("vs ").length).toBe(2);
    expect(problems).toEqual([]);
  });

  it("dice cuando la comparación no se pudo calcular, y la cifra llega igual", () => {
    const main = result({ slots: { values: ["ventas"] }, comparison: { failed: true } });
    const text = plain(render("es", main));
    expect(text).toContain("1500");
    expect(text).toContain("No se pudo comparar.");
  });

  it("dice por qué no se pudo comparar, en el idioma de quien mira", () => {
    const main = result({
      slots: { values: ["ventas"] },
      comparison: { failed: true, cause: "too_much_data" },
    });
    expect(plain(render("es", main))).toContain("hay demasiados datos en uno de los dos períodos");
    expect(plain(render("en", main))).toContain("one of the two periods has too much data");
  });

  it("con la forma de tendencia, cada indicador dibuja la suya", () => {
    const trend = result({
      columns: [
        { name: "dia", type: "date", role: "dimension" },
        { name: "ventas", type: "decimal", role: "measure" },
        { name: "tickets", type: "integer", role: "measure" },
      ],
      rows: [
        ["2030-01-02", "900", "7"],
        ["2030-01-01", "600", "9"],
      ],
      slots: { axis: ["dia"], values: ["ventas", "tickets"] },
    });
    const html = render("es", result(), {}, [], undefined, { trend });
    expect(html.match(/role="img"/g)).toHaveLength(2);
    // From the oldest to the newest, and each with the figures of its indicator.
    expect(html).toContain("Tendencia de 600 a 900, entre 600 y 900");
    expect(html).toContain("Tendencia de 9 a 7");
    // They curve, unless straight ones are asked for.
    expect(html).toContain('d="M0 100 C40 100 60 0 100 0"');
    const straight = render("es", result(), { smooth: false }, [], undefined, { trend });
    expect(straight).toContain('d="M0 100 L100 0"');
    const off = render("es", result(), { showTrend: false }, [], undefined, { trend });
    expect(off).not.toContain('role="img" aria-label="Tendencia');
  });

  it("dibuja un indicador por columna, con su nombre, su cifra y su variación", () => {
    const problems: string[] = [];
    const html = render("es", result(), {}, problems);
    expect([...html.matchAll(/<dt[^>]*>([^<]*)<\/dt>/g)].map((m) => m[1])).toEqual([
      "ventas",
      "tickets",
    ]);
    const text = plain(html);
    expect(text).toContain("1500 €");
    // (1500 − 1000) / 1000 and (80 − 100) / 100
    expect(text).toContain("+50,0 %");
    expect(text).toContain("-20,0 %");
    expect(text).toContain("vs 1000 €");
    expect(html).toContain('data-direction="up"');
    expect(html).toContain('data-direction="down"');
    expect(problems).toEqual([]);
  });

  it("sin nombre propio lleva el de la columna o la métrica, no el técnico", () => {
    const columns = result().columns.map((column) =>
      column.name === "ventas" ? { ...column, label: "Venta neta" } : column,
    );
    const html = render("es", result({ columns }), { indicators: [{}, { label: "Boletas" }] });
    expect([...html.matchAll(/<dt[^>]*>([^<]*)<\/dt>/g)].map((m) => m[1])).toEqual([
      "Venta neta",
      "Boletas",
    ]);
  });

  it("cada indicador lleva los ajustes de su lugar: nombre, qué es bueno, forma y decimales", () => {
    const html = render("es", result(), {
      indicators: [
        { label: "Venta neta", goodWhen: "down", format: "number", decimals: 2 },
        { label: "", goodWhen: "down" },
      ],
    });
    // An empty name leaves the column's.
    expect([...html.matchAll(/<dt[^>]*>([^<]*)<\/dt>/g)].map((m) => m[1])).toEqual([
      "Venta neta",
      "tickets",
    ]);
    expect(html).toMatch(/data-direction="up"[^>]*text-trend-down/);
    expect(html).toMatch(/data-direction="down"[^>]*text-trend-up/);
    expect(plain(html)).toContain("1500,00 ");
    expect(plain(html)).not.toContain("1500 €");
    // Without settings, going up is good.
    const plainRow = render("es", result());
    expect(plainRow).toMatch(/data-direction="up"[^>]*text-trend-up/);
    expect(plainRow).toMatch(/data-direction="down"[^>]*text-trend-down/);
  });

  it("la línea entre indicadores y la variación se pueden apagar", () => {
    expect(render("es", result())).toContain("before:bg-border");
    expect(render("es", result(), { dividers: false })).not.toContain("before:bg-border");
    const off = render("es", result(), { showChange: false });
    expect(off).not.toContain("data-direction");
    expect(plain(off)).not.toContain("vs ");
  });

  it("en inglés cambian los textos y no los números del espacio", () => {
    const problems: string[] = [];
    const text = plain(render("en", result(), {}, problems));
    expect(text).toContain("vs 1000 €");
    expect(text).toContain("Down");
    expect(text).toContain("1500 €");
    expect(problems).toEqual([]);
  });

  it("un indicador sin su medida de comparación solo muestra el valor", () => {
    const html = render(
      "es",
      result({ slots: { values: ["ventas", "tickets"], against: ["ventas_antes"] } }),
    );
    expect([...html.matchAll(/data-direction/g)]).toHaveLength(1);
    expect(plain(html)).toContain("80");
  });

  it("un campo repetido en la ranura dibuja los dos indicadores", () => {
    const html = render("es", result({ slots: { values: ["ventas", "ventas"] } }));
    expect([...html.matchAll(/<dt/g)]).toHaveLength(2);
  });

  it("sin indicadores dice que no hay", () => {
    expect(plain(render("es", result({ slots: {} })))).toContain("no tiene indicadores");
  });

  it("una comparación contra cero o contra nada no inventa una variación", () => {
    const html = render("es", result({ rows: [["1500", null, "0", "100"]] }));
    expect(html).toContain('data-direction="missing"');
    expect(plain(html)).toContain("Sin comparación");
    expect(plain(html)).toContain("(missing)");
  });

  it("entre dos porcentajes, una variación que se escribe 0,0 pp no sube", () => {
    const rates = result({
      columns: [
        { name: "tasa", type: "decimal", role: "measure", format: "percent", decimals: 1 },
        { name: "antes", type: "decimal", role: "measure", format: "percent", decimals: 1 },
      ],
      rows: [["0.2440001", "0.244"]],
      slots: { values: ["tasa"], against: ["antes"] },
    });
    const html = render("es", rates);
    expect(plain(html)).toContain("0,0 pp");
    expect(html).toContain('data-direction="flat"');
    expect(html).not.toContain("text-trend-up");
  });

  it("si la variación es buena o mala se dice con una palabra, por indicador", () => {
    // Sales go up (good) and tickets go down; with «good when going down» the drop in tickets is
    // good.
    const text = plain(render("es", result(), { indicators: [{}, { goodWhen: "down" }] }));
    expect(text).toMatch(/Sube \+50,0 % mejor/);
    expect(text).toMatch(/Baja -20,0 % mejor/);
    expect(plain(render("es", result()))).toMatch(/Baja -20,0 % peor/);
  });

  it("el nombre largo de un indicador se lee entero: se parte en renglones, no se corta", () => {
    const long = "Venta neta acumulada del trimestre en las tiendas del centro";
    expect(long).toHaveLength(60);
    const html = render("es", result(), { indicators: [{ label: long }] });
    const name = /<dt class="([^"]*)">([^<]*)<\/dt>/.exec(html);
    expect(name?.[2]).toBe(long);
    const classes = (name?.[1] ?? "").split(" ");
    expect(classes).toContain("break-words");
    expect(classes).not.toContain("truncate");
    expect(
      classes.filter((c) =>
        /^(line-clamp|text-ellipsis|overflow-hidden|whitespace-nowrap)/.test(c),
      ),
    ).toEqual([]);
  });
  it("con interacciones en `select` cada indicador es un botón, y la métrica elegida se marca", () => {
    for (const language of ["es", "en"] as const) {
      const problems: string[] = [];
      const html = render(language, result(), {}, problems, selecting("tickets"));
      expect(problems).toEqual([]);
      expect(
        [...html.matchAll(/<button type="button" aria-pressed="(true|false)"[^>]*>([^<]*)</g)].map(
          (m) => [m[2], m[1]],
        ),
      ).toEqual([
        ["ventas", "false"],
        ["tickets", "true"],
      ]);
    }
    // Without interactions (or in version 1) there is nothing to touch.
    expect(render("es", result())).not.toContain("<button");
  });
});

describe("the leading indicator and its goal (version 4, ADR 0296)", () => {
  const main = result({
    columns: [
      ...result().columns,
      { name: "meta", type: "decimal", role: "measure", format: "currency", decimals: 0 },
    ],
    rows: [["1500", "80", "1000", "100", "1250"]],
    slots: {
      values: ["ventas", "tickets"],
      against: ["ventas_antes", "tickets_antes"],
      goal: ["meta"],
    },
  });

  it("leads the row with the first one, and says how far it got toward its goal", () => {
    const problems: string[] = [];
    const html = render("es", main, {}, problems);
    expect(html.match(/data-lead=""/g)).toHaveLength(1);
    expect(plain(html)).toContain("Meta 120,0 % de 1250");
    // The bar stops at full, the figure does not.
    expect(html).toContain('data-share="100"');
    expect(problems).toEqual([]);
  });

  it("keeps them all one size when nothing is to lead", () => {
    expect(render("es", main, { highlightFirst: false })).not.toContain("data-lead");
  });

  it("draws no goal for the value that has none", () => {
    expect(plain(render("es", main)).split("Meta ").length).toBe(2);
  });
});

describe("the strip (version 5, ADR 0311)", () => {
  const measure = (name: string) => ({ name, type: "decimal", role: "measure" }) as const;
  const main: WidgetResult = {
    columns: [measure("sales"), { ...measure("share"), format: "percent" }, measure("gap")],
    rows: [["534953", 0.992, "-4081.99"]],
    slots: { values: ["sales", "share"], gap: ["gap"] },
    restRow: null,
    rowsBeforeLimit: 1,
    truncated: false,
  };
  const goals = (slot: string, rows: unknown[][]): WidgetResult => ({
    columns: [
      { name: slot, type: slot === "axis" ? "date" : "text", role: "dimension" },
      measure("value"),
      measure("goal"),
    ],
    rows,
    slots: { [slot]: [slot], value: ["value"], goal: ["goal"] },
    restRow: null,
    rowsBeforeLimit: rows.length,
    truncated: false,
  });
  const members = goals("name", [
    ["Coast", "77", "100"],
    ["North", "97", "100"],
    ["South", "120", "100"],
  ]);
  const steps = goals("axis", [
    ["2026-12-20", "120", "100"],
    ["2026-12-06", "90", "100"],
    ["2026-12-13", "100", "100"],
  ]);
  const options = {
    look: "strip",
    indicators: [
      { label: "Sales", icon: "money" },
      { label: "Of goal", gap: 0, gapDecimals: 0 },
    ],
    members: { label: "Stores on goal", icon: "store" },
    steps: { label: "Weeks on goal", icon: "calendar" },
  };
  const strip = (extra: Record<string, WidgetResult>, given: WidgetResult = main) => {
    const problems: string[] = [];
    const text = plain(render("en", given, options, problems, undefined, extra));
    expect(problems).toEqual([]);
    return text;
  };

  it("says what is short, who is missing and how the last ones went", () => {
    const text = strip({ members, steps });
    expect(text).toMatch(/Of goal .*4\D?082 short/);
    expect(text).toMatch(/Stores on goal 1 of 3 North is close, Coast is not/);
    // By date, not by the order they come in: the last two reached it.
    expect(text).toMatch(/Weeks on goal 2 of 3 the last 2 in a row/);
  });

  it("says it too when all of them reach it, and when it lands right on the goal", () => {
    const all = goals("name", [["South", "120", "100"]]);
    const text = strip({ members: all }, { ...main, rows: [["1", 1, "0"]] });
    expect(text).toContain("all of them");
    expect(text).toContain("right on goal");
  });

  it("says it when it could not compare, instead of leaving the line empty", () => {
    const text = strip({ members }, { ...main, comparison: { failed: true } });
    expect(text).toMatch(/Sales .*Couldn.t compare.*Of goal/);
    expect(text).toContain("Stores on goal 1 of 3");
  });

  it("says why it could not compare, like the other looks (ADR 0312)", () => {
    const comparison = { failed: true, cause: "too_much_data" } as const;
    expect(strip({}, { ...main, comparison })).toContain(
      "one of the two periods has too much data",
    );
  });

  it("up to the same day, says which dates it compares with and not a whole period (ADR 0312)", () => {
    const text = strip(
      {},
      {
        ...main,
        comparison: {
          periods: {
            current: { from: "2026-12-01", to: "2026-12-31" },
            comparison: { from: "2026-11-01", to: "2026-11-12" },
            inProgress: true,
            samePoint: true,
          },
          against: { kind: "previous_period" },
          measures: ["sales"],
          values: [["500000"]],
        },
      },
    );
    expect(text).toMatch(/Sales \S+ \+7,0\D?% 500\D?000, 1\D+12 nov\D+2026/i);
    expect(text).not.toContain("whole");
  });

  const compared = (
    periods: object,
    given: object = {},
    own: object = {},
    extra: Record<string, WidgetResult> = {},
  ) => {
    const problems: string[] = [];
    const comparison = {
      periods,
      against: { kind: "previous_year" },
      measures: ["sales"],
      values: [["500000"]],
    } as unknown as NonNullable<WidgetResult["comparison"]>;
    const html = render(
      "en",
      { ...main, comparison },
      { look: "strip", indicators: [{ label: "Sales", ...own }], ...given },
      problems,
      undefined,
      extra,
    );
    expect(problems).toEqual([]);
    return html;
  };
  const YEARS = {
    current: { from: "2026-01-01", to: "2026-12-31" },
    comparison: { from: "2025-01-01", to: "2025-12-31" },
    inProgress: false,
  };

  it("puts the change beside its figure and, under it, what it was and when (ADR 0422)", () => {
    const html = compared(YEARS);
    expect(plain(html)).toMatch(/Sales 534\D?953 \+7,0\D?% better 500\D?000 in 2025/);
    // The change is on the line of the figure, and has a tone; what it was has none.
    expect(html).toMatch(/data-tone="good"[^>]*>\+7,0/);
    expect(html).toMatch(/data-tone="plain"[^>]*>500/);
    expect(compared(YEARS, {}, { goodWhen: "down" })).toMatch(/data-tone="bad"[^>]*>\+7,0/);
  });

  it("says what whoever builds the page asks for: no dates, no value or no change", () => {
    expect(plain(compared(YEARS, { showPeriods: false }))).toMatch(/500\D?000, previous year/i);
    expect(plain(compared(YEARS, { showComparedValue: false }))).toContain("against 2025");
    const neither = { showPeriods: false, showComparedValue: false };
    expect(plain(compared(YEARS, neither))).toContain("against the previous year");
    const quiet = plain(compared(YEARS, { showChange: false }));
    expect(quiet).not.toContain("2025");
    expect(quiet).not.toContain("7,0");
  });

  it("does not judge a period that is open, and says that the other one is whole", () => {
    const html = compared({ ...YEARS, inProgress: true });
    expect(html).toMatch(/data-tone="plain"[^>]*>\+7,0/);
    expect(plain(html)).toContain("in 2025, whole");
  });

  it("under a title, leaves the period to be said once beside it (ADR 0472)", () => {
    const two = (given: Partial<WidgetResult> = {}): WidgetResult => ({
      ...main,
      slots: { values: ["sales", "share"] },
      comparison: {
        periods: YEARS,
        against: { kind: "previous_year" },
        measures: ["sales", "share"],
        values: [["500000", "0.5"]],
      } as unknown as NonNullable<WidgetResult["comparison"]>,
      ...given,
    });
    const under = (given: WidgetResult, title: string | null, options: object = {}) => {
      const head = title === null ? null : { title, lead: null, beside: null, aside: null };
      const html = render("en", given, { look: "strip", ...options }, [], undefined, {}, head);
      return [...html.matchAll(/data-tone="plain"[^>]*>([^<]*)</g)].map(([, text]) => text);
    };
    const [sales] = under(two(), "Sales so far");
    expect(sales).toMatch(/^500\D?000$/);
    expect(under(two(), null)[0]).toMatch(/^500\D?000 in 2025$/);
    // Without the value there is no second line left.
    expect(under(two(), "Sales so far", { showComparedValue: false })).toEqual([]);
    // With only one figure, what it was goes with when.
    const one = two({ slots: { values: ["sales"] } });
    expect(under(one, "Sales so far")[0]).toMatch(/in 2025$/);
  });

  it("draws how each one is coming along, if the page brings it and it is not turned off", () => {
    const trend: WidgetResult = {
      columns: [{ name: "day", type: "date", role: "dimension" }, measure("sales")],
      rows: [
        ["2026-12-01", "3"],
        ["2026-12-02", "5"],
      ],
      slots: { axis: ["day"], values: ["sales"] },
      restRow: null,
      rowsBeforeLimit: 2,
      truncated: false,
    };
    expect(compared(YEARS, {}, {}, { trend }).match(/<figure/g)).toHaveLength(1);
    expect(compared(YEARS, { showTrend: false }, {}, { trend })).not.toContain("<figure");
  });

  it("fills the whole place of the chosen figure, and each one is a button", () => {
    const given: WidgetResult = { ...main, slots: { values: ["sales", "share"] } };
    const html = render("en", given, { look: "strip" }, [], selecting("share"));
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).toMatch(/aria-pressed="true"[^>]*>share</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>sales</);
    expect(html).toContain("has-[[aria-pressed=true]]:bg-primary/10");
  });

  it("takes twelve, and lets none of them without a cell", () => {
    const names = Array.from({ length: 12 }, (_, at) => `m${at}`);
    const many: WidgetResult = {
      ...main,
      columns: names.map(measure),
      rows: [names.map((_, at) => (at === 4 ? null : String(at * 1000)))],
      slots: { values: names },
    };
    const html = render("en", many, { look: "strip" });
    expect(html.match(/data-strip=/g)).toHaveLength(12);
    expect(html).toContain("@cell-3xl:grid-cols-6");
  });

  it("does not count what has no goal", () => {
    const none = goals("name", [["South", "120", null]]);
    const text = strip({ members: none, steps });
    expect(text).not.toContain("Stores on goal");
    expect(text).toContain("Weeks on goal 2 of 3");
  });
});
