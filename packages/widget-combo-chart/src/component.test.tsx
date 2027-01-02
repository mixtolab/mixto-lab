import { readFileSync } from "node:fs";
import { type ChartOption, checkChartOption } from "@mixto/charts";
import { factoryTheme } from "@mixto/core";
import type { WidgetInteractions, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { canTotal } from "@mixto/widgets-kit/columns";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { type SeriesPart, type SeriesPlan, seriesOption } from "@mixto/widgets-kit/series";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ComboChart from "./component";
import { widget } from "./index";
import { readOptions } from "./options";
import { mainBars, partsFor, stripPlan } from "./plan";

type Dict = Record<string, unknown>;
type Language = "es" | "en";

const seen = vi.hoisted(() => ({
  drawn: [] as { option: unknown; label: string }[],
  room: null as unknown,
}));
vi.mock("@mixto/widgets-kit/chart", async (original) => {
  const kit = await original<typeof import("@mixto/widgets-kit/chart")>();
  return {
    ...kit,
    WidgetChart: (props: Parameters<typeof kit.WidgetChart>[0]) => {
      seen.drawn.push({ option: props.option, label: props.label });
      return <kit.WidgetChart {...props} />;
    },
  };
});
vi.mock("@mixto/widgets-kit/plot-columns", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/plot-columns")>()),
  usePlotRoom: () => seen.room,
}));

const ROOM: PlotRoom = {
  width: 900,
  inset: 20,
  names: [48, 64, 80, 96, 112, 128, 144, 160, 176, 192, 208],
  margins: { none: 0, tiny: 4, small: 8, medium: 16, large: 32, huge: 64 },
  widthOf: (text) => text.length * 7,
};
beforeEach(() => {
  seen.drawn = [];
  seen.room = ROOM;
});

