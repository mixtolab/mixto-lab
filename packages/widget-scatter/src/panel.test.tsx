/**
 * Every control the panel offers does something, and none breaks the drawing (ADR 0413). The scatter
 * is drawn with several data, before and after changing each control, in each way of saying what is
 * usual.
 */
import { conditionHolds, conditionsOf, type WidgetResult } from "@mixto/widgets";
import { describe, expect, it, vi } from "vitest";
import Scatter from "./component";
import { widget } from "./index";
import { dice, drawWith, following, measure, pointsOf, roomOf } from "./testing";

/** From here on everything has its room. */
const ROOMY = 1000;
let across = 1100;
// There is no page to measure here: the room is given.
vi.mock("@mixto/widgets-kit/plot-columns", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/plot-columns")>()),
  usePlotRoom: () => roomOf(across),
}));

const money = measure("spent", {
  label: "Spent",
  type: "decimal",
  format: "currency",
  currency: "EUR",
});
/** They go in two heaps, and one of them is a thousand times the others. */
const wide = (() => {
  const next = dice(3);
  return Array.from({ length: 60 }, (_, at) => [
    `Crew ${at}`,
    at % 2 ? "Night" : "Day",
    at === 5 ? 4_000_000 : Math.round(900 + next() * 5200),
    at === 9 ? 3100.5 : 20.25 + next() * 40,
  ]);
})();

/** One kind has more than the others, and there are more out of the usual than one. */
const MORE = new Map([
  [11, 42],
  [20, -38],
  [31, 35],
]);
const many = following(60).map(([who, kind, x, y], at) => [
  who,
  at % 3 === 1 ? "Campus" : kind,
  x,
  Number(y) + (MORE.get(at) ?? 0),
]);

/** All of them in a heap, and six away from it: as far to each side. */
const heap = (() => {
  const next = dice(11);
  const away = [-34, 34, -30, 30, -27, 27];
  return Array.from({ length: 50 }, (_, at) => [
    `Sensor ${at}`,
    null,
    Math.round(500 + next() * 90),
    Math.round(60 + next() * 24 + (away[at] ?? 0)),
  ]);
})();

/** Data of every kind a scatter takes: what a control does is seen in at least one. */
const DATA: Readonly<Record<string, WidgetResult>> = {
  "many that go together": pointsOf(many),
  "two groups, one very far": pointsOf(wide, money),
  "a heap": pointsOf(heap),
  "below zero": pointsOf(
    following(36, 2).map(([who, kind, x, y]) => [who, kind, Number(x) - 2000, -Number(y)]),
  ),
  "a few": pointsOf(following(8)),
  "a single one": pointsOf([["Alone", "Town", 3, 4]]),
  none: pointsOf([]),
};

/**
 * What is usual, in each way. Each control is tried in each one, and where it is not offered it is
 * idle.
 */
const FORMS: Readonly<Record<string, { width?: number; options: Record<string, unknown> }>> = {
  "what one makes expect of the other": { options: {} },
  "where most of them are": { options: { normal: "center" } },
  "its quadrants": { options: { normal: "corners" } },
  "quadrants with nobody that matters": { options: { normal: "corners", star: "none" } },
  "a single line": { options: { normal: "corners", yLine: "none" } },
  nothing: { options: { normal: "none" } },
  "without card or table": { options: { showCard: false, groups: "row", list: "none" } },
  "on a phone": { width: 340, options: {} },
};

const TRIED: Readonly<Record<string, readonly unknown[]>> = {
  normal: ["follow", "center", "corners", "none"],
  shape: ["line", "curve"],
  whose: ["group"],
  band: ["narrow", "wide"],
  least: [5, 500],
  showLine: [false],
  normalColor: ["chart2"],
  xLine: ["median", "none"],
  yLine: ["median", "none", "average"],
  xValue: [100],
  yValue: [100],
  topRight: ["Stars"],
  topLeft: ["Promises"],
  bottomLeft: ["Doubts"],
  bottomRight: ["Cows"],
  showCounts: [false],
  star: ["bottomLeft", "none", "topRight"],
  starColor: ["chart2"],
  labels: ["name", "none"],
  maxLabels: [1, 40],
  showStems: [false],
  overColor: ["chart2"],
  underColor: ["chart2"],
  facts: [[], [{ says: "count", name: "All of them" }]],
  list: ["none", "under", "beside"],
  showBoth: [false],
  showRanks: [false],
  showSearch: [false],
  pointsName: ["Libraries"],
  size: ["large"],
  maxPoints: [10],
  tint: ["always", "never"],
  groups: ["row", "none", "table"],
  groupFigures: [[], [{ says: "count", name: "How many" }]],
  groupOrder: ["given", "count"],
  showAll: [false],
  maxGroups: [2],
  xName: ["Across"],
  yName: ["Up"],
  xScale: ["times"],
  yScale: ["times"],
  far: ["stretch"],
  showGrid: [false],
  xFormat: ["number", "percent"],
  xDecimals: [3],
  xAbbreviate: ["always"],
  yFormat: ["percent"],
  yDecimals: [3],
  yAbbreviate: ["always"],
  showCard: [false, true],
  showUsual: [false],
  showPlace: [false],
  showExpected: [false],
};
/** They are only seen on pointing: `component.test.tsx` tries them, and the page walk. */
const ON_POINTING = ["showCard", "showUsual", "showPlace", "showExpected"];
/** On a phone, the search is where the whole list is opened, and the places need more width. */
const WITH_ROOM = ["showSearch", "showRanks"];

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
  const { html } = drawWith(
    (props) => <Scatter {...props} />,
    given,
    version?.options.parse(options),
  );
  const broken = /.{0,60}(NaN|Infinity|undefined).{0,60}/.exec(html);
  if (broken) throw new Error(`${name}: a drawing without a figure: ${broken[0]}`);
  return html;
}
const controls = panel.sections.flatMap(({ options }) => options);

it("every control of the panel is tried here, and none is left for the code", () => {
  expect(Object.keys(TRIED).sort()).toEqual([...controls].sort());
  expect([...controls].sort()).toEqual(Object.keys(defaults).sort());
  expect(panel.code).toBeUndefined();
});

describe.each(Object.entries(FORMS))("the panel of a scatter, %s", (_, form) => {
  const { width = 1100, options } = form;
  const known = new Map<string, string>();
  /** The drawing before the change, made once. */
  const asItWas = (name: string) => {
    const drawn = known.get(name) ?? draw(name, options);
    known.set(name, drawn);
    return drawn;
  };

  it.each(Object.entries(TRIED))("%s is offered if it does something", (option, to) => {
    across = width;
    const changes = Object.keys(DATA).some((name) =>
      to.some((value) => draw(name, { ...options, [option]: value }) !== asItWas(name)),
    );
    const isOffered = offered(option, options);
    const isElsewhere =
      ON_POINTING.includes(option) || (width < ROOMY && WITH_ROOM.includes(option));
    expect(changes || (isElsewhere && isOffered)).toBe(isOffered);
  });
});
