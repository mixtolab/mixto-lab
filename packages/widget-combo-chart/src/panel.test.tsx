/**
 * Every control the panel offers does something, and none breaks the chart (ADR 0361). The chart is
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
import ComboChart from "./component";
import { widget } from "./index";

const ROOM: PlotRoom = {
  width: 900,
  inset: 20,
  names: [48, 64, 80, 96, 112, 128, 144, 160, 176, 192, 208],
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
        {props.card && props.count > 1 ? <aside>{props.card(1)}</aside> : null}
      </>
    ),
  };
});
// What the chart is asked for, once the layer took it for good.
vi.mock("@mixto/widgets-kit/chart", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/chart")>()),
  WidgetChart: ({ option, label }: { option: unknown; label: string }) => {
    checkChartOption(option as Parameters<typeof checkChartOption>[0]);
    return <pre>{JSON.stringify([option, label])}</pre>;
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
type Slots = Readonly<{ bars: readonly string[]; lines: readonly string[]; projection?: string[] }>;
const ONE: Slots = { bars: ["made"], lines: ["rate"] };
const result = (
  axis: WidgetColumn["type"],
  slots: Slots,
  rows: WidgetResult["rows"],
  more: Partial<WidgetResult> = {},
): WidgetResult => ({
  columns: [
    { name: "axis", type: axis, role: "dimension" },
    ...slots.bars.map((name) => measure(name)),
    ...[...slots.lines, ...(slots.projection ?? [])].map((name) => measure(name, "avg")),
  ],
  rows,
  slots: { axis: ["axis"], ...slots },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
  ...more,
});
const day = (at: number) => new Date(Date.UTC(2031, 0, 1 + at)).toISOString().slice(0, 10);
const month = (at: number) => `2031-${String(at + 1).padStart(2, "0")}-01`;
const list = <T,>(count: number, one: (at: number) => T) =>
  Array.from({ length: count }, (_, at) => one(at));
const lastYear = (count: number, inProgress = false): Partial<WidgetResult> => ({
  comparison: {
    measures: ["made", "rate"],
    values: list(count, (at) => [1200 + at * 90, 40 + ((at * 5) % 7)]),
    against: { kind: "previous_year" },
    periods: {
      current: { from: "2031-01-01", to: "2031-06-30" },
      comparison: { from: "2030-01-01", to: "2030-06-30" },
      inProgress,
    },
  },
});
const monthly = list(6, (at) => [month(at), 1000 + at * 150, 50 + ((at * 7) % 11)]);

/** Data of every kind a combo takes: what a control does is seen in at least one. */
const DATA: Readonly<Record<string, WidgetResult>> = {
  months: result("date", ONE, monthly, lastYear(6)),
  open: result("date", ONE, monthly, lastYear(6, true)),
  days: result(
    "date",
    ONE,
    list(14, (at) => [day(at), 12000 + ((at * 37) % 50) * 100, 30 + ((at * 11) % 17)]),
  ),
  "many days": result(
    "date",
    ONE,
    list(90, (at) => [day(at), 12000 + ((at * 37) % 50) * 100, 30 + ((at * 11) % 17)]),
  ),
  ahead: result("date", { ...ONE, projection: ["next"] }, [
    ...list(4, (at) => [month(at), 1000 + at * 150, 50 - at, null]),
    [month(4), 1700, null, 44],
    [month(5), 1800, null, 41],
  ]),
  names: result(
    "text",
    ONE,
    list(6, (at) => [`place ${at}`, 1800 - at * 250, 10 + ((at * 7) % 9)]),
    lastYear(6),
  ),
  rest: result(
    "text",
    ONE,
    [
      ["north", 900, 12],
      ["south", 700, 31],
      ["east", 300, 44],
      [null, 2500, 90],
    ],
    { restRow: 3, rowsBeforeLimit: 20 },
  ),
  several: result(
    "date",
    { bars: ["made", "lost"], lines: ["rate", "goal"] },
    list(6, (at) => [month(at), 1000 + at * 150, 400 + at, 50 + ((at * 7) % 11), 55]),
  ),
  signs: result("text", ONE, [
    ["north", 40, -3],
    ["south", -25, 8],
    ["east", 10, 2],
  ]),
  hours: result(
    "datetime",
    ONE,
    list(20, (at) => [
      new Date(Date.UTC(2031, 0, 1, at)).toISOString(),
      30 + ((at * 7) % 40),
      120 + ((at * 13) % 90),
    ]),
  ),
  none: result("date", ONE, []),
};