/** The app texts, the same a person sees: none is copied here. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const main: WidgetResult = {
  columns: [
    { name: "branch", label: "Branch", type: "text", role: "dimension" },
    { name: "loans", label: "Loans", type: "integer", role: "measure", agg: "sum" },
    {
      name: "late",
      label: "Late",
      type: "decimal",
      role: "measure",
      agg: "avg",
      format: "percent",
    },
    { name: "plan", type: "decimal", role: "measure", agg: "avg", format: "percent" },
  ],
  rows: [
    ["Centre", 120, "0.4", null],
    ["North", 80, "0.5", "0.6"],
  ],
  slots: { axis: ["branch"], bars: ["loans"], lines: ["late"], projection: ["plan"] },
  restRow: null,
  rowsBeforeLimit: 2,
  truncated: false,
};
const dated: WidgetResult = {
  ...main,
  columns: [{ name: "day", type: "date", role: "dimension" }, ...main.columns.slice(1)],
  slots: { ...main.slots, axis: ["day"] },
  rows: [
    ["2031-01-06", 120, "0.4", null],
    ["2031-01-07", 80, "0.5", null],
    ["2031-01-08", 130, "0.3", null],
    ["2031-01-09", 140, null, "0.6"],
  ],
};

function render(
  language: Language,
  data: WidgetResult | null,
  options: unknown = {},
  problems: string[] = [],
  interactions?: WidgetInteractions,
  wholes?: Record<string, WidgetResult | null>,
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "combo-chart",
    options,
    data: data && { main: data, extra: {}, ...(wholes ? { wholes } : {}) },
    locale: language,
    format: {
      environment: { locale: language, timeZone: "UTC", currency: "EUR", weekStart: 1 },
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
    .replace(/&nbsp;|\u00a0|\u202f/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const drawnOptions = () => seen.drawn.map(({ option }) => option as ChartOption);

describe("the combo", () => {
  it("draws each measure on its own, with its name, and none with the scale of the other", () => {
    for (const [language, labels] of [
      ["es", ["Líneas de Late", "Barras de Loans"]],
      ["en", ["Lines of Late", "Bars of Loans"]],
    ] as const) {
      seen.drawn = [];
      const problems: string[] = [];
      const html = render(language, main, {}, problems);
      expect(problems).toEqual([]);
      expect(seen.drawn.map(({ label }) => label)).toEqual(labels);
      expect(drawnOptions().map(({ series }) => series.map(({ type }) => type))).toEqual([
        ["line", "line"],
        ["bar"],
      ]);
      for (const option of drawnOptions()) {
        expect(() => checkChartOption(option)).not.toThrow();
        expect([option.yAxis].flat()).toHaveLength(1);
      }
      expect(plain(html)).toContain("Late");
    }
    // The other way round, if it was chosen.
    seen.drawn = [];
    render("en", main, { first: "bars" });
    expect(seen.drawn.map(({ label }) => label)).toEqual(["Bars of Loans", "Lines of Late"]);
  });

  it("over names it does not join the points and says which is the highest", () => {
    const html = plain(render("en", main));
    expect(drawnOptions()[0]?.series[0]).toMatchObject({ stems: true });
    expect(html).toContain("The highest in Late, the lowest in Loans North");
    expect(html).toContain("Late, the highest, in North");
  });

  it("over dates it joins them and says how many times they moved the same way", () => {
    const html = plain(render("en", dated));
    expect(drawnOptions()[0]?.series[0]).not.toHaveProperty("stems");
    // The last date is only foreseen: it is not a step.
    expect(html).toContain("They move in opposite ways 2 of 2 days");
    expect(html).toMatch(/Dashed: estimated from Jan 9[^.]* on\./);
    expect(plain(render("es", dated))).toContain("Se mueven al revés 2 de 2 días");
    expect(plain(render("en", dated, { sayTogether: false }))).not.toContain("opposite");
  });

  it("with interactions in `select`, its name says that it is chosen with a click or a tap", () => {
    const interactions: WidgetInteractions = {
      events: { select: { writes: ["metric"], selects: [], clears: [], opens: false } },
      variables: {},
      emit: () => {},
    };
    const problems: string[] = [];
    render("es", main, {}, problems, interactions);
    render("en", main, {}, problems, interactions);
    expect(problems).toEqual([]);
    expect(seen.drawn[0]?.label).toMatch(
      /\. Se elige un punto o una categoría con un clic o un toque; con el teclado, todavía no\.$/,
    );
    expect(seen.drawn[2]?.label).toMatch(/not with the keyboard yet\.$/);
    // Without interactions it says nothing about choosing.
    expect(render("es", main)).not.toContain("Se elige");
  });

  it("without data it draws nothing: the state is of the viewer", () => {
    expect(render("es", null)).toBe("");
  });

  it("a mark goes to the drawing of its axis, and a note to that of what it names", () => {
    const chosen = readOptions({
      references: [
        { label: "Goal", kind: "value", value: 90 },
        { label: "Limit", kind: "value", value: 0.45, axis: "right" },
      ],
      annotations: [
        { label: "Peak", at: "Centre", series: 0 },
        { label: "Worst", at: "North", series: 1 },
      ],
    });
    const parts = partsFor(main, chosen);
    const asked = { main, parts, chosen, full: [], restName: "Others", compared: null };
    const said = (which: "bars" | "lines") =>
      JSON.stringify(seriesOption(main, stripPlan(asked, which)));
    expect(said("bars")).toContain("Goal");
    expect(said("bars")).toContain("Peak");
    expect(said("bars")).not.toMatch(/Limit|Worst/);
    expect(said("lines")).toContain("Limit");
    expect(said("lines")).toContain("Worst");
    expect(said("lines")).not.toMatch(/Goal|Peak/);
  });
});

describe("one made with version 3", () => {
  const upgraded = (options: Dict) => {
    const next = widget.upgrades?.[3]?.({ options } as never) as { options: Dict };
    return widget.versions[4]?.options.parse(next.options) as Dict;
  };
  /** What version 3 drew, as it was written then. */
  const before = (options: Dict): SeriesPlan => {
    const { stacked, smooth, marks, leftForm, rightForm } = readOptions(options);
    const part = (slot: string, own: Partial<SeriesPart>, name: string) =>
      ({
        slot,
        position: 0,
        area: false,
        stack: null,
        projection: null,
        name,
        ...own,
      }) as SeriesPart;
    return {
      axis: "axis",
      series: [
        part("bars", { type: "bar", valueAxis: 0, stack: stacked ? "bars" : null }, "Loans"),
        part("lines", { type: "line", valueAxis: 1, projection: "projection" }, "Late"),
      ],
      valueAxes: [
        { slot: "bars", form: leftForm },
        { slot: "lines", form: rightForm },
      ],
      horizontal: false,
      marks,
      smooth,
    };
  };
  /** A color written is the one its place already had. */
  const byPlace = (option: ChartOption) => {
    let place = -1;
    return {
      ...option,
      series: option.series.map(({ palettePlace, ...one }) => {
        if (one.projected !== true) place += 1;
        expect([undefined, place]).toContain(palettePlace);
        return one;
      }),
    };
  };

  it("keeps its only drawing, with its two axes, whatever it had chosen", () => {
    // It takes its room from its box: it does not wait for it to be measured.
    seen.room = null;
    for (const data of [main, dated]) {
      for (const options of [
        {},
        { smooth: false, stacked: true },
        { rightFormat: "number", leftDecimals: 2, leftAbbreviate: "always" },
        {
          references: [
            { label: "Goal", kind: "value", value: 1.234567 },
            { label: "Mean", kind: "average", axis: "right" },
          ],
          valueBands: [{ label: "Fine", from: 10, to: 20 }],
          annotations: [{ label: "Peak", at: String(data.rows[1]?.[0]), series: 0 }],
        },
      ]) {
        seen.drawn = [];
        const html = render("en", data, upgraded(options));
        expect(seen.drawn.map(({ label }) => label)).toEqual(["Combined chart of Loans, Late"]);
        const [option] = drawnOptions();
        expect(option && byPlace(option)).toEqual(
          byPlace(seriesOption(data, before(options), "EUR")),
        );
        // Its names, and nothing new over them.
        expect(plain(html)).toMatch(/^Loans Late Dashed: [^.]*\.$/);
      }
    }
  });
});

