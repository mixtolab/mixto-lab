/**
 * Every control the panel offers does something, and none breaks the drawing (ADR 0396 and 0443): the
 * bridge is drawn with several data, before and after changing each control, in each of its forms.
 */
import { conditionHolds, conditionsOf, isFilled } from "@mixto/widgets";
import type { Given } from "@mixto/widgets-kit/parts/testing";
import { expect, it } from "vitest";
import { widget } from "./index";
import { BUDGET, drawn, GENRES, LIBRARIES, MANY, MONTHS } from "./testing";

const DATA: Readonly<Record<string, Given>> = {
  compared: LIBRARIES,
  "with one that is gone": { ...LIBRARIES, whole: [9870, 9700] },
  "a period that is not over": { ...LIBRARIES, inProgress: true },
  many: MANY,
  dates: MONTHS,
  steps: BUDGET,
  "near zero": {
    compared: true,
    rows: [
      ["Central", 90, 20],
      ["Harbor", 10, 40],
    ],
  },
  "with others inside": GENRES,
};
const SIZES = [
  [700, 300],
  [330, 360],
] as const;

const TRIED: Readonly<Record<string, readonly unknown[]>> = {
  order: ["up", "down", "given", "name"],
  gather: [false],
  maxSteps: [3],
  restName: ["The small ones"],
  showInside: [false],
  nowName: ["This one"],
  subtotals: [[{ after: "Grants", name: "Income" }]],
  direction: ["standing", "lying"],
  rows: ["roomy"],
  showLinks: [false],
  goodWhen: ["up", "down"],
  upColor: ["chart3"],
  downColor: ["chart3"],
  full: ["all", "none"],
  fromZero: ["always", "never"],
  showScale: [false],
  showChange: [false],
  showSums: [false],
  upName: ["Won"],
  downName: ["Lost"],
  columns: [[], [{ says: "before" }, { says: "part" }]],
  format: ["percent"],
  decimals: [3],
  abbreviate: ["always"],
  showCard: [false],
  cardFigures: [false],
  cardShare: [false],
  comparedName: ["The other one"],
  goneName: ["Closed"],
  showPercent: [false],
  changeDecimals: [3],
  showBand: [false],
  judgeOpenPeriod: [true],
  showPeriods: [false],
};
/** They are only seen on pointing. */
const ON_POINTING = ["showCard", "cardFigures", "cardShare"];
/** What each one needs beside it to be seen: another one that is turned on first. */
const WITH: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  judgeOpenPeriod: { goodWhen: "up" },
};

const version = widget.versions[1];
const panel = version?.panel;
if (!version || !panel) throw new Error("no panel");
const defaults = version.options.parse({}) as Record<string, unknown>;
const offered = (
  option: string,
  options: Readonly<Record<string, unknown>>,
  given: Given,
): boolean => {
  const slots: Readonly<Record<string, number>> = {
    category: 1,
    within: given.within ? 1 : 0,
    value: 1,
  };
  const fieldsIn = (slot: string) => slots[slot] ?? 0;
  const ways = panel.filled?.[option];
  const compares = [...(panel.compared ?? []), ...(version.askOnAdd?.compare ?? [])];
  return (
    (given.compared === true || !compares.includes(option)) &&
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

/** What is drawn with each data and each choice, once for all of the controls. */
const known = new Map<string, string>();
const draw = (name: string, size: (typeof SIZES)[number], options: object): string => {
  const key = name + size + JSON.stringify(options);
  const given = DATA[name];
  if (!given) throw new Error(`no data called ${name}`);
  const html = known.get(key) ?? drawn(given, size, version.options.parse(options));
  const broken = /.{60}(NaN|Infinity|undefined)/.exec(html);
  if (broken) throw new Error(`${name}: a drawing without a figure: ${broken[0]}`);
  known.set(key, html);
  return html;
};

/** With which data it changes something of what is drawn. */
const changedBy = (option: string, to: readonly unknown[]): readonly string[] => {
  const options = WITH[option] ?? {};
  return Object.keys(DATA).filter((name) =>
    SIZES.some((size) =>
      to.some(
        (value) => draw(name, size, { ...options, [option]: value }) !== draw(name, size, options),
      ),
    ),
  );
};

// One for each control, and not one for all: it says which one fails, and none of them takes long.
it.each(Object.entries(TRIED).filter(([option]) => !ON_POINTING.includes(option)))(
  "%s is offered if it does something, and if not it is not there",
  (option, to) => {
    const options = WITH[option] ?? {};
    const changing = changedBy(option, to);
    expect(changing).not.toEqual([]);
    // What it would do and nobody can choose.
    const hidden = changing.filter((name) => !offered(option, options, DATA[name] as Given));
    expect(hidden).toEqual([]);
  },
);

it.each(Object.entries(TRIED).filter(([option]) => ON_POINTING.includes(option)))(
  "%s is only seen on pointing, and moves nothing of what is drawn",
  (option, to) => {
    expect(changedBy(option, to)).toEqual([]);
  },
);
