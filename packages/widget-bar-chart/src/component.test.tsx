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
import BarChart from "./component";
import { widget } from "./index";
import { barPlan } from "./model";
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
    { name: "meta", type: "decimal", role: "measure" },
  ],
  rows: [
    ["Centro", "120", "100"],
    ["Norte", "80", "90"],
  ],
  slots: { axis: ["tienda"], values: ["venta", "meta"] },
  restRow: null,
  rowsBeforeLimit: 2,
  truncated: false,
};

/** A chart that was made before version 3, as its conversion leaves it. */
const BEFORE = {
  figures: "axis",
  headline: "none",
  differences: "none",
  rest: "bar",
  fill: "full",
  lastInFull: false,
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
    type: "bar-chart",
    options: { ...BEFORE, ...(options as object) },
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
        <BarChart {...props} />
      </ChartThemeProvider>
    </NextIntlClientProvider>,
  );
}

const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("las barras", () => {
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

  it("dicen qué dibujan, con la leyenda arriba, en es y en en", () => {
    for (const [language, label] of [
      ["es", "Gráfico de barras de Venta, meta"],
      ["en", "Bar chart of Venta, meta"],
    ] as const) {
      const problems: string[] = [];
      const html = render(language, { main, extra: {} }, { names: ["Venta"] }, problems);
      expect(problems).toEqual([]);
      expect(html).toContain(`aria-label="${label}"`);
      expect(plain(html)).toBe("Venta meta");
    }
  });

  it("sin series lo dicen, y sin datos no dibujan nada (el estado es del visor)", () => {
    const none = { ...main, slots: { axis: ["tienda"], values: [] } };
    expect(plain(render("es", { main: none, extra: {} }))).toBe("Este gráfico no tiene series.");
    expect(plain(render("en", { main: none, extra: {} }))).toBe("This chart has no series.");
    expect(render("es", null)).toBe("");
    expect(plain(render("es", { main, extra: {} }, { showLegend: false }))).toBe("");
  });

  it("agrupadas de fábrica; apiladas y de lado cuando se pide", () => {
    const grouped = barPlan(main, readOptions({}));
    expect(grouped.horizontal).toBe(false);
    expect(grouped.series.map((part) => [part.type, part.stack])).toEqual([
      ["bar", null],
      ["bar", null],
    ]);
    const stacked = barPlan(main, readOptions({ stacked: true, horizontal: true }));
    expect(stacked.horizontal).toBe(true);
    expect(stacked.series.map((part) => part.stack)).toEqual(["values", "values"]);
  });
});

