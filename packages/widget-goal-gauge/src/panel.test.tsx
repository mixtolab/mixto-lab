/**
 * Every control the panel offers does something, and none breaks the drawing (ADR 0367). The goal is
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
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import GoalGauge from "./component";
import { widget } from "./index";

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
vi.mock("@mixto/widgets-kit/measured", () => ({ useHeight: () => 212 }));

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
const MADE = [38, 44, 52, 61, 88, 97, 92, 64, 86, 98];
const dated = { axis: ["when"], value: ["made"] };
const both = { ...dated, goal: ["due"] };

/** Data of every kind a goal takes: what a control does is seen in at least one. */
const DATA: Readonly<Record<string, WidgetResult>> = {
  "months of a year": result(
    [WHEN, measure("made")],
    MADE.map((made, at) => [month(at), made]),
    dated,
  ),
  "days of a month": result(
    [WHEN, measure("made", { type: "decimal", unit: "MWh" })],
    Array.from({ length: 21 }, (_, at) => [day(at), 40 + ((at * 7) % 5) / 10]),
    dated,
  ),
  "a goal per date": result(
    [WHEN, measure("made"), measure("due")],
    MADE.map((made, at) => [month(at), at < 6 ? made : null, 70 + at * 5]),
    both,
  ),
  "a share": result(
    [WHEN, measure("made", { agg: "avg", type: "decimal", format: "percent" })],
    [0.84, 0.91, null, 0.88, 0.95].map((made, at) => [month(at), made]),
    dated,
  ),
  "a figure and its goal": result([measure("made"), measure("due")], [[4310, 5000]], {
    value: ["made"],
    goal: ["due"],
  }),
  "a goal left behind": result([measure("made"), measure("due")], [[132, 120]], {
    value: ["made"],
    goal: ["due"],
  }),
  "without a goal over zero": result([measure("made"), measure("due")], [[132, 0]], {
    value: ["made"],
    goal: ["due"],
  }),
  none: result([WHEN, measure("made")], [], dated),
};
/** The goal by hand of each one, when it brings none. */
const GOALS: Readonly<Record<string, number>> = {
  "months of a year": 900,
  "days of a month": 1200,
  "a share": 0.9,
};

/** The forms of the goal. A control is tried in each one where the panel offers it. */
interface Form {
  readonly width?: number;
  readonly options: Readonly<Record<string, unknown>>;
  /** What is offered and is not seen at this width. */
  readonly unseen?: readonly string[];
}
const FORMS: Readonly<Record<string, Form>> = {
  "as it comes": { options: {} },
  // The panel does not know how wide the card is: there, the bar has no room to name these two.
  "in a narrow card": { width: 320, options: {}, unseen: ["showPace", "showRange"] },
  "along its dates": { options: { form: "path" } },
  "along its dates, on a phone": { width: 340, options: { form: "path" } },
  "in one bar": { options: { form: "band" } },
  "in one bar, without anything over it": { options: { form: "band", showSummary: false } },
  "in an arc": { options: { form: "arc" } },
  "in an arc, without anything beside it": { options: { form: "arc", showSummary: false } },
  "in a thin arc": { options: { form: "plain" } },
  "not to go over": { options: { target: "limit" } },
  "without an end": { options: { close: "none" } },
  "without a pace": { options: { showPace: false } },
  "on a scale": { options: { figures: "axis" } },
};

/** Another value for each control, with what it needs to be offered or to be seen. */
const TRIED: Readonly<Record<string, readonly unknown[]>> = {
  form: ["auto", "path", "band", "arc", "plain"],
  fill: [false],
  accent: ["chart5"],
  highlightReached: [false],
  showValue: [false],
  goal: [700],
  goalName: ["Quota"],
  target: ["reach", "limit"],
  goalRows: ["whole", "each"],
  until: ["data", "week", "month", "quarter", "year"],
  showPace: [true, false],
  close: ["average", "last", "none"],
  showRange: [false],
  showSummary: [true, false],
  lead: ["share"],
  figures: ["table", "axis", "none"],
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
    type: "goal-gauge",
    options: version?.options.parse({ goal: GOALS[name] ?? null, ...options }),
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
      <GoalGauge {...props} />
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

it("every option of the goal has its control", () => {
  expect([...controls].sort()).toEqual(Object.keys(defaults).sort());
});

describe.each(Object.entries(FORMS))(
  "the panel of a goal, %s",
  (_, { width = 900, options, unseen = [] }) => {
    const known = new Map<string, string>();
    /** The goal before the change, drawn once. */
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
