/**
 * Every control the panel offers does something, and none breaks the drawing (ADR 0396 and 0405). The
 * donut is drawn with several data, before and after changing each control, in each of its shapes.
 */
import { conditionHolds, conditionsOf } from "@mixto/widgets";
import {
  dimension,
  type Given,
  markup,
  measure,
  propsOf,
  roomOf,
} from "@mixto/widgets-kit/parts/testing";
import { describe, expect, it, vi } from "vitest";
import Donut from "./component";
import { widget } from "./index";

let size: readonly [number, number] = [900, 260];
// There is no page to measure here: the room is given.
vi.mock("@mixto/widgets-kit/parts/room", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/parts/room")>()),
  useRoom: () => roomOf(...size),
  useLineRoom: () => size[0],
}));

const RATE = measure("open", { label: "Open", agg: "avg", type: "decimal", format: "percent" });
/** Data of every kind a donut takes: what a control does is seen in at least one. */
const DATA: Readonly<Record<string, Given>> = {
  "what is compared, with one that is gone": {
    compared: true,
    value: measure("loans", { label: "Loans" }),
    rows: [
      ["Harbour", 3_210, 2_600],
      ["Central", 6_450, 7_900],
      ["Mobile", 1_020, null],
      ["Airport", 890, 900],
    ],
    whole: [11_570, 12_300],
  },
  "a period that is not over": {
    compared: true,
    inProgress: true,
    rows: [
      ["Harbour", 300, 250],
      ["Central", 600, 700],
    ],
  },
  "only its parts": {
    value: measure("sold", { type: "decimal", format: "currency", currency: "EUR" }),
    rows: Array.from({ length: 30 }, (_, at) => [`Branch ${at}`, 2_400_000 - at * 61_000.5]),
  },
  "what does not add up": {
    value: RATE,
    compared: true,
    rows: [
      ["Central", 0.9, 0.85],
      ["Mobile", 0.5, 0.55],
      ["Harbour", 0.7, 0.7],
    ],
    whole: [0.8, 0.78],
  },
  "with what is inside": {
    compared: true,
    within: dimension("genre", { label: "Genre" }),
    rows: ["North", "South"].flatMap((branch, x) =>
      ["Novels", "Comics", "Maps", "Films"].map((genre, y) => [
        branch,
        genre,
        100 + 40 * x + 11 * y,
        130 + 31 * x - 24 * y * y,
      ]),
    ),
  },
  "what is below zero": {
    rows: [
      ["Sold", 80],
      ["Returned", -30],
    ],
  },
  none: { rows: [] },
};

const FORMS: Readonly<
  Record<
    string,
    {
      size: readonly [number, number];
      options: Record<string, unknown>;
      /** Offered, and seen only on pointing or in a cell with more room. */
      unseen?: readonly string[];
    }
  >
> = {
  "a hoop": { size: [900, 260], options: {} },
  "half of it": { size: [640, 240], options: { shape: "half" } },
  "a pie": { size: [640, 260], options: { shape: "pie", says: "none" } },
  "without its table": {
    size: [500, 260],
    options: { showList: false },
    unseen: ["nowName", "comparedName", "showPeriods", "restName", "goneName"],
  },
  "in a low cell": {
    size: [480, 130],
    options: {},
    unseen: ["showWithin", "withinName", "withinOrder", "withinRows"],
  },
  "on a phone": { size: [330, 420], options: { paint: "many" } },
};

const TRIED: Readonly<Record<string, readonly unknown[]>> = {
  shape: ["half", "pie", "donut"],
  thickness: ["thin", "thick"],
  size: ["small"],
  says: ["half", "none", "change"],
  strength: ["full"],
  showShares: [true],
  showTotal: [false],
  totalLabel: ["Everything"],
  totalChange: ["amount", "none"],
  facts: [[], [{ says: "largest", name: "The best" }]],
  showList: [false, true],
  columns: [[], [{ says: "before", name: "Then" }, { says: "value" }]],
  nowName: ["This one"],
  comparedName: ["The other one"],
  rows: ["roomy"],
  order: ["name", "smallest"],
  maxParts: [2],
  restName: ["The small ones"],
  goneName: ["Closed"],
  mark: ["dot", "none"],
  showWithin: [false],
  withinName: ["By genre"],
  withinOrder: ["value"],
  withinRows: [1, 2],
  paint: ["many", "one"],
  accent: ["chart3"],
  names: [[{ value: "Central", icon: null, accent: "chart4" }]],
  format: ["number"],
  decimals: [3],
  abbreviate: ["always"],
  goodWhen: ["up", "down"],
  judgeOpenPeriod: [true],
  showPeriods: [false],
  changeDecimals: [3],
  showCard: [false],
  cardBefore: [false],
  cardChange: [false],
  cardShare: [false],
  cardPart: [false],
};
/** They are only seen on pointing: `component.test.tsx` tries them. */
const ON_POINTING = ["showCard", "cardBefore", "cardChange", "cardShare", "cardPart"];
/** What each one needs beside it to be seen: another one that is turned on first. */
const WITH: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  judgeOpenPeriod: { goodWhen: "up" },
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
  const given = DATA[name];
  if (!given) throw new Error(`no data called ${name}`);
  const html = markup(<Donut {...propsOf(given, version?.options.parse(options))} />);
  const broken = /.{60}(NaN|Infinity|undefined)/.exec(html);
  if (broken) throw new Error(`${name}: a drawing without a figure: ${broken[0]}`);
  return html;
}
const controls = [
  ...panel.sections.flatMap(({ options }) => options),
  ...(panel.compared ?? []),
  ...(version.askOnAdd?.compare ?? []),
];

it("every control of the panel is tried here, and none is left for the code", () => {
  expect(new Set(controls).size).toBe(controls.length);
  expect(Object.keys(TRIED).sort()).toEqual([...controls].sort());
  expect([...controls].sort()).toEqual(Object.keys(defaults).sort());
  expect(panel.code).toBeUndefined();
});

describe.each(Object.entries(FORMS))("the panel of a donut, %s", (_, form) => {
  const known = new Map<string, string>();
  const asItWas = (name: string, options: Readonly<Record<string, unknown>>) => {
    const key = name + JSON.stringify(options);
    const drawn = known.get(key) ?? draw(name, options);
    known.set(key, drawn);
    return drawn;
  };

  it.each(Object.entries(TRIED))("%s is offered if it does something", (option, to) => {
    size = form.size;
    const options = { ...form.options, ...WITH[option] };
    const changes = Object.keys(DATA).some((name) =>
      to.some((value) => draw(name, { ...options, [option]: value }) !== asItWas(name, options)),
    );
    const unseen = [...ON_POINTING, ...(form.unseen ?? [])].includes(option);
    expect(changes || unseen).toBe(offered(option, options));
  });
});