describe("las marcas de las barras (ADR 0194, punto 4)", () => {
  type Dict = Record<string, unknown>;
  const marked = {
    references: [
      { label: "Meta", kind: "value", value: 1.234567 },
      { label: "Promedio", kind: "average" },
    ],
    valueBands: [{ label: "Sano", from: 10, to: 20 }],
    annotations: [{ label: "Pico", at: "Centro", series: 0 }],
  };

  it("la meta que escribió la persona dice que es puesta; el promedio lo calcula la librería", () => {
    const option = seriesOption(main, barPlan(main, readOptions({ ...marked, horizontal: true })));
    const [first] = option.series;
    const lines = (first?.markLine as Dict | undefined)?.data;
    expect(lines).toEqual([
      { name: "Meta", xAxis: 1.234567, valueIs: "entered" },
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

describe("bars by their sign (version 2, ADR 0311)", () => {
  const gaps: WidgetResult = {
    ...main,
    columns: [
      { name: "week", type: "date", role: "dimension" },
      { name: "gap", type: "decimal", role: "measure" },
    ],
    rows: [
      ["2026-12-13", "-10"],
      ["2026-12-20", "5"],
    ],
    slots: { axis: ["week"], values: ["gap"] },
  };

  it("asks for them only when they are not stacked, and hides the axis of the values", () => {
    const plan = barPlan(gaps, readOptions({ bySign: true, showValueAxis: false }));
    expect(plan.showValueAxis).toBe(false);
    expect(plan.series.map((one) => one.bySign)).toEqual([true]);
    expect(barPlan(gaps, readOptions({})).series[0]?.bySign ?? false).toBe(false);
  });

  it("writes its note, and nothing without one", () => {
    const html = render("en", { main: gaps, extra: {} }, { note: "over or short of goal" });
    expect(plain(html)).toContain("over or short of goal");
    expect(plain(render("en", { main: gaps, extra: {} }))).not.toContain("over or short");
  });
});

describe("the bars on an axis (version 3, ADR 0336)", () => {
  /** The same, of figures that are added up. */
  const added: WidgetResult = {
    ...main,
    columns: main.columns.map((column) =>
      column.role === "measure" ? { ...column, agg: "sum" as const } : column,
    ),
  };

  it("say how much it all was and what it goes against, over the axis", () => {
    const problems: string[] = [];
    const html = render(
      "en",
      { main: added, extra: {} },
      { headline: "total", styles: ["solid", "target"], names: ["Sold", "Goal"] },
      problems,
    );
    expect(problems).toEqual([]);
    // 200 against 190; the dash before it is that of its line.
    expect(plain(html)).toMatch(/Sold.* 200 .*190 Goal/);
    expect(plain(html)).toContain("+5");
  });

  it("what is not added up says how many get there, instead of a sum of rates", () => {
    const html = render(
      "en",
      { main, extra: {} },
      { headline: "total", styles: ["solid", "target"], names: ["Sold", "Goal"] },
    );
    expect(plain(html)).toBe("Sold 1 of 2 reach Goal");
  });

  it("a stack with an average in it is not added up over its rows, whichever goes first", () => {
    const totalOf = (aggs: readonly ("sum" | "avg")[]) => {
      let measure = 0;
      const columns = main.columns.map((column) =>
        column.role === "measure" ? { ...column, agg: aggs[measure++] } : column,
      );
      return plain(
        render(
          "en",
          { main: { ...main, columns }, extra: {} },
          { headline: "total", stacked: true, names: ["Sold", "Goal"] },
        ),
      );
    };
    // 200 and 190: as two sums, they are 390.
    expect(totalOf(["sum", "sum"])).toContain("390");
    expect(totalOf(["sum", "avg"])).not.toContain("390");
    expect(totalOf(["avg", "sum"])).not.toContain("390");
  });

  it("a goal that nobody reaches says how many do", () => {
    const html = render(
      "en",
      { main, extra: {} },
      {
        headline: "met",
        styles: ["solid", "muted"],
        names: ["Sold", "Other"],
        references: [{ label: "Least", kind: "value", value: 100 }],
      },
    );
    expect(plain(html)).toMatch(/1 of 2/);
    expect(plain(html)).toContain("Least");
  });

  it("without the others, it says that they are missing", () => {
    const rest = { ...main, rows: [...main.rows, [null, "40", "30"]], restRow: 2 };
    const html = render("en", { main: rest, extra: {} }, { rest: "hidden", restName: "The rest" });
    expect(plain(html)).toContain("The rest");
    expect(plain(render("en", { main: rest, extra: {} }))).not.toContain("The rest");
  });
});

describe("what bars that are not added up are in all, as their source says (ADR 0426)", () => {
  const rate = { name: "late", label: "Late", type: "decimal", role: "measure" } as const;
  const LATE = { ...rate, format: "percent", decimals: 1, divided: true } as const;
  const of = (axis: "day" | "branch", rows: unknown[][]): WidgetResult => ({
    columns: [
      { name: axis, type: axis === "day" ? "date" : "text", role: "dimension" },
      LATE,
      { ...LATE, name: "goal", label: "Goal" },
    ],
    rows,
    slots: { axis: [axis], values: ["late"] },
    restRow: null,
    rowsBeforeLimit: rows.length,
    truncated: false,
  });
  const days = of("day", [
    ["2031-01-06", "0.1", "0.2"],
    ["2031-01-07", "0.3", "0.2"],
  ]);
  const branches = of("branch", [
    ["Centre", "0.1", "0.2"],
    ["North", "0.3", "0.2"],
  ]);
  const whole: WidgetResult = {
    ...days,
    columns: days.columns.slice(1),
    rows: [["0.166", "0.2"]],
    slots: { values: ["late"] },
    rowsBeforeLimit: 1,
  };
  const said = (
    main: WidgetResult,
    wholes: Record<string, WidgetResult | null> | undefined,
    options: object = {},
  ) =>
    plain(
      render(
        "en",
        { main, extra: {}, ...(wholes ? { wholes } : {}) },
        { headline: "total", ...options },
      ),
    );

  it("over dates it is not the last one, and over names it is no longer left out", () => {
    expect(said(days, { whole })).toMatch(/^Late, .*16,6/);
    expect(said(days, { whole })).not.toContain("30,0");
    expect(said(branches, { whole })).toMatch(/^Late, overall 16,6/);
    // The source could not say it, or nobody could ask it: names have no last one.
    expect(said(days, { whole: null })).not.toMatch(/30,0|16,6/);
    expect(said(branches, undefined)).not.toMatch(/30,0|16,6/);
  });

  it("with a goal, names still say how many get there", () => {
    const against = { ...branches, slots: { axis: ["branch"], values: ["late", "goal"] } };
    const all = { ...whole, slots: { values: ["late", "goal"] } };
    expect(said(against, { whole: all }, { styles: ["solid", "target"] })).toBe(
      "Late 1 of 2 reach Goal",
    );
  });

  it("is asked for only while it is said", () => {
    const needed = (options: object) =>
      widget.versions[3]?.says?.({ options, slots: { axis: ["day"], values: ["late", "goal"] } });
    expect(needed({})).toEqual(["whole"]);
    expect(needed({ headline: "last" })).toEqual([]);
    expect(needed({ headline: "none" })).toEqual([]);
    expect(needed({ headline: "none", stacked: true })).toEqual(["whole"]);
  });
});
