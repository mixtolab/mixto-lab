/**
 * Every control the panel offers does something, and none breaks the list (ADR 0366). The list is
 * drawn whole, in each of its forms and with several data, before and after changing each control.
 */
import { readFileSync } from "node:fs";
import {
  conditionHolds,
  conditionsOf,
  type WidgetColumn,
  type WidgetResult,
  type WidgetViewProps,
} from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import RankingList from "./component";
import { widget } from "./index";

// Nobody points at a line here: what is said of the second one is always open.
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (first: unknown) => react.useState(first === null ? pointed() : first),
  };
});
/** The first thing without a value the list keeps is what is told apart; the second, the line. */
let asked = 0;
const pointed = () => (asked++ % 2 === 0 ? null : 1);

const texts = JSON.parse(
  readFileSync(new URL("../../../apps/web/messages/en.json", import.meta.url), "utf8"),
);
const measure = (name: string, more: Partial<WidgetColumn> = {}): WidgetColumn => ({
  name,
  type: "integer",
  role: "measure",
  agg: "sum",
  ...more,
});
const text = (name: string): WidgetColumn => ({ name, type: "text", role: "dimension" });
const result = (
  columns: readonly WidgetColumn[],
  rows: WidgetResult["rows"],
  slots: WidgetResult["slots"],
  more: Partial<WidgetResult> = {},
): WidgetResult => ({
  columns,
  rows,
  slots: { label: ["place"], value: ["made"], ...slots },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
  ...more,
});
const PLACES = ["north", "south", "east", "west", "centre", "coast"];
const MADE = [310, 940, 120, 1310, 450, 80];
const before = (values: readonly number[], inProgress = false): Partial<WidgetResult> => ({
  comparison: {
    measures: ["made"],
    values: values.map((value, at) => [Math.round(value * (0.7 + ((at * 5) % 7) / 10))]),
    against: { kind: "previous_period" },
    periods: {
      current: { from: "2031-02-01", to: "2031-02-28" },
      comparison: { from: "2031-01-01", to: "2031-01-31" },
      inProgress,
    },
  },
});
const plain = PLACES.map((place, at) => [place, MADE[at]]);

/** Data of every kind a list takes: what a control does is seen in at least one. */
const DATA: Readonly<Record<string, WidgetResult>> = {
  compared: result([text("place"), measure("made")], plain, {}, before(MADE)),
  "in order": result(
    [text("place"), measure("made")],
    [...plain].sort((a, b) => Number(b[1]) - Number(a[1])),
    {},
    before([...MADE].sort((a, b) => b - a)),
  ),
  open: result([text("place"), measure("made")], plain, {}, before(MADE, true)),
  "against another measure": result(
    [text("place"), measure("made"), measure("promised")],
    PLACES.map((place, at) => [place, MADE[at], at === 2 ? null : (MADE[at] ?? 0) + 40 - at * 30]),
    { against: ["promised"] },
  ),
  "with a second figure": result(
    [text("place"), text("area"), measure("made"), measure("rate", { agg: "avg" })],
    PLACES.map((place, at) => [place, at % 2 ? "sea" : "land", MADE[at], 0.4 + at / 10]),
    { group: ["area"], detail: ["rate"] },
  ),
  "under zero": result(
    [text("place"), measure("made")],
    [
      ["north", 40],
      ["south", -25],
      ["east", 10],
      ["west", -70],
    ],
    {},
    before([40, 25, 10, 70]),
  ),
  averages: result([text("place"), measure("made", { agg: "avg" })], plain, {}, before(MADE)),
  rest: result(
    [text("place"), measure("made")],
    [
      ["north", 900],
      ["south", 700],
      ["east", 300],
      [null, 2500],
    ],
    {},
    { restRow: 3, rowsBeforeLimit: 20 },
  ),
  one: result([text("place"), measure("made")], [["north", 900]], {}),
  none: result([text("place"), measure("made")], [], {}),
};

