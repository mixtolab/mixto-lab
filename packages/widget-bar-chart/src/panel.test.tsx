/**
 * Every control the panel offers does something, and none breaks the chart (ADR 0336). The chart is
 * drawn whole, in each of its forms and with several data, before and after changing each control.
 */
import { readFileSync } from "node:fs";
import { checkChartOption } from "@mixto/charts";
import { factoryTheme } from "@mixto/core";
import {
  conditionHolds,
  conditionsOf,
  seriesLists,
  type WidgetColumn,
  type WidgetResult,
  type WidgetViewProps,
} from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import BarChart from "./component";
import { widget } from "./index";

const ROOM: PlotRoom = {
  width: 900,
  inset: 20,
  names: [48, 64, 80, 96, 112, 128, 144],
  margins: { none: 0, tiny: 4, small: 8, medium: 16, large: 32, huge: 64 },
  widthOf: (text) => text.length * 7,
};

// There is no page to measure here: the room is given, and what is said on pointing at a column is
// written beside it.
vi.mock("@mixto/widgets-kit/plot-columns", async (original) => {
  const kit = await original<typeof import("@mixto/widgets-kit/plot-columns")>();
  return {
    ...kit,
    usePlotRoom: () => ROOM,
    PlotColumns: (props: ComponentProps<typeof kit.PlotColumns>) => (
      <>
        <kit.PlotColumns {...props} />
        {props.card && props.count > 0 ? <aside>{props.card(0)}</aside> : null}
      </>
    ),
  };
});
// What the chart is asked for, once the layer took it for good.
vi.mock("@mixto/widgets-kit/chart", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/chart")>()),
  WidgetChart: ({ option, low }: { option: unknown; low?: boolean }) => {
    checkChartOption(option as Parameters<typeof checkChartOption>[0]);
    return <pre>{JSON.stringify([option, low])}</pre>;
  },
}));

const texts = JSON.parse(
  readFileSync(new URL("../../../apps/web/messages/en.json", import.meta.url), "utf8"),
);
const measure = (name: string, agg = "sum"): WidgetColumn => ({
  name,
  type: "integer",
  role: "measure",
  agg: agg as "sum",
});
const result = (
  axis: WidgetColumn["type"],
  measures: readonly WidgetColumn[],
  rows: WidgetResult["rows"],
  more: Partial<WidgetResult> = {},
): WidgetResult => ({
  columns: [{ name: "axis", type: axis, role: "dimension" }, ...measures],
  rows,
  slots: { axis: ["axis"], values: measures.map(({ name }) => name) },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
  ...more,
});
const day = (at: number) => new Date(Date.UTC(2031, 0, 1 + at)).toISOString().slice(0, 10);
const month = (at: number) => `2031-${String(at + 1).padStart(2, "0")}-01`;
const list = <T,>(count: number, one: (at: number) => T) =>
  Array.from({ length: count }, (_, at) => one(at));
const lastYear = (values: readonly string[], inProgress = false): Partial<WidgetResult> => ({
  comparison: {
    measures: ["made"],
    values: values.map((value) => [value]),
    against: { kind: "previous_year" },
    periods: {
      current: { from: "2031-01-01", to: "2031-06-30" },
      comparison: { from: "2030-01-01", to: "2030-06-30" },
      inProgress,
    },
  },
});

