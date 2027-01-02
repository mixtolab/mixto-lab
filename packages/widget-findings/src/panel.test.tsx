/**
 * Every control the panel offers does something, and none breaks the drawing (ADR 0411). What
 * happened is drawn with several data, before and after changing each control, in each way to show
 * it.
 */
import { conditionHolds, conditionsOf, type WidgetResult } from "@mixto/widgets";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Findings from "./component";
import { widget } from "./index";
import { datesFrom, dimension, drawWith, measure, resultOf, roomOf } from "./testing";

let across = 1100;
let turn = 0;
// There is no page to measure here: the room is given.
vi.mock("@mixto/widgets-kit/plot-columns", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/plot-columns")>()),
  usePlotRoom: () => roomOf(across),
}));
vi.mock("@mixto/widgets-kit/measured", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/measured")>()),
  // First that of all of it, and then that of what is told.
  useHeight: () => {
    turn += 1;
    return turn % 2 === 1 ? 560 : 90;
  },
}));
// The last of its dates is not over: what is done with it is one of the controls.
beforeAll(() => {
  vi.useFakeTimers({ now: new Date("2026-04-12T12:00:00Z"), toFake: ["Date"] });
});
afterAll(() => {
  vi.useRealTimers();
});

/** Always the same ones, as if they were by chance. */
function dice(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}
/** Many of them, each around its own size, with a few that end far from it. */
function around(count: number, length: number, seed: number): Record<string, number[]> {
  const next = dice(seed);
  return Object.fromEntries(
    Array.from({ length: count }, (_, who) => {
      const size = 1200 * (who + 2);
      const values = Array.from({ length }, () => Math.round(size * (0.94 + next() * 0.12)));
      const last = length - 2;
      const end = [1.3, 0.7, 1.22, 1, 1, 0.8][who % 6] ?? 1;
      values[last] = Math.round((values[last] ?? 0) * end);
      if (who % 6 === 3) {
        for (const at of [3, 2, 1, 0]) values[last - at] = Math.round(size * (1.02 - at / 50));
      }
      return [`Branch ${who + 1}`, values];
    }),
  );
}
const MONTHS = around(16, 17, 7);
const HISTORY = datesFrom("2024-12-01", 17);
const GOALS = Object.fromEntries(
  Object.entries(MONTHS).map(([who], at) => [who, 1200 * (at + 2) * (at % 2 ? 1.01 : 0.97)]),
);
const money = measure("spent", {
  label: "Spent",
  type: "decimal",
  format: "currency",
  currency: "EUR",
});

/** Data of every kind it takes: what a control does is seen in at least one. */
const DATA: Readonly<Record<string, WidgetResult>> = {
  "many, with their goal": resultOf(MONTHS, { dates: HISTORY, goals: GOALS }),
  "a few, without one": resultOf(around(5, 17, 3), { dates: HISTORY }),
  "each day": resultOf(around(4, 110, 5), { dates: datesFrom("2025-12-24", 110, "day") }),
  "each month of three years": resultOf(around(4, 41, 9), {
    dates: datesFrom("2022-12-01", 41),
    value: money,
  }),
  "one that did not come": resultOf(
    { Coast: [...Array.from({ length: 15 }, (_, at) => 5 + (at % 3)), null, null], ...MONTHS },
    { dates: HISTORY },
  ),
  "below zero": resultOf(
    Object.fromEntries(
      Object.entries(around(4, 17, 2)).map(([who, all], at) => [
        who,
        all.map((one) => one - 1200 * (at + 2)),
      ]),
    ),
    { dates: HISTORY },
  ),
  "one that is always under its goal": resultOf(
    { Coast: Array.from({ length: 17 }, (_, at) => 60 + (at % 2) * 4 + (at % 3)) },
    { dates: HISTORY, goals: { Coast: [...Array(13).fill(50), 80, 80, 80, 80] } },
  ),
  "only its goal": {
    columns: [dimension("who"), measure("made"), measure("goal")],
    rows: [
      ["Coast", 90_000, 100_000],
      ["North", 120_000, 100_000],
      ["Port", 70_000, 100_000],
    ],
    slots: { member: ["who"], value: ["made"], goal: ["goal"] },
    restRow: null,
    rowsBeforeLimit: 3,
    truncated: false,
  },
  "a single date": resultOf({ A: [3], B: [8] }, { dates: ["2026-03-01"] }),
  none: resultOf({}),
};

const FORMS: Readonly<Record<string, { width?: number; options: Record<string, unknown> }>> = {
  "with its proof": { options: {} },
  "in a single list": { options: { together: false } },
  "without the drawing": { options: { showDrawing: false } },
  "without a card, a total, nor the change": {
    options: { showCard: false, showTotal: false, change: "none" },
  },
  "with a mark beside each name": { options: { showMarks: true } },
  "as a list of lines": { options: { look: "list" } },
  "as a sentence": { options: { look: "sentence" } },
  "as a sentence about the goal": { options: { look: "sentence", about: "goal" } },
  "on a phone": { width: 358, options: {} },
};

const TRIED: Readonly<Record<string, readonly unknown[]>> = {
  look: ["list", "sentence", "front"],
  about: ["goal", "news"],
  every: ["week", "quarter"],
  against: ["week", "year"],
  running: ["in"],
  goalIs: ["stay"],
  often: ["rare", "more", "all"],
  order: ["change", "size", "listed"],
  news: [[], [{ says: "highest", name: "A record" }]],
  together: [false, true],
  maxGroups: [1],
  each: [1],
  limit: [1, 2],
  showQuiet: [false],
  showSearch: [false],
  showSince: [false],
  showFigure: [false],
  showShare: [true],
  change: ["none", "amount", "both", "percent"],
  showRank: [true],
  showMarks: [true, false],
  names: [[{ value: "Branch 1", icon: "waves", accent: "chart2" }]],
  showDrawing: [false, true],
  height: ["small", "large"],
  showWindow: [false],
  showBefore: [false],
  showLevel: [false],
  showGoal: [false],
  showGrid: [false],
  color: ["chart2"],
  missColor: ["chart2"],
  showTotal: [false, true],
  totalName: ["The whole network"],
  valueName: ["Books lent"],
  goodWhen: ["up", "down"],
  format: ["currency", "percent"],
  decimals: [3],
  abbreviate: ["always", "never"],
  changeDecimals: [3],
  showCard: [false, true],
  showPlace: [false],
  showUsual: [false],
};
/** They are only seen on pointing: the walk over the page tries them. */
const ON_POINTING = ["showCard", "showUsual", "showPlace"];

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
  turn = 0;
  const { html } = drawWith(
    (props) => <Findings {...props} />,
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

describe.each(Object.entries(FORMS))("the panel of what happened, %s", (_, form) => {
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
    expect(changes || (ON_POINTING.includes(option) && isOffered)).toBe(isOffered);
  });
});
