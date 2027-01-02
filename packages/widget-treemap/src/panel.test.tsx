/**
 * Every control the panel offers does something, and none breaks the drawing (ADR 0396 and 0442): the
 * map is drawn with several data, before and after changing each control, in each of its forms.
 */
import { conditionHolds, conditionsOf, isFilled } from "@mixto/widgets";
import type { Given } from "@mixto/widgets-kit/parts/testing";
import { measure } from "@mixto/widgets-kit/parts/testing";
import { expect, it, vi } from "vitest";
import { widget } from "./index";
import { drawn, GENRE, GENRES, LATE, LIBRARIES, laidOut } from "./testing";

// There is no page to measure here: the line of the title has room.
vi.mock("@mixto/widgets-kit/parts/room", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/parts/room")>()),
  useLineRoom: () => 900,
}));

const ALONE: Readonly<Record<string, Given>> = {
  compared: LIBRARIES,
  "with one that is gone": { ...LIBRARIES, whole: [10_000, 10_400] },
  "a period that is not over": { ...LIBRARIES, inProgress: true },
  "only its parts": {
    value: measure("fines", { type: "decimal", format: "currency", currency: "EUR" }),
    rows: Array.from({ length: 30 }, (_, at) => [`Branch ${at}`, 2_400_000 / (at + 1)]),
  },
  "what does not add up": LATE,
  none: { rows: [] },
};
const NESTED: Readonly<Record<string, Given>> = {
  compared: GENRES,
  "a period that is not over": { ...GENRES, inProgress: true },
  "with more than what is inside": {
    ...GENRES,
    parts: [
      ["Central", 5600, 5000],
      ["Harbor", 2600, 3100],
      ["Hill", 700, 420],
    ],
    whole: [8900, 9000],
  },
  "only its parts": {
    ...GENRES,
    compared: false,
    value: measure("fines", { type: "decimal", format: "currency", currency: "EUR" }),
    rows: GENRES.rows.map(([name, inside, now]) => [name, inside, Number(now) * 1000.5]),
  },
  "with a lot inside": {
    within: GENRE,
    compared: true,
    rows: ["Central", "Harbor"].flatMap((name, at) =>
      Array.from({ length: 24 }, (_, turn) => [
        name,
        `Shelf ${turn}`,
        (900 - at * 300) / (turn + 1),
        700 / (turn + 1),
      ]),
    ),
  },
  none: { ...GENRES, rows: [] },
};

interface Form {
  readonly size: readonly [number, number];
  readonly options: Readonly<Record<string, unknown>>;
  readonly data: Readonly<Record<string, Given>>;
}
const FORMS: Readonly<Record<string, Form>> = {
  alone: { size: [700, 300], options: {}, data: ALONE },
  "in two rows": { size: [700, 96], options: {}, data: ALONE },
  "on a phone": { size: [330, 300], options: { paint: "many" }, data: ALONE },
  "with others inside": { size: [700, 300], options: {}, data: NESTED },
  "with others inside, on a phone": { size: [330, 300], options: { paint: "many" }, data: NESTED },
};

const TRIED: Readonly<Record<string, readonly unknown[]>> = {
  says: ["half", "none", "change"],
  strength: ["full"],
  figures: [[], [{ says: "share" }, { says: "before" }]],
  titles: [[], [{ says: "share" }]],
  gather: [false],
  maxParts: [2],
  showTotal: [false],
  totalLabel: ["Everything"],
  totalChange: ["amount", "none"],
  facts: [[], [{ says: "largest", name: "The best" }]],
  nowName: ["This one"],
  comparedName: ["The other one"],
  restName: ["The small ones"],
  goneName: ["Closed"],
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
/** They are only seen on pointing: what is compared has its name and its dates there. */
const ON_POINTING = [
  "nowName",
  "comparedName",
  "showPeriods",
  "showCard",
  "cardBefore",
  "cardChange",
  "cardShare",
  "cardPart",
];
/** What each one needs beside it to be seen: another one that is turned on first. */
const WITH: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  judgeOpenPeriod: { goodWhen: "up" },
};

const version = widget.versions[2];
const panel = version?.panel;
if (!version || !panel) throw new Error("no panel");
const defaults = version.options.parse({}) as Record<string, unknown>;
const offered = (
  option: string,
  options: Readonly<Record<string, unknown>>,
  given: Given,
): boolean => {
  const slots: Readonly<Record<string, number>> = { category: given.within ? 2 : 1, value: 1 };
  const fieldsIn = (slot: string) => slots[slot] ?? 0;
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

it.each(Object.entries(FORMS))("%s, a control is offered if it does something", (_, form) => {
  const known = new Map<string, string>();
  const draw = (name: string, options: Readonly<Record<string, unknown>>) => {
    const key = name + JSON.stringify(options);
    const given = form.data[name];
    if (!given) throw new Error(`no data called ${name}`);
    // And what is seen on touching the title of one of them, which is inside the first one.
    const [width, height] = form.size;
    const first = given.within ? laidOut(given, [width - 28, height - 40], options) : null;
    const opened = first?.regions[0]?.part.key ?? null;
    const closer = opened
      ? laidOut(given, [width - 28, height - 40], options, { part: opened, deeper: 0 })
      : null;
    const html =
      known.get(key) ??
      drawn(given, form.size, version.options.parse(options)) + JSON.stringify(closer);
    known.set(key, html);
    return html;
  };
  const wrong = Object.entries(TRIED).flatMap(([option, to]) => {
    const options = { ...form.options, ...WITH[option] };
    const changes = Object.keys(form.data).some((name) =>
      to.some((value) => draw(name, { ...options, [option]: value }) !== draw(name, options)),
    );
    if (!changes && ON_POINTING.includes(option)) return [];
    const isOffered = Object.values(form.data).some((given) => offered(option, options, given));
    return changes === isOffered ? [] : [`${option}: ${isOffered ? "idle" : "hidden"}`];
  });
  expect(wrong).toEqual([]);
});
