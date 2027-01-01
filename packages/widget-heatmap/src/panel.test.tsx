/**
 * Every control the panel offers does something, and none breaks the drawing (ADR 0396). The map is
 * drawn with several data, before and after changing each control, in each of the ways of painting.
 */
import { conditionHolds, conditionsOf, type WidgetResult } from "@mixto/widgets";
import { describe, expect, it, vi } from "vitest";
import Heatmap from "./component";
import { widget } from "./index";
import { COLUMNS, ROWS, WHOLE } from "./read";
import { dimension, drawWith, mapOf, measure, resultOf, roomOf } from "./testing";

let across = 900;
// There is no page to measure here: the room is given.
vi.mock("@mixto/widgets-kit/plot-columns", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/plot-columns")>()),
  usePlotRoom: () => roomOf(across),
}));

interface Given {
  readonly main: WidgetResult;
  readonly extra?: Readonly<Record<string, WidgetResult>>;
}
const day = (at: number) => new Date(Date.UTC(2031, 9, 1 + at)).toISOString().slice(0, 10);
const WHERE = ["North", "South", "East", "West"];
const grid = (
  count: number,
  value: (x: number, y: number) => number | null,
  when: (at: number) => string = String,
) =>
  WHERE.flatMap((where, y) =>
    Array.from({ length: count }, (_, x) => [when(x), where, value(x, y)]),
  );
const average = measure("seen", {
  label: "Filled",
  agg: "avg",
  type: "decimal",
  format: "percent",
});
const line = (name: string, slot: string, keys: readonly string[]) =>
  resultOf(
    [dimension(name), average],
    keys.map((key, at) => [key, 0.7 + at / 20]),
    { [slot]: [name], value: ["seen"] },
  );

/** Data of every kind a map takes: what a control does is seen in at least one. */
const DATA: Readonly<Record<string, Given>> = {
  "what is added, by day": {
    main: mapOf(
      grid(12, (x, y) => (x === 4 && y === 1 ? null : 40 + x * 7 + ((y * 31) % 50)), day),
      measure("seen"),
      dimension("when", { type: "date" }),
    ),
  },
  "an average, with what was asked for": {
    main: mapOf(
      grid(5, (x, y) => 0.6 + ((x * 3 + y * 5) % 11) / 28),
      average,
    ),
    extra: {
      [ROWS]: line("where", "y", WHERE),
      [COLUMNS]: line("when", "x", ["0", "1", "2", "3", "4"]),
      [WHOLE]: resultOf([average], [[0.81]], { value: ["seen"] }),
    },
  },
  "what is on both sides of zero": {
    main: mapOf(
      grid(6, (x, y) => (x - 2) * 1_300_000 + y * 250_000),
      measure("seen", { type: "decimal", format: "currency", currency: "EUR" }),
    ),
  },
  "a single one": { main: mapOf([["a", "b", 3]]) },
  none: { main: mapOf([]) },
};

/** How a map is painted. Each control is tried in each one, and where it is not offered it is idle. */
const FORMS: Readonly<Record<string, { width?: number; options: Record<string, unknown> }>> = {
  "by the data": { options: {} },
  "the higher, the stronger": { options: { paint: "more" } },
  "against its row": { options: { paint: "more", against: "row" } },
  "on both sides": { options: { paint: "sides" } },
  "what goes past a value": { options: { paint: "under", limit: 0.8 } },
  "on a phone": { width: 340, options: {} },
};

const TRIED: Readonly<Record<string, readonly unknown[]>> = {
  paint: ["auto", "more", "sides", "under"],
  against: ["row", "map"],
  scaleFrom: ["zero"],
  limit: [0.9, 100],
  painted: ["over"],
  color: ["chart2"],
  paintedColor: ["chart2"],
  underColor: ["chart2"],
  overColor: ["chart2"],
  mark: ["low", "none"],
  showScale: [false],
  facts: [[], [{ says: "high", name: "The best" }]],
  figures: ["none"],
  sums: ["rows", "columns", "none"],
  sumsName: ["Everything"],
  showBars: [false],
  names: ["rows", "columns", "none"],
  format: ["number", "percent"],
  decimals: [3],
  abbreviate: ["always"],
  order: ["figure"],
  maxRows: [2],
  maxColumns: [3],
  showCard: [false],
  showUsual: [false],
  showShare: [false],
  showEnds: [false],
};
/** They are only seen on pointing: `component.test.tsx` tries them, and the page walk. */
const ON_POINTING = ["showCard", "showUsual", "showShare", "showEnds"];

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
    (props) => <Heatmap {...props} />,
    given.main,
    version?.options.parse(options),
    {
      extra: given.extra ?? {},
    },
  );
  const broken = /.{60}(NaN|Infinity|undefined)/.exec(html);
  if (broken) throw new Error(`${name}: a drawing without a figure: ${broken[0]}`);
  return html;
}
const controls = panel.sections.flatMap(({ options }) => options);

it("every control of the panel is tried here, and none is left for the code", () => {
  expect(Object.keys(TRIED).sort()).toEqual([...controls].sort());
  expect([...controls].sort()).toEqual(Object.keys(defaults).sort());
  expect(panel.code).toBeUndefined();
});

describe.each(Object.entries(FORMS))("the panel of a heat map, %s", (_, form) => {
  const { width = 900, options } = form;
  const known = new Map<string, string>();
  /** The map before the change, drawn once. */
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
    expect(changes || ON_POINTING.includes(option)).toBe(offered(option, options));
  });
});

describe("what the averages are asked for with", () => {
  const asks = panel.asks ?? {};
  const asked = (options: Readonly<Record<string, unknown>>) =>
    Object.entries(asks)
      .filter(([, { when }]) =>
        conditionsOf(when).every((one) =>
          conditionHolds(one, (name) => {
            const [list = "", each, key = ""] = name.split(".");
            const worth = { ...defaults, ...options }[list];
            return each && Array.isArray(worth) ? worth.map((item) => item[key]) : worth;
          }),
        ),
      )
      .map(([name]) => name)
      .sort();

  it("is what the map says, and no more", () => {
    expect(asked({})).toEqual([COLUMNS, ROWS, WHOLE].sort());
    expect(asked({ sums: "rows" })).toEqual([ROWS, WHOLE].sort());
    expect(asked({ sums: "rows", facts: [] })).toEqual([ROWS]);
    expect(asked({ sums: "rows", facts: [{ says: "high" }] })).toEqual([ROWS]);
    expect(asked({ facts: [] })).toEqual([COLUMNS, ROWS, WHOLE].sort());
    expect(asked({ sums: "none" })).toEqual([WHOLE]);
    expect(asked({ sums: "none", facts: [] })).toEqual([]);
  });
});
