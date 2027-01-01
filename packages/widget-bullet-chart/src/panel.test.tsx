/**
 * Every control the panel offers does something, and none breaks the drawing (ADR 0376). The figure
 * is drawn in its range, in each of its forms and with several data, before and after changing each
 * control.
 */
import { readFileSync } from "node:fs";
import {
  conditionHolds,
  conditionsOf,
  type WidgetColumn,
  type WidgetResult,
  type WidgetViewProps,
} from "@mixto/widgets";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import BulletChart from "./component";
import { widget } from "./index";
import type { ZoneAsked } from "./zones";

let across = 900;
const roomOf = (width: number): PlotRoom => ({
  width,
  inset: 20,
  names: [64, 80, 96, 112, 128, 144, 160, 176, 192, 208, 224],
  margins: { none: 0, tiny: 8, small: 16, medium: 32, large: 64, huge: 144 },
  widthOf: (text) => text.length * 7,
});

// There is no page to measure here: the room is given, and what is said on pointing at a date is
// written beside it.
vi.mock("@mixto/widgets-kit/plot-columns", async (original) => {
  const kit = await original<typeof import("@mixto/widgets-kit/plot-columns")>();
  return {
    ...kit,
    usePlotRoom: () => roomOf(across),
    PlotColumns: (props: ComponentProps<typeof kit.PlotColumns>) => (
      <>
        <kit.PlotColumns {...props} />
        {props.card ? <aside>{props.card(1)}</aside> : null}
      </>
    ),
  };
});
vi.mock("./level", async (original) => {
  const own = await original<typeof import("./level")>();
  return {
    ...own,
    StatesStrip: (props: ComponentProps<typeof own.StatesStrip>) => (
      <>
        <own.StatesStrip {...props} />
        {props.card ? <aside>{props.card(1)}</aside> : null}
      </>
    ),
  };
});
vi.mock("@mixto/widgets-kit/measured", () => ({ useHeight: () => 212, useWidth: () => 320 }));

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
const WHEN: WidgetColumn = { name: "when", type: "date", role: "dimension" };
const result = (
  columns: readonly WidgetColumn[],
  rows: WidgetResult["rows"],
  slots: WidgetResult["slots"],
  more: Partial<WidgetResult> = {},
): WidgetResult => ({
  columns,
  rows,
  slots,
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
  ...more,
});
const month = (at: number) => `2031-${String(at + 1).padStart(2, "0")}-01`;
const day = (at: number) => new Date(Date.UTC(2031, 9, 1 + at)).toISOString().slice(0, 10);
const READ = [24, 22, 27, 29, 33, 38, 41, 28, 25, null, 23, 31, 36, 52, 38];
const dated = { axis: ["when"], value: ["read"] };
const NAME: WidgetColumn = { name: "thing", type: "text", role: "dimension" };
const LIMITS = ["low", "high"];
const listed = { label: ["thing"], value: ["read"] };
const wide = (at: number, of: readonly number[]) => [`Thing ${at + 1}`, ...of];

/** Data of every kind a figure in its range takes: what a control does is seen in at least one. */
const DATA: Readonly<Record<string, WidgetResult>> = {
  "days with zones by hand": result(
    [WHEN, measure("read", { agg: "avg", unit: "min" })],
    READ.map((read, at) => [day(at), read]),
    dated,
  ),
  "months of a share": result(
    [WHEN, measure("read", { agg: "avg", type: "decimal", format: "percent" })],
    [0.84, 0.91, 0.78, 0.88, 0.95].map((read, at) => [month(at), read]),
    dated,
  ),
  "a goal per date": result(
    [WHEN, measure("read"), measure("due")],
    [70, 90, 85, 120, 118].map((read, at) => [month(at), read, 80 + at * 10]),
    { ...dated, goal: ["due"] },
  ),
  "limits of each date": result(
    [WHEN, measure("read"), measure("low"), measure("high"), measure("due")],
    [12, 19, 26, 31, 22].map((read, at) => [month(at), read, 15 + at, 24 + at, 20]),
    { ...dated, ranges: LIMITS, goal: ["due"] },
  ),
  "a single figure": result([measure("read", { type: "decimal" })], [[1310.25]], {
    value: ["read"],
  }),
  "a figure at its goal": result([measure("read"), measure("due")], [[132, 120]], {
    value: ["read"],
    goal: ["due"],
  }),
  "several, each one with its range": result(
    [NAME, measure("read"), measure("low"), measure("high")],
    [
      [138, 120, 160],
      [112, 70, 100],
      [18, 30, 100],
      [84, 60, 170],
    ].map((one, at) => wide(at, one)),
    { ...listed, ranges: LIMITS },
  ),
  "several with the same zones": result(
    [NAME, measure("read")],
    [48, 57, 62, 44, 71].map((read, at) => wide(at, [read])),
    listed,
  ),
  none: result([WHEN, measure("read")], [], dated),
};
/** The zones by hand of each one, when it brings none. */
const ZONES: Readonly<Record<string, readonly ZoneAsked[]>> = {
  "days with zones by hand": [
    { name: "Normal", from: null, is: "good" },
    { name: "Slow", from: 30, is: "watch" },
    { name: "Critical", from: 45, is: "bad" },
  ],
  "months of a share": [
    { name: "", from: null, is: "bad" },
    { name: "", from: 0.8, is: "watch" },
    { name: "", from: 0.9, is: "good" },
  ],
  "a single figure": [
    { name: "", from: null, is: "watch" },
    { name: "", from: 1500, is: "good" },
    { name: "", from: 2000, is: "watch" },
  ],
  "several with the same zones": [
    { name: "Quiet", from: null, is: "good" },
    { name: "Loud", from: 55, is: "watch" },
    { name: "Harmful", from: 65, is: "bad" },
  ],
};

