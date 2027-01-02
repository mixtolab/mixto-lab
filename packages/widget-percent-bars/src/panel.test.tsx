/**
 * Every control the panel offers does something, and none breaks the drawing (ADR 0396 and 0441). The
 * bars are drawn with several data, before and after changing each control, in each of their forms:
 * what compares several bars is not offered with one, nor the other way around.
 */
import { conditionHolds, conditionsOf, isFilled } from "@mixto/widgets";
import { measure } from "@mixto/widgets-kit/parts/testing";
import { expect, it, vi } from "vitest";
import { widget } from "./index";
import { drawn, type Given, MEASURES, MONTHS, ONE, PLAIN, SEVERAL } from "./testing";

// There is no page to measure here: the line of the title has room.
vi.mock("@mixto/widgets-kit/parts/room", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/parts/room")>()),
  useLineRoom: () => 900,
}));

const RATE = measure("open", { label: "Open", agg: "avg", type: "decimal", format: "percent" });
/** A single bar, in every way it can come: what a control does is seen in at least one. */
const SINGLES: Readonly<Record<string, Given>> = {
  "with one that is gone": { ...ONE, whole: [[1000, 1060]] },
  "a period that is not over": { ...ONE, inProgress: true },
  "only its parts": {
    values: [measure("sold", { type: "decimal", format: "currency", currency: "EUR" })],
    rows: Array.from({ length: 30 }, (_, at) => [`Branch ${at}`, 2_400_000 - at * 61_000.5]),
  },
  "what is below zero": {
    rows: [
      ["Sold", 80],
      ["Returned", -30],
    ],
  },
  "what does not add up": {
    values: [RATE],
    compared: true,
    rows: [
      ["Central", 0.9, 0.85],
      ["Mobile", 0.5, 0.55],
    ],
    whole: [[0.8, 0.78]],
  },
  plain: PLAIN,
  none: { rows: [] },
};
/** Without its list, what is in no bar still says its figures: nobody would know of it. */
const SPLIT = Object.fromEntries(
  Object.entries(SINGLES).filter(([name]) => !name.startsWith("what ")),
);
const ZONES = Array.from({ length: 24 }, (_, at) => `Zone ${String.fromCharCode(65 + at)}`);
/** And several of them. */
const MANY: Readonly<Record<string, Given>> = {
  several: SEVERAL,
  months: MONTHS,
  "a period that is not over": { ...SEVERAL, inProgress: true },
  "its measures": MEASURES,
  "more than there is room for": {
    ...SEVERAL,
    compared: false,
    values: [measure("sold", { type: "decimal", format: "currency", currency: "EUR" })],
    rows: ZONES.flatMap((zone, at) =>
      ["Shoes", "Clothes", "Bags", "Hats", "Socks"].map((part, turn) => [
        zone,
        part,
        4_000.5 + ((at * 7 + turn * 31) % 23) * 200 - turn * 400,
      ]),
    ),
  },
  none: { ...SEVERAL, rows: [] },
};

interface Form {
  readonly size: readonly [number, number];
  readonly options: Readonly<Record<string, unknown>>;
  readonly data: Readonly<Record<string, Given>>;
  /** Offered, and seen only on pointing or in a cell with more room. */
  readonly unseen?: readonly string[];
}
const FORMS: Readonly<Record<string, Form>> = {
  "a single bar": { size: [700, 300], options: {}, data: SINGLES },
  "a single bar in two rows": { size: [700, 96], options: {}, data: SINGLES },
  "a single bar without its list": {
    size: [700, 150],
    options: { showList: false },
    data: SPLIT,
  },
  "a single bar on a phone": { size: [330, 300], options: { paint: "many" }, data: SINGLES },
  "several lying down": { size: [900, 260], options: {}, data: MANY },
  "several in little height": { size: [620, 100], options: {}, data: MANY },
  "several standing": {
    size: [700, 260],
    options: { orientation: "vertical" },
    data: MANY,
    // Standing, the figures of each bar are in its card.
    unseen: ["comparedName", "showPeriods", "format", "decimals", "abbreviate"],
  },
  "several with their colors": {
    size: [900, 260],
    options: { paint: "many", others: "full" },
    data: MANY,
  },
};

