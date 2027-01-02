/**
 * Every control the panel of a table offers does something, and the ones it hides do nothing
 * (ADR 0399). The table is drawn whole with each kind of column, over data of each kind, before and
 * after changing each control.
 */
import { readFileSync } from "node:fs";
import {
  conditionHolds,
  conditionsOf,
  seriesLists,
  type WidgetColumn,
  type WidgetResult,
  type WidgetViewProps,
} from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Table from "./component";
import { widget } from "./index";
import { DISPLAYS } from "./options";

const texts = JSON.parse(
  readFileSync(new URL("../../../apps/web/messages/en.json", import.meta.url), "utf8"),
);
type Options = Readonly<Record<string, unknown>>;

const version = widget.versions[widget.manifest.version];
const panel = version?.panel;
if (!version || !panel) throw new Error("no panel");
const factory = version.options.parse({ columns: [{}] }) as Options & { columns: [Options] };

// ── The data ───────────────────────────────────────────────────────────────────────────

const text = (name: string): WidgetColumn => ({ name, type: "text", role: "dimension" });
const figure = (name: string): WidgetColumn => ({
  name,
  type: "decimal",
  role: "measure",
  agg: "sum",
});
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

/** More rows than fit in a page, in no order, with one missing and figures that are abbreviated. */
const ROWS = Array.from({ length: 30 }, (_, at): readonly unknown[] => [
  at === 4 ? null : `place ${(at * 7) % 30}`,
  at % 2 === 0 ? "north" : "south",
  `${1_500_000 + ((at * 11) % 30) * 40_000.25}`,
  `${900 - ((at * 13) % 30) * 50}`,
  `${1_700_000}`,
]);
const main = (more: Partial<WidgetResult> = {}) =>
  result(
    [text("place"), text("zone"), figure("made"), figure("left"), figure("goal")],
    ROWS,
    { columns: ["place", "zone", "made", "left"], against: ["goal"] },
    more,
  );
const totals = result(
  [figure("made"), figure("left"), figure("goal")],
  [["60000000", "5250", "51000000"]],
  { values: ["made", "left"], against: ["goal"] },
);

interface World {
  readonly main: WidgetResult;
  readonly extra: Readonly<Record<string, WidgetResult>>;
  /** What the table says for all of it to be seen. */
  readonly options?: Options;
}
/** What a table can bring: with each thing, what is about it is offered, and without it is not. */
const WORLDS: Readonly<Record<string, World>> = {
  alone: { main: main(), extra: { totals } },
  compared: {
    main: main({
      comparison: {
        measures: ["made"],
        values: ROWS.map(() => ["1600000"]),
        against: { kind: "previous_year" },
        periods: {
          current: { from: "2031-01-01", to: "2031-06-30" },
          comparison: { from: "2030-01-01", to: "2030-06-30" },
          inProgress: false,
        },
      },
    }),
    extra: { totals },
  },
  "with its lines": {
    main: main(),
    extra: {
      totals,
      trend: result(
        [text("place"), { name: "day", type: "date", role: "dimension" }, figure("made")],
        ROWS.flatMap(([place], at) =>
          [3, -1, 2].map((value, day) => [place, `2031-01-0${day + 1}`, `${value * (at + 1)}`]),
        ),
        { key: ["place"], axis: ["day"], values: ["made"] },
      ),
    },
  },
  "with groups": {
    main: main(),
    // Closed, a group draws none of its rows.
    options: { expanded: true },
    extra: {
      totals,
      groups: result(
        [text("zone"), figure("made")],
        [
          ["north", "1000"],
          ["south", "2000"],
        ],
        { key: ["zone"], values: ["made"] },
      ),
    },
  },
};

// ── What is offered ────────────────────────────────────────────────────────────────────