describe("several bars looked at as one total (ADR 0403)", () => {
  const bars = (aggs: readonly ("sum" | "avg")[]): WidgetResult => ({
    ...main,
    columns: [
      { name: "branch", type: "text", role: "dimension" },
      ...aggs.map((agg, at) => ({
        name: `bar${at}`,
        type: "integer" as const,
        role: "measure" as const,
        agg,
      })),
    ],
    rows: [
      ["Centre", 120, 7],
      ["North", 80, 5],
    ],
    slots: { axis: ["branch"], bars: ["bar0", "bar1"], lines: [] },
  });
  const column = (aggs: readonly ("sum" | "avg")[]) => {
    const given = bars(aggs);
    const chosen = readOptions({ stacked: true });
    const parts = partsFor(given, chosen, (name) => name).bars;
    return mainBars(given, parts, chosen, null, () => true)?.own;
  };

  it("are added up over the rows only if each of them is", () => {
    expect(column(["sum", "sum"])).toMatchObject({ column: { agg: "sum" }, values: [127, 85] });
    for (const aggs of [
      ["sum", "avg"],
      ["avg", "sum"],
    ] as const) {
      expect(canTotal(column(aggs)?.column)).toBe(false);
    }
  });
});

describe("what each measure is over all the dates (ADR 0426)", () => {
  const whole: WidgetResult = {
    ...dated,
    columns: dated.columns.slice(1),
    rows: [[470, "0.416", null]],
    slots: { bars: ["loans"], lines: ["late"], projection: ["plan"] },
    rowsBeforeLimit: 1,
  };
  const said = (wholes?: Record<string, WidgetResult | null>) =>
    plain(render("en", dated, { figures: "axis" }, [], undefined, wholes));

  it("is the sum of the bars, and of the line what its source says: not its last day", () => {
    expect(said({ whole })).toContain("Late, Jan 6 – 9 41.6%");
    expect(said({ whole })).toContain("Loans, Jan 6 – 9 470");
    expect(said({ whole: null })).not.toMatch(/Late, /);
    // Nobody could ask it: the last one, with its date.
    expect(said()).toMatch(/Late, Jan 8 30%/);
  });

  it("is asked for only while something is said large", () => {
    const needed = (options: object) => widget.versions[4]?.says?.({ options, slots: dated.slots });
    expect(needed({})).toEqual(["whole"]);
    expect(needed({ headline: "lines" })).toEqual(["whole"]);
    expect(needed({ headline: "none" })).toEqual([]);
  });
});