const TRIED: Readonly<Record<string, readonly unknown[]>> = {
  orientation: ["vertical", "horizontal"],
  thickness: ["thin", "thick"],
  subject: ["Clothes", "In store", "Online"],
  says: ["half", "none", "change"],
  against: ["none", "change", "whole"],
  strength: ["full"],
  others: ["full", "pale"],
  writes: ["all", "name", "none"],
  shares: ["all", "none"],
  showNames: [false],
  barsOrder: ["name", "smallest", "down"],
  maxBars: [2, 4],
  showTotal: [false],
  showWhole: [false],
  showLine: [false],
  totalLabel: ["Everything"],
  totalChange: ["amount", "none"],
  facts: [[], [{ says: "largest", name: "The best" }]],
  figures: [[], [{ says: "before", name: "Then" }, { says: "percent" }]],
  showList: [false, true],
  lists: ["all", "missing"],
  columns: [[], [{ says: "before", name: "Then" }, { says: "value" }]],
  nowName: ["This one"],
  comparedName: ["The other one"],
  rows: ["roomy"],
  order: ["name", "smallest"],
  maxParts: [2],
  restName: ["The small ones"],
  goneName: ["Closed"],
  mark: ["dot", "none"],
  paint: ["many", "one"],
  accent: ["chart3"],
  names: [[{ value: "Shoes", icon: null, accent: "chart4" }]],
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
/** They are only seen on pointing. */
const ON_POINTING = ["nowName", "showCard", "cardBefore", "cardChange", "cardShare", "cardPart"];
/** What each one needs beside it to be seen: another one that is turned on first. */
const WITH: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  judgeOpenPeriod: { goodWhen: "up" },
};

const version = widget.versions[2];
const panel = version?.panel;
if (!version || !panel) throw new Error("no panel");
const defaults = version.options.parse({}) as Record<string, unknown>;
const countIn = ({ series, values }: Given) => {
  const slots: Readonly<Record<string, number>> = {
    category: 1,
    series: series ? 1 : 0,
    values: values?.length ?? 1,
  };
  return (slot: string) => slots[slot] ?? 0;
};
const offered = (
  option: string,
  options: Readonly<Record<string, unknown>>,
  given: Given,
): boolean => {
  const fieldsIn = countIn(given);
  const ways = panel.filled?.[option];
  return (
    (!ways || isFilled(ways, fieldsIn)) &&
    conditionsOf(panel.when?.[option]).every((condition) =>
      conditionHolds(condition, (name) => ({ ...defaults, ...options })[name], { fieldsIn }),
    )
  );
};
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

it.each(Object.entries(FORMS))("with %s, a control is offered if it does something", (_, form) => {
  const known = new Map<string, string>();
  const draw = (name: string, options: Readonly<Record<string, unknown>>) => {
    const key = name + JSON.stringify(options);
    const given = form.data[name];
    if (!given) throw new Error(`no data called ${name}`);
    const html = known.get(key) ?? drawn(given, form.size, version.options.parse(options));
    known.set(key, html);
    return html;
  };
  const wrong = Object.entries(TRIED).flatMap(([option, to]) => {
    const options = { ...form.options, ...WITH[option] };
    const changes = Object.keys(form.data).some((name) =>
      to.some((value) => draw(name, { ...options, [option]: value }) !== draw(name, options)),
    );
    const unseen = [...ON_POINTING, ...(form.unseen ?? [])].includes(option);
    if (!changes && unseen) return [];
    const isOffered = Object.values(form.data).some((given) => offered(option, options, given));
    return changes === isOffered ? [] : [`${option}: ${isOffered ? "idle" : "hidden"}`];
  });
  expect(wrong).toEqual([]);
});