/** The forms of the list. A control is tried in each one where the panel offers it. */
const FORMS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  "in one line": {},
  "in one line, the lowest first": { order: "lowest" },
  "in one line, as they come": { order: "given" },
  "in one line, with the bar beside": { barPlace: "beside" },
  "in one line, with the bar behind": { barPlace: "behind" },
  "in one line, without a bar": { barPlace: "none" },
  "in one line, without its place": { showPosition: false },
  "in one line, without its change": { differences: "none" },
  "in one line, without anything over it": { showSummary: false },
  "with its bar below": { look: "bars" },
  "with its bar below, without its change": { look: "bars", showChange: false },
  "with its bar below, without a bar": { look: "bars", showBar: false },
  compact: { look: "compact" },
};

const NORTH = { value: "north", icon: "building", accent: "chart4" };
/** Another value for each control, with what it needs to be offered or to be seen. */
const TRIED: Readonly<
  Record<string, { to: readonly unknown[]; with?: Readonly<Record<string, unknown>> }>
> = {
  look: { to: ["lines", "bars", "compact"] },
  order: { to: ["highest", "lowest", "given"] },
  limit: { to: [3] },
  barPlace: { to: ["beside", "behind", "none", "auto"] },
  showBar: { to: [true, false] },
  rowHeight: { to: ["tight"] },
  accent: { to: ["chart5"] },
  strongBars: { to: ["all", "none"] },
  names: { to: [[NORTH]] },
  showSummary: { to: [true, false] },
  showPosition: { to: [true, false] },
  showMoved: { to: [false] },
  showShare: { to: [false] },
  showHalf: { to: [false] },
  showTotal: { to: [false] },
  format: { to: ["percent"] },
  decimals: { to: [2] },
  abbreviate: { to: ["always"] },
  signed: { to: [true] },
  detailFormat: { to: ["percent"] },
  detailDecimals: { to: [3] },
  differences: { to: ["none", "amount", "percent", "both"] },
  showChange: { to: [true, false] },
  changeDecimals: { to: [3] },
  showBase: { to: [false] },
  comparedName: { to: ["Written"] },
  showPeriods: { to: [false] },
  goodWhen: { to: ["up", "down"] },
  judgeOpenPeriod: { to: [true], with: { goodWhen: "up" } },
  showCard: { to: [false] },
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
  asked = 0;
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "ranking-list",
    options: version?.options.parse(options),
    data: { main, extra: {} },
    locale: "en",
    format: {
      environment: { locale: "en", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      messages={texts}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <RankingList {...props} />
    </NextIntlClientProvider>,
  );
}

const controls = [
  ...(version.askOnAdd?.compare ?? []),
  ...panel.sections.flatMap(({ options }) => options),
];

it("every control of the panel is tried here", () => {
  expect(Object.keys(TRIED).sort()).toEqual([...controls].sort());
});

it("every option of the list has its control", () => {
  expect([...controls].sort()).toEqual(Object.keys(defaults).sort());
});

describe.each(Object.entries(FORMS))("the panel of the ranking, %s", (_, form) => {
  it("offers what does something, all of it, and nothing that breaks the list", () => {
    const known = new Map<string, string>();
    /** The list before the change, drawn once. */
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
      let changes = false;
      for (const name of Object.keys(DATA)) {
        for (const value of to) {
          try {
            const drawn = draw(name, { ...base, [option]: value });
            // Without a single row nobody chooses how a list looks: it only has not to break.
            if (name !== "none" && drawn !== asItWas(name, base)) changes = true;
          } catch (error) {
            const said = (error as Error).message.slice(0, 200);
            broken.push(`${option} = ${JSON.stringify(value)}, ${name}: ${said}`);
          }
        }
      }
      if (offered(option, base) && !changes) idle.push(option);
      if (!offered(option, base) && changes) hidden.push(option);
    }
    expect({ idle, hidden, broken }).toEqual({ idle: [], hidden: [], broken: [] });
  });
});
