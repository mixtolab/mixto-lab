import { readFileSync } from "node:fs";
import { checkChartOption } from "@mixto/charts";
import { factoryTheme } from "@mixto/core";
import type { WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { Headline, partialText, type SaidSummary } from "@mixto/widgets-kit/headline";
import { seriesFields, seriesOption } from "@mixto/widgets-kit/series";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import LineChart, { linePlan, planWith } from "./component";
import { widget } from "./index";
import { readOptions as readAny } from "./options";

type Language = "es" | "en";

/**
 * The line with its figures on an axis, as it was before version 6 (ADR 0339): what is tried here
 * is how it is drawn. In columns nothing is drawn until the box is measured, and `figures.test.ts`
 * tries what each column says.
 */
const ON_AN_AXIS = { area: "none", axisStart: "values", figures: "axis", headline: "none" };
const onAnAxis = (options: unknown) => ({ ...ON_AN_AXIS, ...(options as object) });
const readOptions = (options: unknown) => readAny(onAnAxis(options));

/** The app texts, the same a person sees: none is copied here. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const main = (projection: boolean): WidgetResult => ({
  columns: [
    { name: "dia", type: "date", role: "dimension" },
    { name: "venta", type: "decimal", role: "measure" },
    { name: "tickets", type: "integer", role: "measure" },
    { name: "plan", type: "decimal", role: "measure" },
  ],
  rows: [
    ["2026-03-01", "10", 3, null],
    ["2026-03-02", "20", 4, "22"],
    ["2026-03-03", null, null, "30"],
  ],
  slots: {
    axis: ["dia"],
    values: ["venta", "tickets"],
    ...(projection ? { projection: ["plan"] } : {}),
  },
  restRow: null,
  rowsBeforeLimit: 3,
  truncated: false,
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
    type: "line-chart",
    options: onAnAxis(options),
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
        <LineChart {...props} />
      </ChartThemeProvider>
    </NextIntlClientProvider>,
  );
}

const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("la línea", () => {
  it("con interacciones en `select`, su nombre dice que se elige con un clic o un toque", () => {
    const interactions: WidgetInteractions = {
      events: { select: { writes: ["metrica"], selects: [], clears: [], opens: false } },
      variables: {},
      emit: () => {},
    };
    const problems: string[] = [];
    const chosen = render("es", { main: main(true), extra: {} }, {}, problems, interactions);
    const label = /aria-label="([^"]*)"/.exec(chosen)?.[1] ?? "";
    expect(problems).toEqual([]);
    expect(label).toMatch(
      /\. Se elige un punto o una categoría con un clic o un toque; con el teclado, todavía no\.$/,
    );
    const english = render("en", { main: main(true), extra: {} }, {}, problems, interactions);
    expect(/aria-label="([^"]*)"/.exec(english)?.[1]).toMatch(/not with the keyboard yet\.$/);
    // Without interactions it says nothing about choosing.
    expect(render("es", { main: main(true), extra: {} })).not.toContain("Se elige");
  });

  it("dice qué dibuja, con la leyenda arriba y el nombre que puso la persona, en es y en en", () => {
    for (const [language, label, note] of [
      ["es", "Gráfico de líneas de Venta neta, tickets", "Punteada: proyección."],
      ["en", "Line chart of Venta neta, tickets", "Dashed: projection."],
    ] as const) {
      const problems: string[] = [];
      const html = render(
        language,
        { main: main(true), extra: {} },
        { names: ["Venta neta"] },
        problems,
      );
      expect(problems).toEqual([]);
      expect(html).toContain(`aria-label="${label}"`);
      expect(plain(html)).toBe(`Venta neta tickets ${note}`);
    }
  });

  it("sin proyección no dice que hay una; con una sola serie o sin leyenda, no la pone", () => {
    expect(plain(render("es", { main: main(false), extra: {} }))).toBe("venta tickets");
    expect(plain(render("es", { main: main(false), extra: {} }, { showLegend: false }))).toBe("");
    const one = { ...main(false), slots: { axis: ["dia"], values: ["venta"] } };
    expect(plain(render("es", { main: one, extra: {} }))).toBe("");
  });

  it("sin series lo dice, y sin datos no dibuja nada (el estado es del visor)", () => {
    const none = { ...main(false), slots: { axis: ["dia"], values: [] } };
    expect(plain(render("es", { main: none, extra: {} }))).toBe("Este gráfico no tiene series.");
    expect(render("es", null)).toBe("");
  });

  it("con el otro período, cada serie lleva detrás la suya, apagada y con su nombre", () => {
    const compared: WidgetResult = {
      ...main(false),
      comparison: {
        measures: ["venta", "tickets"],
        values: ["8", "15", "9"].map((value) => [value, null]),
        against: { kind: "previous_period" },
        periods: {
          current: { from: "2031-03-01", to: "2031-03-31" },
          comparison: { from: "2031-02-01", to: "2031-02-28" },
          inProgress: true,
        },
      },
    };
    const chosen = readOptions({});
    const plan = linePlan(compared, chosen);
    const named = {
      ...plan,
      series: plan.series.map((part) => ({ ...part, compared: `${part.name} antes` })),
    };
    const option = seriesOption(compared, named, "EUR");
    checkChartOption(option);
    const series = option.series as unknown as readonly {
      name: string;
      compared?: boolean;
      data: unknown[];
    }[];
    expect(series.map((one) => [one.name, one.compared === true])).toEqual([
      ["venta", false],
      ["venta antes", true],
      ["tickets", false],
      ["tickets antes", true],
    ]);
    expect(series[1]?.data).toEqual([
      { value: 8, row: 0 },
      { value: 15, row: 1 },
      { value: 9, row: 2 },
    ]);
    // A click on the previous one chooses the same measure as its series.
    expect(seriesFields(compared, named)).toEqual(["venta", "venta", "tickets", "tickets"]);
    expect(plain(render("es", { main: compared, extra: {} }))).toContain("Período en curso");
    const html = plain(
      render("es", { main: { ...main(false), comparison: { failed: true } }, extra: {} }),
    );
    expect(html).toContain("No se pudo comparar");
  });

  it("apila y rellena, y empareja cada proyección con su valor por el lugar", () => {
    const plan = linePlan(main(true), readOptions({ area: "stacked" }));
    expect(plan.series.map((part) => [part.name, part.stack, part.area, part.projection])).toEqual([
      ["venta", "values", true, "projection"],
      ["tickets", "values", true, null],
    ]);
    const flat = linePlan(main(false), readOptions({ area: "none" }));
    expect(flat.series.map((part) => [part.stack, part.area, part.projection])).toEqual([
      [null, false, null],
      [null, false, null],
    ]);
  });
});

describe("las marcas de la línea (ADR 0194, punto 4)", () => {
  type Dict = Record<string, unknown>;
  const marked = {
    references: [
      { label: "Meta", kind: "value", value: 1.234567 },
      { label: "Promedio", kind: "average" },
    ],
    valueBands: [{ label: "Sano", from: 10, to: 20 }],
    annotations: [{ label: "Pico", at: "2026-03-02", series: 0 }],
  };

  it("la meta que escribió la persona dice que es puesta; el promedio lo calcula la librería", () => {
    const option = seriesOption(main(true), linePlan(main(true), readOptions(marked)));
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

describe("a line looked at on its own (version 6, ADR 0339)", () => {
  const note = (series: number) => ({ label: `N${series}`, at: "2026-03-02", series });
  const plan = linePlan(main(true), readOptions({ annotations: [note(0), note(1)] }));
  const second = plan.series.filter((part) => part.position === 1);

  it("keeps its own annotations, over itself, and leaves those of the others", () => {
    expect(planWith(plan, second).marks.annotations).toEqual([{ ...note(1), series: 0 }]);
    expect(planWith(plan, plan.series).marks.annotations).toEqual([note(0), note(1)]);
  });

  it("sums up what is seen with its dates, and offers the others with their figure", () => {
    const problems: string[] = [];
    const chosen = { headline: "total", measures: "single" };
    const html = render("es", { main: main(false), extra: {} }, chosen, problems);
    expect(problems).toEqual([]);
    expect(plain(html)).toContain("venta, 2 mar 20 ");
    expect([...html.matchAll(/aria-pressed="(\w+)"/g)].map(([, on]) => on)).toEqual([
      "true",
      "false",
    ]);
  });

  it("draws nothing before knowing whether the figures fit", () => {
    const html = render("es", { main: main(false), extra: {} }, { figures: "columns" });
    expect(html).not.toContain("aria-label");
  });
});

describe("how each line is told apart (version 3, ADR 0296)", () => {
  const options = { area: "filled", styles: ["solid", "muted"] };
  const drawn = (given: unknown) => {
    const data = main(false);
    return seriesOption(data, linePlan(data, readOptions(given)), "EUR") as unknown as {
      series: readonly Record<string, unknown>[];
      yAxis: { scale?: boolean };
    };
  };

  it("grays the one compared against, without filling under it, and writes last values", () => {
    const [first, second] = drawn(options).series;
    expect(first).toMatchObject({ lastValue: true, areaStyle: {} });
    expect(second).toMatchObject({ muted: true, lastValue: true });
    expect(second).not.toHaveProperty("areaStyle");
  });

  it("fills nothing if nobody asked: an axis that fits the data would exaggerate the fill", () => {
    for (const one of drawn({}).series) expect(one).not.toHaveProperty("areaStyle");
  });

  it("fits the axis to the data unless it is asked to start at zero, or stacked", () => {
    expect(drawn({}).yAxis.scale).toBe(true);
    expect(drawn({ axisStart: "zero" }).yAxis.scale).toBeUndefined();
    expect(drawn({ area: "stacked" }).yAxis.scale).toBeUndefined();
  });

  it("takes the chosen color in the drawing and in the legend (version 5, ADR 0329)", () => {
    const [first, second] = drawn({ colors: ["auto", "chart5"] }).series;
    expect(first).not.toHaveProperty("palettePlace");
    expect(second).toMatchObject({ palettePlace: 4 });
    const html = render("en", { main: main(false), extra: {} }, { colors: ["auto", "chart5"] });
    expect(html).toContain("bg-chart-1");
    expect(html).toContain("bg-chart-5");
    expect(html).not.toContain("bg-chart-2");
  });
});

describe("what whoever builds the page changes on screen (version 6, ADR 0339)", () => {
  type Dict = Record<string, unknown>;
  const compared: WidgetResult = {
    ...main(false),
    slots: { axis: ["dia"], values: ["venta"] },
    comparison: {
      measures: ["venta"],
      values: [["8"], ["15"], ["9"]],
      against: { kind: "previous_period" },
      periods: null,
    },
  } as unknown as WidgetResult;
  const drawn = (given: object, data: WidgetResult = main(false), before?: string) => {
    const plan = linePlan(data, readOptions(given));
    const option = seriesOption(
      data,
      { ...plan, series: plan.series.map((part) => ({ ...part, compared: before })) },
      "EUR",
    );
    checkChartOption(option);
    return option as unknown as { xAxis: Dict; yAxis: Dict; tooltip: Dict; series: Dict[] };
  };

  it("the axes: where they start and end, what they are called and what is seen of them", () => {
    const { xAxis, yAxis } = drawn({
      axisMin: 5,
      axisMax: 50,
      valueTitle: "Degrees",
      categoryTitle: "Day",
      showCategories: false,
      gridLines: false,
    });
    expect(yAxis).toMatchObject({ min: 5, max: 50, name: "Degrees", splitLine: { show: false } });
    expect(xAxis).toMatchObject({ name: "Day", axisLabel: { show: false } });
    const untouched = drawn({});
    for (const key of ["min", "max", "name", "splitLine", "show"]) {
      expect(untouched.yAxis).not.toHaveProperty(key);
    }
    expect(untouched.xAxis).not.toHaveProperty("name");
    expect(untouched.xAxis).not.toHaveProperty("axisLabel");
    expect(drawn({ figures: "none" }).yAxis).toMatchObject({ show: false });
  });

  it("the lines: how thick they are, how much is filled and a point on each value", () => {
    const [line] = drawn({
      area: "filled",
      thickness: "thick",
      areaStrength: "strong",
      showPoints: true,
    }).series;
    expect(line).toMatchObject({ weight: "thick", areaStrength: "strong", everyPoint: true });
    const [plain] = drawn({ area: "filled" }).series;
    for (const key of ["weight", "areaStrength", "everyPoint"]) {
      expect(plain).not.toHaveProperty(key);
    }
  });

  it("what it is compared with: its color and its stroke", () => {
    const chosen = { comparedColor: "chart3", comparedStroke: "dashed" };
    const [, before] = drawn(chosen, compared, "before").series;
    expect(before).toMatchObject({ compared: true, palettePlace: 2, dashed: true });
    const [, untouched] = drawn({}, compared, "before").series;
    expect(untouched).not.toHaveProperty("palettePlace");
    expect(untouched).not.toHaveProperty("dashed");
  });

  it("a dashed line may take a color, and a gray one is always gray", () => {
    const html = (styles: string[]) =>
      render("en", { main: main(false), extra: {} }, { styles, colors: ["chart4", "chart5"] });
    expect(html(["target", "solid"])).toContain("border-chart-4");
    expect(html(["muted", "solid"])).not.toContain("chart-4");
    expect(render("en", { main: main(false), extra: {} }, { styles: ["target"] })).toContain(
      "border-chart-guide",
    );
  });

  it("the card: without it a click still picks the category under the pointer", () => {
    expect(drawn({ showCard: false }).tooltip).toEqual({ trigger: "axis", showContent: false });
    expect(drawn({}).tooltip).toEqual({ trigger: "axis" });
  });

  it("the figure goes with everything it is compared with, and says each one (ADR 0424)", () => {
    const year: WidgetResult = {
      ...compared,
      slots: { axis: ["dia"], values: ["venta", "tickets"] },
      comparison: {
        ...compared.comparison,
        measures: ["venta", "tickets"],
        values: [
          ["8", 1],
          ["15", 1],
          ["9", 1],
        ],
        against: { kind: "previous_year" },
        periods: {
          current: { from: "2026-01-01", to: "2026-12-31" },
          comparison: { from: "2025-01-01", to: "2025-12-31" },
        },
      },
    } as unknown as WidgetResult;
    const given = { headline: "total", names: ["Sales", "Goal"], styles: ["solid", "target"] };
    const html = plain(render("en", { main: year, extra: {} }, given));
    // The figure is of its last day, and so is the other one: 15 is not what all of 2025 came to.
    expect(html).toContain("Sales, 2 mar 20 15 (2 mar 2025) +5 · +33,3");
    expect(html).toContain("4 Goal");
    // What each stroke is and the dates of the other period are already said there.
    expect(html).not.toContain("Compared");
    expect(html.match(/Goal/g)).toHaveLength(1);
  });

  it("a name that the title already says is not said twice", () => {
    const html = (title: string) =>
      plain(
        renderToStaticMarkup(
          <Headline
            title={title}
            summary={{
              name: "Sales",
              when: "2026",
              single: false,
              value: 30,
              text: String,
              base: null,
              amount: null,
              change: null,
              tone: "plain",
              partial: null,
            }}
            t={(_, values) => `${values?.name}, ${values?.when}`}
            shared={(key) => key}
          />,
        ),
      );
    expect(html("sales ")).toBe("2026 30");
    expect(html("How it goes")).toBe("Sales, 2026 30");
  });

  it("a change of a part of the rows says which two figures it comes out of", () => {
    const said = (partial: SaidSummary["partial"]) => ({ partial }) as SaidSummary;
    const t = (key: string, values: object) => `${key} ${Object.values(values).join(" ")}`;
    expect(partialText([said(null), null, undefined], t)).toBeNull();
    // The one of the goal too, if the one of the other period is whole.
    expect(partialText([said(null), said({ value: "20", base: "15" })], t)).toBe("partial 20 15");
  });

  it("the words: what it is compared with is called as it was written", () => {
    const html = plain(
      render("en", { main: compared, extra: {} }, { headline: "total", comparedName: "Plan" }),
    );
    expect(html).toContain("Plan");
    expect(html).not.toContain("previous");
  });

  it("the sample beside the figure is as its line: the same color and the same dashes", () => {
    const html = (more: object) =>
      render("en", { main: compared, extra: {} }, { headline: "total", ...more });
    expect(html({})).toContain("bg-chart-guide");
    expect(html({ comparedColor: "chart3" })).toContain("bg-chart-3");
    expect(html({ comparedColor: "chart3", comparedStroke: "dashed" })).toContain(
      "border-dashed border-chart-3",
    );
  });
});
describe("the figure of a rate by day, in its title (ADR 0426)", () => {
  const DAY = { name: "day", type: "date", role: "dimension" } as const;
  const rate = {
    name: "late",
    label: "Late",
    type: "decimal",
    role: "measure",
    format: "percent",
    decimals: 2,
    divided: true,
  } as const;
  const compared = (values: readonly unknown[]) => ({
    measures: ["late"],
    values: values.map((value) => [value]),
    against: { kind: "shift", shift: { amount: 52, unit: "week" } } as const,
    periods: {
      current: { from: "2026-12-29", to: "2026-12-31" },
      comparison: { from: "2025-12-30", to: "2026-01-01" },
      inProgress: false,
    },
  });
  const days: WidgetResult = {
    columns: [DAY, rate],
    rows: [
      ["2026-12-29", "0.15"],
      ["2026-12-30", "0.17"],
      ["2026-12-31", "0.1428"],
    ],
    slots: { axis: ["day"], values: ["late"] },
    restRow: null,
    rowsBeforeLimit: 3,
    truncated: false,
    comparison: compared(["0.16", "0.18", "0.0617"]),
  };
  /** Neither what its days add up to, nor their average, nor the last of them. */
  const whole: WidgetResult = {
    ...days,
    columns: [rate],
    rows: [["0.1599"]],
    slots: { values: ["late"] },
    rowsBeforeLimit: 1,
    comparison: compared(["0.1623"]),
  };
  const title = (wholes: Record<string, WidgetResult | null>, headline = "total") =>
    plain(render("en", { main: days, extra: {}, wholes }, { headline }));

  it("is that of all the days, against all of the other period", () => {
    const said = title({ whole });
    expect(said).toContain("15,99");
    expect(said).toContain("16,23");
    // The last day against a holiday: the rate did not go up eight points.
    expect(said).not.toMatch(/14,28|6,17|8,1/);
  });

  it("is not said if the source could not say it", () => {
    expect(title({ whole: null })).not.toMatch(/14,28|15,99|6,17/);
  });

  it("with «The last value», it goes against its own day and not against all of the period", () => {
    const said = title({ whole }, "last");
    expect(said).toContain("14,28");
    expect(said).toMatch(/6,17\D+1 ene 2026/);
    expect(said).not.toMatch(/30 dic 2025|2025/);
  });

  it("is asked for only while the title says it", () => {
    const needed = (options: object, values: readonly string[] = ["late"]) =>
      widget.versions[6]?.says?.({ options, slots: { axis: ["day"], values } });
    expect(needed({})).toEqual(["whole"]);
    expect(needed({ headline: "none" })).toEqual([]);
    expect(needed({ headline: "last" })).toEqual([]);
    // Several lines at once have no figure over them; one at a time, each has its own.
    expect(needed({}, ["late", "sold"])).toEqual([]);
    expect(needed({ measures: "single", headline: "none" }, ["late", "sold"])).toEqual(["whole"]);
    expect(needed({ styles: ["solid", "target"] }, ["late", "goal"])).toEqual(["whole"]);
  });
});