/** The forms of the chart. A control is tried in each one where the panel offers it. */
const FORMS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  "one above the other": {},
  "one above the other, on axes": { figures: "axis" },
  "one above the other, both ways": { figures: "both" },
  "one over the other": { layout: "over" },
  "one over the other, on its axes": { layout: "over", figures: "axis" },
  "one over the other, both ways": { layout: "over", figures: "both" },
  "with points on stems": { join: "never" },
  "with points on stems, over the bars": { join: "never", layout: "over" },
  "with the bars on top and stacked": { first: "bars", stacked: true },
  "without anything over it": { headline: "none", sayTogether: false },
  "in full color": { fill: "full" },
};

const LEVEL = { label: "Most", kind: "value", value: 1100 };
const LATE = { label: "Limit", kind: "value", value: 52, axis: "right" };
/** Another value for each control, with what it needs to be offered or to be seen. */
const TRIED: Readonly<
  Record<string, { to: readonly unknown[]; with?: Readonly<Record<string, unknown>> }>
> = {
  barNames: { to: [["Written"]] },
  lineNames: { to: [["Written"]] },
  barColors: { to: [["chart4"]] },
  lineColors: { to: [["chart5"]] },
  comparedColor: { to: ["chart5"] },
  comparedStroke: { to: ["dashed"] },
  comparedName: { to: ["Written"] },
  layout: { to: ["apart", "over"] },
  first: { to: ["bars", "lines"] },
  lineHeight: { to: ["small", "large"] },
  stacked: { to: [true, false] },
  figures: { to: ["columns", "axis", "both"] },
  join: { to: ["dates", "always", "never"] },
  smooth: { to: [false] },
  thickness: { to: ["thick"] },
  showPoints: { to: [true] },
  lineHalo: { to: [false] },
  fill: { to: ["soft", "full"] },
  shade: { to: ["saturday_sunday", "sunday"] },
  headline: { to: ["both", "bars", "lines", "none"] },
  sayTogether: { to: [true, false] },
  showLegend: { to: [false] },
  leftMin: { to: [-90000] },
  leftMax: { to: [90000] },
  leftTitle: { to: ["Written"], with: { stacked: true } },
  leftFormat: { to: ["percent"] },
  leftDecimals: { to: [2] },
  leftAbbreviate: { to: ["always"] },
  lineStart: { to: ["zero"] },
  rightMin: { to: [-900] },
  rightMax: { to: [900] },
  rightTitle: { to: ["Written"] },
  rightFormat: { to: ["percent"] },
  rightDecimals: { to: [2] },
  rightAbbreviate: { to: ["always"] },
  showCategories: { to: [false] },
  categoryTitle: { to: ["Written"] },
  gridLines: { to: [false] },
  marginTop: { to: ["huge"] },
  marginBottom: { to: ["huge"] },
  marginLeft: { to: ["huge"] },
  marginRight: { to: ["huge"] },
  differences: { to: ["none", "amount", "both"] },
  changeDecimals: { to: [2] },
  differenceName: { to: ["Written"], with: { differences: "both" } },
  barsGoodWhen: { to: ["up", "down"] },
  linesGoodWhen: { to: ["up", "down"] },
  judgeOpenPeriod: { to: [true], with: { linesGoodWhen: "up" } },
  showCard: { to: [false] },
  references: { to: [[LEVEL], [LATE]] },
  valueBands: { to: [[{ label: "Band", from: 10, to: 900 }]] },
  periodBands: { to: [[{ label: "Band", from: "2031-02-01", to: "2031-04-01" }]] },
  annotations: {
    to: [
      [{ label: "Note", at: "2031-02-01", series: 0 }],
      [{ label: "Note", at: "2031-02-01", series: 1 }],
    ],
  },
};

const version = widget.versions[4];
const panel = version?.panel;
if (!version || !panel) throw new Error("no panel");
const defaults = version.options.parse({}) as Record<string, unknown>;

const offered = (option: string, options: Readonly<Record<string, unknown>>): boolean =>
  conditionsOf(panel.when?.[option]).every((condition) =>
    conditionHolds(condition, (name) => ({ ...defaults, ...options })[name]),
  );

function draw(name: string, options: Readonly<Record<string, unknown>>): string {
  const main = DATA[name];
  if (!main) throw new Error(`no data called ${name}`);
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "combo-chart",
    options: version?.options.parse(options),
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
        <ComboChart {...props} />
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
const ALWAYS = ["several", "hours", "none"];
/**
 * What does not fit goes by itself to an axis, and the panel does not know it: it only knows what
 * was chosen. Their controls come on choosing that form.
 */
const CHOSEN_FIRST = ["rightTitle", "showLegend"];

describe.each(Object.entries(FORMS))("the panel of the combo, %s", (_, form) => {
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