/** Whether the panel shows it, with what the column and the table say and what the data bring. */
function offered(path: string, options: Options, world: World, at: number): boolean {
  const column = { ...factory.columns[0], ...(options.columns as Options[] | undefined)?.[at] };
  const worth = (asked: string): unknown => {
    if (/^columns\.\*\.[^.]+$/.test(asked) && path.startsWith("columns.")) {
      return column[asked.slice("columns.*.".length)];
    }
    if (asked.startsWith("columns.*.")) {
      const key = asked.slice("columns.*.".length);
      return ((options.columns as Options[] | undefined) ?? []).map((one) => one[key]);
    }
    return { ...factory, ...options }[asked];
  };
  const needed = panel?.needs?.[path]?.true;
  const isNumber = main().columns[at]?.type !== "text";
  const isCompared = world.main.comparison !== undefined;
  // What is inside of a list is there if the list is.
  const list = /^(columns\.\*\.[^.]+)\.\*\./.exec(path)?.[1];
  if (list !== undefined && !offered(list, options, world, at)) return false;
  return (
    (isCompared || panel?.compared?.includes(path) !== true) &&
    (needed === undefined || world.extra[needed] !== undefined) &&
    (panel?.ofNumbers?.[path] !== true || isNumber) &&
    conditionsOf(panel?.when?.[path]).every((one) =>
      conditionHolds(one, worth, { compared: isCompared, of: isNumber ? "numbers" : "names" }),
    )
  );
}
/** Whether a column of that kind is offered that way of drawing it. */
function drawable(display: string, world: World, at: number): boolean {
  const ofNumbers = panel?.ofNumbers?.["columns.*.display"];
  const needed = panel?.needs?.["columns.*.display"]?.[display];
  const isNumber = main().columns[at]?.type !== "text";
  return (
    (needed === undefined || world.extra[needed] !== undefined) &&
    (isNumber || !Array.isArray(ofNumbers) || !ofNumbers.includes(display))
  );
}

function draw({ main: rows, extra, options: open }: World, options: Options): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "table",
    options: version?.options.parse({ ...open, ...options }),
    data: { main: rows, extra },
    locale: "en",
    format: {
      environment: { locale: "en", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
    interactions: undefined,
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={texts} timeZone="UTC">
      <Table {...props} />
    </NextIntlClientProvider>,
  );
}

// ── What is tried ──────────────────────────────────────────────────────────────────────

const RULE = { when: "above", value: 100 };
interface Tried {
  readonly to: readonly unknown[];
  /** What else is said for it to be seen: each one is tried apart. */
  readonly with?: readonly Options[];
}
/** Another value for each control of a column. */
const OF_A_COLUMN: Readonly<Record<string, Tried>> = {
  label: { to: ["Written"] },
  format: { to: ["percent"], with: [{}, { against: 0 }] },
  // The column already goes with two, which are those of its figures (ADR 0455).
  decimals: { to: [0], with: [{}, { against: 0 }] },
  align: { to: ["start", "end"] },
  width: { to: ["wide"] },
  group: { to: ["Written"] },
  shows: { to: ["value", "change"] },
  changeAs: { to: ["difference", "percent"], with: [{}, { against: 0 }, { shows: "change" }] },
  against: { to: [0] },
  goodWhen: { to: ["down"], with: [{}, { against: 0 }, { shows: "value" }] },
  full: { to: [9_000_000] },
  upTo: { to: [2], with: [{ against: 0 }] },
  accent: { to: ["chart4"] },
  signed: { to: [true], with: [{}, { shows: "change" }] },
  total: { to: [false] },
  hidden: { to: [true] },
  toneBy: { to: [3], with: [{ rules: [{ ...RULE, value: 500 }] }] },
  rules: {
    to: [[RULE], [{ ...RULE, when: "below", value: 9_000_000 }]],
    with: [{}, { toneBy: 3 }],
  },
  "rules.*.label": {
    to: [[{ ...RULE, label: "Written" }]],
    with: [{ rules: [RULE] }, { rules: [RULE], toneBy: 3 }],
  },
  marks: {
    to: [[{ value: "place 7", tone: "danger" }], [{ value: `${ROWS[1]?.[2]}`, tone: "danger" }]],
  },
  names: {
    to: [
      [{ value: "place 7", accent: "chart4", icon: "sun" }],
      [{ value: `${ROWS[1]?.[2]}`, accent: "chart4", icon: "sun" }],
    ],
  },
};
/** And for each one of the table. */
const LOOSE: Readonly<Record<string, Tried>> = {
  look: { to: ["plain", "lines"] },
  touch: { to: ["nothing"] },
  initials: { to: [false] },
  initialsOf: { to: [1], with: [{}, { initials: false }] },
  silhouette: { to: [false] },
  silhouetteColor: { to: ["chart4"], with: [{}, { silhouette: false }] },
  sortOf: { to: ["change"], with: [{}, { sortBy: 2 }] },
  showCard: { to: [false] },
  facts: { to: [[]] },
  rowSpace: { to: ["tight", "loose"] },
  striped: { to: [true] },
  showHeader: { to: [false, true] },
  headerIcons: { to: [false] },
  abbreviate: { to: ["always"] },
  bars: { to: [false] },
  smooth: { to: [false] },
  sortBy: { to: [2] },
  sortDirection: { to: ["ascending"], with: [{ sortBy: 2 }] },
  rows: { to: ["pages"] },
  pageSize: { to: [10], with: [{ rows: "pages" }] },
  height: { to: ["tall"] },
  pinFirst: { to: [false] },
  phone: { to: ["pinned"] },
  expanded: { to: [true, false] },
  groupCount: { to: [false] },
  showTotals: { to: [false, true] },
  totalsName: { to: ["Written"] },
  totalsPlace: { to: ["start", "end"] },
  search: { to: ["never"] },
  sortable: { to: [false] },
  columnFilters: { to: [false] },
  chooseColumns: { to: [false] },
  selectable: { to: [true, false] },
  showChange: { to: [false] },
  views: { to: [[{ label: "Some", column: 2, when: "above", value: 2_000_000 }]] },
};