const made = measure("made");
/** Data of every kind a bar takes: what a control does is seen in at least one. */
const DATA: Readonly<Record<string, WidgetResult>> = {
  months: result(
    "date",
    [made],
    list(6, (at) => [month(at), 1000 + at * 150]),
    lastYear(list(6, (at) => `${1200 + at * 90}`)),
  ),
  open: result(
    "date",
    [made],
    list(6, (at) => [month(at), 1000 + at * 150]),
    lastYear(
      list(6, (at) => `${1200 + at * 90}`),
      true,
    ),
  ),
  days: result(
    "date",
    [made],
    list(60, (at) => [day(at), 12000 + ((at * 37) % 50) * 100]),
  ),
  goal: result(
    "date",
    [made, measure("goal")],
    list(6, (at) => [month(at), 1000 + at * 150, 1300]),
  ),
  parts: result(
    "date",
    [made, measure("lost"), measure("kept")],
    list(6, (at) => [month(at), 1000 + at * 150, 400 + at, 700 - at]),
  ),
  signs: result(
    "text",
    [made],
    [
      ["north", 40],
      ["south", -25],
      ["east", 10],
    ],
  ),
  names: result(
    "text",
    [made, measure("goal")],
    [...list(14, (at) => [`place ${at}`, 1000 + ((at * 7) % 14) * 90, 1200]), [null, 5000, 4000]],
    { restRow: 14, rowsBeforeLimit: 40 },
  ),
  rest: result(
    "text",
    [made],
    [
      ["north", 900],
      ["south", 700],
      ["east", 300],
      [null, 2500],
    ],
    { restRow: 3, rowsBeforeLimit: 20 },
  ),
  averages: result(
    "date",
    [measure("made", "avg")],
    list(40, (at) => [day(at), 12000 + ((at * 37) % 50) * 100]),
  ),
  many: result(
    "text",
    [made],
    list(40, (at) => [`a place called ${at}`, 1000 + ((at * 7) % 40) * 90]),
  ),
  rates: result(
    "text",
    [measure("made", "avg"), measure("goal", "avg")],
    [
      ["north", 71, 80],
      ["south", 88, 80],
      ["east", 80, 80],
    ],
  ),
  none: result("date", [made], []),
};
/** What each series is, where one is not looked at on its own. */
const STYLES: Readonly<Record<string, readonly string[]>> = {
  goal: ["solid", "target"],
  names: ["solid", "target"],
  rates: ["solid", "target"],
};

/** The forms of the chart. A control is tried in each one where the panel offers it. */
const FORMS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  columns: {},
  axis: { figures: "axis" },
  both: { figures: "both" },
  sideways: { horizontal: true },
  "sideways on an axis": { horizontal: true, figures: "axis" },
  stacked: { stacked: true },
  "without differences": { differences: "none" },
  "sideways without differences": { horizontal: true, differences: "none" },
  "without a main figure": { headline: "none" },
};

const LEVEL = { label: "Most", kind: "value", value: 1100 };
/** Another value for each control, with what it needs to be offered or to be seen. */
const TRIED: Readonly<
  Record<string, { to: readonly unknown[]; with?: Readonly<Record<string, unknown>> }>
> = {
  names: { to: [["Written"]] },
  styles: {
    to: [
      ["solid", "muted"],
      ["solid", "solid"],
    ],
  },
  colors: { to: [["chart4", "chart5"]] },
  highlighted: { to: [[true]] },
  comparedColor: { to: ["chart5"] },
  currentName: { to: ["Written"] },
  comparedName: { to: ["Written"] },
  horizontal: { to: [true, false] },
  stacked: { to: [true, false] },
  columnsBy: { to: ["row", "week", "month"] },
  order: { to: ["highest", "lowest"] },
  rows: { to: [3] },
  rest: { to: ["none", "muted", "bar", "hidden"] },
  restName: { to: ["Written"] },
  figures: { to: ["columns", "axis", "both"] },
  showValueAxis: { to: [false] },
  axisMin: { to: [-90000] },
  axisMax: { to: [90000] },
  valueTitle: { to: ["Written"] },
  showCategories: { to: [false] },
  categoryTitle: { to: ["Written"] },
  gridLines: { to: [true, false] },
  marginTop: { to: ["huge"] },
  marginBottom: { to: ["huge"] },
  marginLeft: { to: ["huge"] },
  marginRight: { to: ["huge"] },
  fill: { to: ["full"] },
  lastInFull: { to: [false] },
  bySign: { to: [true] },
  shade: { to: ["saturday_sunday", "sunday"] },
  tablePlace: { to: ["top", "bottom"] },
  showValues: { to: [false] },
  showComparedValue: { to: [true] },
  showShare: { to: [false] },
  differences: { to: ["none", "amount", "percent"] },
  changeDecimals: { to: [2] },
  differenceName: { to: ["Written"] },
  goodWhen: { to: ["up", "down"] },
  judgeOpenPeriod: { to: [true], with: { goodWhen: "up" } },
  lastIsOpen: { to: [true] },
  headline: { to: ["none", "last", "met"] },
  measures: { to: ["single"] },
  showParts: { to: [false] },
  showLegend: { to: [false] },
  note: { to: ["Written"] },
  format: { to: ["percent"] },
  decimals: { to: [2] },
  abbreviate: { to: ["always"] },
  showCard: { to: [false] },
  showRank: { to: [false] },
  references: { to: [[LEVEL]] },
  limitMoves: { to: [true], with: { references: [LEVEL] } },
  valueBands: { to: [[{ label: "Band", from: 10, to: 900 }]] },
  periodBands: { to: [[{ label: "Band", from: "2031-02-01", to: "2031-04-01" }]] },
  annotations: { to: [[{ label: "Note", at: "2031-02-01", series: 0 }]] },
};