/** The forms of a range. A control is tried in each one where the panel offers it. */
interface Form {
  readonly width?: number;
  readonly options: Readonly<Record<string, unknown>>;
  /** What is offered and is not seen at this width. */
  readonly unseen?: readonly string[];
}
const FORMS: Readonly<Record<string, Form>> = {
  "as it comes": { options: {} },
  // The panel does not know how wide the card is: there, its dates go in a strip without figures.
  "in a narrow card": { width: 320, options: {}, unseen: ["figures", "showFarthest"] },
  "along its dates": { options: { form: "path" } },
  "along its dates, on a phone": { width: 340, options: { form: "path" }, unseen: ["figures"] },
  "on a scale": { options: { form: "scale" } },
  "without a summary": { options: { showSummary: false } },
  "with every zone painted": { options: { tint: "all" } },
  "without a table": { options: { figures: "none" } },
  "only what is out": { options: { shown: "out" } },
  "as a bullet": { options: { form: "plain" } },
};

/** Another value for each control, with what it needs to be offered or to be seen. */
const TRIED: Readonly<Record<string, readonly unknown[]>> = {
  zones: [
    [
      { name: "Under", from: null, is: "bad" },
      { name: "Fine", from: 40, is: "good" },
    ],
  ],
  goodWhen: ["down", "neither"],
  goal: [35],
  showGoal: [false],
  form: ["auto", "path", "scale", "plain"],
  accent: ["chart5"],
  tint: ["good", "all", "none"],
  fillOut: [false],
  redOut: [false],
  showFarthest: [false],
  highlightReached: [false],
  order: ["name", "given"],
  shown: ["all", "out"],
  limit: [1],
  showSummary: [true, false],
  figures: ["table", "none"],
  showBack: [false],
  showScale: [false],
  scaleTo: [9000],
  format: ["percent"],
  decimals: [3],
  abbreviate: ["always"],
  showCard: [false],
};

const version = widget.versions[2];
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
    type: "bullet-chart",
    options: version?.options.parse({ zones: ZONES[name] ?? [], ...options }),
    data: { main, extra: {} },
    locale: "en",
    format: {
      environment: { locale: "en", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
  };
  const html = renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      messages={texts}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <BulletChart {...props} />
    </NextIntlClientProvider>,
  );
  if (/NaN|Infinity|undefined/.test(html)) {
    throw new Error(
      `${name}: a drawing without a figure: ${/.{60}(NaN|Infinity|undefined)/.exec(html)?.[0]}`,
    );
  }
  return html;
}

const controls = panel.sections.flatMap(({ options }) => options);

it("every control of the panel is tried here", () => {
  expect(Object.keys(TRIED).sort()).toEqual([...controls].sort());
});

it("every option has its control: none is left for the code", () => {
  expect(panel.code).toBeUndefined();
  expect([...controls].sort()).toEqual(Object.keys(defaults).sort());
});

describe.each(Object.entries(FORMS))(
  "the panel of a figure in its range, %s",
  (_, { width = 900, options, unseen = [] }) => {
    const known = new Map<string, string>();
    /** The figure before the change, drawn once. */
    const asItWas = (name: string) => {
      const drawn = known.get(name) ?? draw(name, options);
      known.set(name, drawn);
      return drawn;
    };

    it.each(Object.entries(TRIED))("%s is offered if it does something", (option, to) => {
      across = width;
      let changes = false;
      for (const name of Object.keys(DATA)) {
        for (const value of to) {
          if (draw(name, { ...options, [option]: value }) !== asItWas(name)) changes = true;
        }
      }
      expect(changes || unseen.includes(option)).toBe(offered(option, options));
    });
  },
);