const cases = (tried: Readonly<Record<string, Tried>>) =>
  Object.entries(tried).flatMap(([key, { to, with: needed = [{}] }]) =>
    needed.map((one) => [key, one, to] as const),
  );
/**
 * The first figure gets its bar by itself, and the panel does not know which one is the first: it
 * only knows what was chosen. Its color comes on choosing the bar.
 */
const CHOSEN_FIRST = ["auto: accent"];
/**
 * What a phone draws, which is not drawn here: how the table is seen there, and its list to sort by,
 * that is there also without the names of the columns. `tablas-telefono.spec.ts` walks both.
 */
const ON_A_PHONE = ["phone", "sortable"];
/** What is seen on pointing at a figure or on opening a row: `about.test.ts` and the walks try it. */
const ON_POINTING = ["showCard", "facts"];
/** Each look has its own controls: everything is tried with both. */
const LOOKS = ["compact", "lines"] as const;

it("every control of the panel is tried here", () => {
  const schema = Object.keys(factory.columns[0]).filter((key) => key !== "display");
  expect(
    Object.keys(OF_A_COLUMN)
      .filter((key) => !key.includes("."))
      .sort(),
  ).toEqual(schema.sort());
  const loose = [...(panel.compared ?? []), ...panel.sections.flatMap(({ options }) => options)];
  expect(Object.keys(LOOSE).sort()).toEqual([...loose].sort());
  expect(seriesLists(panel).flatMap(({ options }) => options)).toEqual(["columns"]);
});

const COLUMNS = { "a name": 0, "a figure": 2 } as const;
const placed = (at: number, column: Options, look = "compact"): Options => ({
  look,
  columns: Array.from({ length: at + 1 }, (_, place) => (place === at ? column : {})),
});

const WORLDS_BY_LOOK = LOOKS.flatMap((look) =>
  Object.entries(WORLDS).map(([name, world]) => [look, name, world] as const),
);
describe.each(WORLDS_BY_LOOK)("the panel of a %s table %s", (look, _, world) => {
  it.each(Object.entries(COLUMNS))(
    "offers what does something of %s, and all of it",
    (__, at) => {
      const idle: string[] = [];
      const hidden: string[] = [];
      for (const display of DISPLAYS.filter((one) => drawable(one, world, at))) {
        for (const [key, needed, to] of cases(OF_A_COLUMN)) {
          const base = { display, ...needed };
          const shown = offered(`columns.*.${key}`, placed(at, base, look), world, at);
          const before = draw(world, placed(at, base, look));
          const changes = to.some(
            (value) =>
              draw(world, placed(at, { ...base, [key.split(".")[0] ?? ""]: value }, look)) !==
              before,
          );
          const what = `${display}: ${key}`;
          if (shown && !changes) idle.push(what);
          if (!shown && changes && !CHOSEN_FIRST.includes(what)) hidden.push(what);
        }
      }
      expect({ idle, hidden }).toEqual({ idle: [], hidden: [] });
    },
    60_000,
  );

  it("offers what does something of the table, and all of it", () => {
    const idle: string[] = [];
    const hidden: string[] = [];
    for (const [form, given] of [
      ["as it comes", {}],
      ["with a line", placed(2, { display: "trend" })],
      ["without names", { showHeader: false }],
      ["without totals", { showTotals: false }],
    ] as const) {
      if (form === "with a line" && world.extra.trend === undefined) continue;
      for (const [key, needed, to] of cases(LOOSE)) {
        const base = { ...given, ...needed, look };
        const shown = offered(key, base, world, 2);
        const before = draw(world, base);
        const changes = to.some((value) => draw(world, { ...base, [key]: value }) !== before);
        if (shown && !changes && ![...ON_A_PHONE, ...ON_POINTING].includes(key))
          idle.push(`${form}: ${key}`);
        if (!shown && changes) hidden.push(`${form}: ${key}`);
      }
    }
    expect({ idle, hidden }).toEqual({ idle: [], hidden: [] });
  }, 60_000);
});