const version = widget.versions[3];
const panel = version?.panel;
if (!version || !panel) throw new Error("no panel");
const defaults = version.options.parse({}) as Record<string, unknown>;

/** Whether the panel shows a control with these options. What is of each series goes by the data. */
function offered(option: string, options: Readonly<Record<string, unknown>>): boolean {
  const all = { ...defaults, ...options };
  return conditionsOf(panel?.when?.[option]).every(
    (condition) =>
      Array.isArray(all[condition.option]) || conditionHolds(condition, (name) => all[name]),
  );
}

function draw(name: string, options: Readonly<Record<string, unknown>>): string {
  const main = DATA[name];
  if (!main) throw new Error(`no data called ${name}`);
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "bar-chart",
    options: version?.options.parse({ styles: STYLES[name] ?? [], ...options }),
    data: { main, extra: {} },
    locale: "en",
    format: {
      environment: { locale: "en", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
    interactions: undefined,
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={texts} timeZone="UTC">
      <ChartThemeProvider tokens={factoryTheme}>
        <BarChart {...props} />
      </ChartThemeProvider>
    </NextIntlClientProvider>,
  );
}

const controls = [
  ...seriesLists(panel).flatMap(({ options }) => options),
  ...(panel.compared ?? []),
  ...panel.sections.flatMap(({ options }) => options),
];

it("every control of the panel is tried here", () => {
  expect(Object.keys(TRIED).sort()).toEqual([...controls].sort());
});

/** Where a control has broken a chart that the others drew: these are always looked at. */
const ALWAYS = ["goal", "none"];
/**
 * What does not fit goes by itself to a table or to an axis, and the panel does not know it: it only
 * knows what was chosen. Their controls come on choosing that form.
 */
const CHOSEN_FIRST = ["rows", "showValueAxis", "valueTitle"];

describe.each(Object.entries(FORMS))("the panel of the bars, %s", (_, form) => {
  it("offers what does something, all of it, and nothing that breaks the chart", () => {
    const known = new Map<string, string>();
    /** The chart before the change, drawn once. */
    const asItWas = (name: string, options: Readonly<Record<string, unknown>>) => {
      const key = JSON.stringify([name, options]);
      const drawn = known.get(key) ?? draw(name, options);
      known.set(key, drawn);
      return drawn;
    };
    const idle: string[] = [];
    const hidden: string[] = [];
    const broken: string[] = [];
    for (const [option, { to, with: needed }] of Object.entries(TRIED)) {
      const base = { ...form, ...needed };
      const shown = offered(option, base);
      let changes = false;
      for (const name of Object.keys(DATA)) {
        if (shown && changes && !ALWAYS.includes(name)) continue;
        for (const value of to) {
          try {
            const drawn = draw(name, { ...base, [option]: value });
            // Without a single row nobody chooses how a chart looks: it only has not to break.
            if (name !== "none" && drawn !== asItWas(name, base)) changes = true;
          } catch (error) {
            const said = (error as Error).message.slice(0, 200);
            broken.push(`${option} = ${JSON.stringify(value)}, ${name}: ${said}`);
          }
        }
      }
      if (shown && !changes) idle.push(option);
      if (!shown && changes && !CHOSEN_FIRST.includes(option)) hidden.push(option);
    }
    expect({ idle, hidden, broken }).toEqual({ idle: [], hidden: [], broken: [] });
  }, 60_000);
});
