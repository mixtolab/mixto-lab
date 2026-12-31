/**
 * A dataset date grouped by a level (ADR 0332), with figures added by hand. The same against real
 * databases is in the app (`query-date-levels.test.ts`).
 */
import type { CommonType, CommonValue, Row } from "@mixto/connectors";
import { groupField, isAppError, type PageShape, type PeriodLevel } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import {
  type CompareInput,
  comparePeriod,
  pairedRequest,
  planCalendar,
  planShift,
} from "./compare";
import { addDays } from "./dates";
import { daysBetween, labelTree } from "./model/time";
import type { PushdownQuery } from "./pushdown";
import { type ShapeContext, type ShapeRequest, shapeResult } from "./shape";
import { type DatetimeKind, shapeInSource } from "./source-shape";

/** Three hours behind UTC, without daylight saving. */
const CONTEXT: ShapeContext = {
  timezone: "Etc/GMT+3",
  locale: "es",
  weekStart: 1,
  variables: {},
};

const COLUMNS: readonly { name: string; type: CommonType }[] = [
  { name: "dia", type: "date" },
  { name: "momento", type: "datetime" },
  { name: "canal", type: "text" },
  { name: "monto", type: "integer" },
];

/** The amounts are powers of two: each sum says which rows it has. */
const ROWS: readonly Row[] = [
  // A Sunday of 2025. `momento` is still that day three hours behind, and the next one in UTC.
  ["2025-12-28", "2025-12-29T02:30:00Z", "web", 1],
  // A Monday. `momento` is the last second of 2025 three hours behind.
  ["2025-12-29", "2026-01-01T02:59:59Z", "web", 2],
  ["2026-01-01", "2026-01-01T03:00:00Z", "tienda", 4],
  // A Sunday.
  ["2026-01-04", "2026-01-05T00:00:00Z", "web", 8],
  ["2026-01-05", "2026-02-01T02:30:00Z", "tienda", 16],
  [null, null, "web", 32],
  ["2026-04-01", "2026-04-01T12:00:00Z", "tienda", 64],
];

const SUM = { name: "total", agg: "sum", field: "monto" } as const;

const grouped = (field: string, level: PeriodLevel): PageShape => ({
  groupBy: [{ field, level }],
  measures: [SUM],
  sort: [{ field, direction: "asc" }],
});

function run(shape: PageShape, context: Partial<ShapeContext> = {}, rows: readonly Row[] = ROWS) {
  return shapeResult(
    { columns: COLUMNS, rows, truncated: false },
    { shape, slots: slotsOf(shape) },
    { ...CONTEXT, ...context },
  );
}

/** The grouping columns go along the axis, and the figure up it. */
const slotsOf = (shape: PageShape): ShapeRequest["slots"] => ({
  x: (shape.groupBy ?? []).map(groupField),
  y: ["total"],
});

const reasonOf = (action: () => unknown): unknown => {
  try {
    action();
  } catch (error) {
    if (!isAppError(error)) throw error;
    const problems = error.details.problems as { reason: string }[] | undefined;
    return problems?.[0]?.reason ?? error.details.problem ?? error.details.reason;
  }
  return "no error";
};

describe("a date grouped by a level (ADR 0332)", () => {
  it.each<[PeriodLevel, [string | null, number][]]>([
    [
      "day",
      [
        ["2025-12-28", 1],
        ["2025-12-29", 2],
        ["2026-01-01", 4],
        ["2026-01-04", 8],
        ["2026-01-05", 16],
        ["2026-04-01", 64],
        [null, 32],
      ],
    ],
    // The week of Monday 29 December holds days of both years.
    [
      "week",
      [
        ["2025-12-22", 1],
        ["2025-12-29", 14],
        ["2026-01-05", 16],
        ["2026-03-30", 64],
        [null, 32],
      ],
    ],
    [
      "month",
      [
        ["2025-12-01", 3],
        ["2026-01-01", 28],
        ["2026-04-01", 64],
        [null, 32],
      ],
    ],
    [
      "quarter",
      [
        ["2025-10-01", 3],
        ["2026-01-01", 28],
        ["2026-04-01", 64],
        [null, 32],
      ],
    ],
    [
      "year",
      [
        ["2025-01-01", 3],
        ["2026-01-01", 92],
        [null, 32],
      ],
    ],
  ])("by %s", (level, expected) => {
    const result = run(grouped("dia", level));
    expect(result.rows).toEqual(expected);
    expect(result.columns[0]).toMatchObject({ name: "dia", type: "date" });
  });

  it("starts the week on the day of the workspace", () => {
    expect(run(grouped("dia", "week"), { weekStart: 7 }).rows).toEqual([
      ["2025-12-28", 7],
      ["2026-01-04", 24],
      ["2026-03-29", 64],
      [null, 32],
    ]);
  });

  it("reads an instant in the zone of the workspace, to the second", () => {
    expect(run(grouped("momento", "month")).rows).toEqual([
      ["2025-12-01", 3],
      ["2026-01-01", 28],
      ["2026-04-01", 64],
      [null, 32],
    ]);
    expect(run(grouped("momento", "month"), { timezone: "UTC" }).rows).toEqual([
      ["2025-12-01", 1],
      ["2026-01-01", 14],
      ["2026-02-01", 16],
      ["2026-04-01", 64],
      [null, 32],
    ]);
  });

  it("does not move a date without a time, nor a time without a zone", () => {
    const rows: Row[] = [["2026-01-31", "2026-01-31T23:59:59", "web", 1]];
    for (const timezone of ["Etc/GMT+12", "UTC", "Pacific/Kiritimati"]) {
      expect(run(grouped("dia", "month"), { timezone }, rows).rows).toEqual([["2026-01-01", 1]]);
      expect(run(grouped("momento", "day"), { timezone }, rows).rows).toEqual([["2026-01-31", 1]]);
    }
  });

  it.each<PeriodLevel>(["day", "week", "month", "quarter", "year"])(
    "gives nothing for no rows, by %s",
    (level) => {
      expect(run(grouped("dia", level), {}, []).rows).toEqual([]);
    },
  );

  it("groups a column with only nulls in one group", () => {
    const rows: Row[] = [
      [null, null, "web", 1],
      [null, null, "web", 2],
    ];
    expect(run(grouped("dia", "month"), {}, rows).rows).toEqual([[null, 3]]);
  });

  it("filters the column itself, before it is grouped", () => {
    const shape: PageShape = {
      ...grouped("dia", "month"),
      filters: [{ field: "dia", op: "gt", value: { kind: "value", value: "2025-12-28" } }],
    };
    expect(run(shape).rows).toEqual([
      ["2025-12-01", 2],
      ["2026-01-01", 28],
      ["2026-04-01", 64],
    ]);
  });

  it("keeps the column by itself in a second grouping", () => {
    const shape: PageShape = {
      groupBy: [{ field: "dia", level: "year" }, "canal"],
      measures: [SUM],
      sort: [
        { field: "dia", direction: "asc" },
        { field: "canal", direction: "asc" },
      ],
    };
    expect(run(shape).rows).toEqual([
      ["2025-01-01", "web", 3],
      ["2026-01-01", "tienda", 84],
      ["2026-01-01", "web", 8],
      [null, "web", 32],
    ]);
  });

  it.each(["canal", "monto"])("rejects a level on %s, which is not a date", (field) => {
    expect(reasonOf(() => run(grouped(field, "month")))).toBe("wrong_type");
  });
});

describe("a comparison of dates grouped by a level (ADR 0332)", () => {
  const PATH = "/widgets/0/data/compare";
  const range = { from: "2026-01-01", to: "2026-03-31" };
  const shape = grouped("dia", "month");
  const input: CompareInput = {
    request: { shape, slots: { value: ["total"] } },
    context: CONTEXT,
    datasetMeasures: new Set(["monto"]),
    path: PATH,
    rangeColumn: "dia",
  };
  const columns = [
    { name: "dia", type: "date" as const },
    { name: "monto", type: "integer" as const },
  ];
  const raw = (rows: Row[]) => ({ columns, rows, truncated: false });
  const current: Row[] = [
    ["2026-01-10", 10],
    ["2026-01-20", 20],
    ["2026-02-28", 5],
    ["2026-03-31", 7],
  ];
  const before: Row[] = [
    ["2025-01-05", 4],
    ["2025-01-25", 6],
    ["2025-02-28", 8],
    ["2025-03-01", 1],
  ];
  const plan = planShift({ kind: "shift", amount: 1, unit: "year" }, range);
  const brief = (result: ReturnType<typeof comparePeriod>) =>
    result.rows.map((row, i) => [
      result.current.rows[i]?.[0],
      row.comparedWith,
      row.values[0]?.value,
      row.values[0]?.comparison,
    ]);

  it("compares each month with the one of the year before, whatever days they have", () => {
    const result = comparePeriod(input, raw(current), raw(before), plan);
    expect(brief(result)).toEqual([
      ["2026-01-01", "2025-01-01", 30, 10],
      ["2026-02-01", "2025-02-01", 5, 8],
      ["2026-03-01", "2025-03-01", 7, 1],
    ]);
  });

  it("says a month of the other period that this one does not have", () => {
    const result = comparePeriod(input, raw(current.slice(0, 2)), raw(before), plan);
    expect(
      result.comparisonOnly.map((row) => [row.keys[0], row.currentDate, row.values[0]?.comparison]),
    ).toEqual([
      ["2026-02-01", "2026-02-01", 8],
      ["2026-03-01", "2026-03-01", 1],
    ]);
  });

  it("compares weeks by the days they are paired with, across the change of year", () => {
    // 52 weeks before, each day is the same weekday.
    const weeks = { from: "2025-12-29", to: "2026-01-11" };
    const shift = planShift({ kind: "shift", amount: 364, unit: "day" }, weeks);
    const result = comparePeriod(
      { ...input, request: { shape: grouped("dia", "week"), slots: { value: ["total"] } } },
      raw([
        ["2025-12-29", 1],
        ["2026-01-04", 2],
        ["2026-01-05", 4],
      ]),
      raw([
        ["2024-12-30", 8],
        ["2025-01-05", 16],
        ["2025-01-11", 32],
      ]),
      shift,
    );
    expect(brief(result)).toEqual([
      ["2025-12-29", "2024-12-30", 3, 24],
      ["2026-01-05", "2025-01-06", 4, 32],
    ]);
  });

  it("gives a formula the figure of the compared period", () => {
    const parsed = parseFormula("COMPARED([total])", {
      kind: "dataset",
      isMeasure: (name) => name === "total",
    });
    if (!parsed.ok) throw new Error(parsed.problem.reason);
    const result = comparePeriod(
      {
        ...input,
        request: {
          shape: {
            ...shape,
            calculated: [{ name: "antes", op: "formula", formula: parsed.formula }],
          },
          slots: { x: ["dia"], y: ["total", "antes"] },
        },
        context: {
          ...CONTEXT,
          formulas: {
            today: "2026-04-01",
            weekStart: 1,
            columns: { dia: { magnitude: null }, monto: { magnitude: null } },
            variables: {},
          },
        },
      },
      raw(current),
      raw(before),
      plan,
    );
    expect(result.current.rows).toEqual([
      ["2026-01-01", 30, 10],
      ["2026-02-01", 5, 8],
      ["2026-03-01", 7, 1],
    ]);
  });

  it("compares up to the same point of the period", () => {
    const sofar = planShift({ kind: "shift", amount: 1, unit: "year" }, range, "2026-02-15");
    const result = comparePeriod(
      input,
      raw([
        ["2026-01-10", 10],
        ["2026-02-10", 5],
      ]),
      raw([
        ["2025-01-05", 4],
        ["2025-02-14", 8],
      ]),
      sofar,
    );
    expect(brief(result)).toEqual([
      ["2026-01-01", "2025-01-01", 10, 4],
      ["2026-02-01", "2025-02-01", 5, 8],
    ]);
  });

  it("pairs the grouping column without its level when asking for the current period", () => {
    const request = pairedRequest(input.request);
    expect(request.shape?.groupBy).toEqual(shape.groupBy);
    expect(request.keep ?? []).not.toContainEqual({ field: "dia", level: "month" });
  });

  it("does not take a date the other period should not have brought", () => {
    const reason = reasonOf(() =>
      comparePeriod(input, raw(current), raw([["2024-12-31", 1], ...before]), plan),
    );
    expect(reason).toBe("date_dimension_outside_range");
  });
});

/**
 * The unit of the points (ADR 0330) says which one goes with which; the level only says how the
 * paired ones are added up. Without the unit, each day goes with its day (above).
 */
describe("a comparison by level of points that are stretches (ADR 0330 and 0332)", () => {
  const columns = [
    { name: "dia", type: "date" as const },
    { name: "monto", type: "integer" as const },
  ];
  const raw = (rows: Row[]) => ({ columns, rows, truncated: false });
  const compared = (
    level: PeriodLevel,
    plan: ReturnType<typeof planShift>,
    current: Row[],
    before: Row[],
  ) => {
    const input: CompareInput = {
      request: { shape: grouped("dia", level), slots: { value: ["total"] } },
      context: CONTEXT,
      datasetMeasures: new Set(["monto"]),
      path: "/widgets/0/data/compare",
      rangeColumn: "dia",
    };
    const result = comparePeriod(input, raw(current), raw(before), plan);
    return result.rows.map((row, i) => [
      result.current.rows[i]?.[0],
      row.comparedWith,
      result.current.rows[i]?.[1],
      row.values[0]?.comparison,
    ]);
  };
  const year = { kind: "shift", amount: 1, unit: "year" } as const;

  // The first week of the range began on Monday 29 December, three days before it: the one of the
  // year before began two days before, so those two are not comparable.
  const weekly = { from: "2026-01-01", to: "2026-01-19" };
  const weeks: Row[] = [
    ["2025-12-29", 1],
    ["2026-01-05", 2],
    ["2026-01-12", 4],
  ];
  const weeksBefore: Row[] = [
    ["2024-12-30", 8],
    ["2025-01-06", 16],
    ["2025-01-13", 32],
  ];

  it.each<PeriodLevel>(["day", "week"])("pairs whole weeks, grouped by %s", (level) => {
    const plan = planShift(year, weekly, weekly.to, "week");
    expect(compared(level, plan, weeks, weeksBefore)).toEqual([
      ["2025-12-29", null, 1, null],
      ["2026-01-05", "2025-01-06", 2, 16],
      ["2026-01-12", "2025-01-13", 4, 32],
    ]);
  });

  // A week belongs to the period of its first day, and each one brings the week it is paired with.
  // The date said is the first of the calendar that can be compared, with data that day or not.
  it.each<[PeriodLevel, string, string]>([
    ["month", "2025-12-01", "2026-01-01"],
    ["quarter", "2025-10-01", "2026-01-01"],
    ["year", "2025-01-01", "2026-01-01"],
  ])("adds up by %s the weeks that are paired", (level, alone, paired) => {
    const plan = planShift(year, weekly, weekly.to, "week");
    expect(compared(level, plan, weeks, weeksBefore)).toEqual([
      [alone, null, 1, null],
      [paired, "2025-01-02", 6, 48],
    ]);
  });

  it("adds up by month every week of whole ranges, with its own on the other side", () => {
    const range = { from: "2026-01-05", to: "2026-02-01" };
    const plan = planShift({ kind: "previous_period" }, range, range.to, "week");
    const current: Row[] = [
      ["2026-01-05", 1],
      ["2026-01-12", 2],
      ["2026-01-19", 4],
      ["2026-01-26", 8],
    ];
    const before: Row[] = [
      ["2025-12-08", 16],
      ["2025-12-15", 32],
      ["2025-12-22", 64],
      ["2025-12-29", 128],
    ];
    expect(compared("month", plan, current, before)).toEqual([
      ["2026-01-01", "2025-12-04", 15, 240],
    ]);
  });

  // Whoever builds the page decides whether to compare it (ADR 0332): the weeks cut at the edges
  // count in their month, and bring nothing from the other side.
  it("compares a month that holds weeks with no pair", () => {
    const range = { from: "2026-01-15", to: "2026-02-01" };
    const plan = planShift(year, range, range.to, "week");
    const current: Row[] = [
      ["2026-01-12", 1],
      ["2026-01-19", 2],
      ["2026-01-26", 4],
    ];
    const before: Row[] = [
      ["2025-01-13", 8],
      ["2025-01-20", 16],
      ["2025-01-27", 32],
    ];
    expect(compared("week", plan, current, before)).toEqual([
      ["2026-01-12", null, 1, null],
      ["2026-01-19", "2025-01-20", 2, 16],
      ["2026-01-26", null, 4, null],
    ]);
    expect(compared("month", plan, current, before)).toEqual([["2026-01-01", "2025-01-16", 7, 16]]);
  });

  // The quarter of the range begins with a month that began before it.
  const monthly = { from: "2026-01-15", to: "2026-03-31" };
  const months: Row[] = [
    ["2026-01-01", 1],
    ["2026-02-01", 2],
    ["2026-03-01", 4],
  ];
  const monthsBefore: Row[] = [
    ["2025-01-01", 8],
    ["2025-02-01", 16],
    ["2025-03-01", 32],
  ];

  it("takes the month that began before the range, on both sides", () => {
    const plan = planShift(year, monthly, monthly.to, "month");
    expect(compared("month", plan, months, monthsBefore)).toEqual([
      ["2026-01-01", "2025-01-01", 1, 8],
      ["2026-02-01", "2025-02-01", 2, 16],
      ["2026-03-01", "2025-03-01", 4, 32],
    ]);
    expect(compared("quarter", plan, months, monthsBefore)).toEqual([
      ["2026-01-01", "2025-01-01", 7, 56],
    ]);
  });

  // A calendar of one's own pairs the days of the range and no more: the month begun before it has
  // no pair, and by quarter it counts on this side only.
  it("compares a quarter with a month begun before the range that nothing pairs", () => {
    const pairs = new Map(
      daysBetween(monthly.from, monthly.to).map((day) => [day, addDays(day, -365)]),
    );
    const other = { from: "2025-01-15", to: "2025-03-31" };
    const plan = planCalendar(
      { range: other, pairs, contiguous: true },
      monthly,
      monthly.to,
      "month",
    );
    expect(compared("month", plan, months, monthsBefore.slice(1))).toEqual([
      ["2026-01-01", null, 1, null],
      ["2026-02-01", "2025-02-01", 2, 16],
      ["2026-03-01", "2025-03-01", 4, 32],
    ]);
    expect(compared("quarter", plan, months, monthsBefore.slice(1))).toEqual([
      ["2026-01-01", "2025-01-15", 7, 48],
    ]);
  });

  it("says that a shift by days does not keep the months, grouped or not", () => {
    const plan = planShift(
      { kind: "shift", amount: 90, unit: "day" },
      monthly,
      monthly.to,
      "month",
    );
    expect(reasonOf(() => compared("quarter", plan, months, monthsBefore))).toBe(
      "date_stretches_not_aligned",
    );
  });
});

describe("what is asked to the source for a level (ADR 0332)", () => {
  const columns = COLUMNS.map(({ name, type }) => ({ name, type }));

  /** Answers the first and last date with `range`, and then the groups. */
  async function asked(
    shape: PageShape,
    range: [CommonValue, CommonValue],
    groups: Row[],
    datetimeKinds: Record<string, DatetimeKind> = { momento: "instant" },
  ) {
    const queries: PushdownQuery[] = [];
    const request: ShapeRequest = { shape, slots: slotsOf(shape) };
    const prepared = await shapeInSource({
      columns,
      datetimeKinds,
      request,
      context: CONTEXT,
      run: async (query) => {
        queries.push(query);
        const isRange = query.select.kind === "groups" && query.select.keys.length === 0;
        return { rows: isRange ? [range] : groups, truncated: false };
      },
      shape: async (input, one) => shapeResult(input, one, CONTEXT),
    }).then(
      (found) => shapeResult(found.input, found.request, CONTEXT).rows,
      (error: unknown) =>
        isAppError(error) ? (error.details.cause ?? error.details.reason) : error,
    );
    const periods = queries.flatMap((query) =>
      query.select.kind === "groups" ? query.select.keys.map((key) => key.period) : [],
    );
    return { answer: prepared, queries, period: periods[0] };
  }

  it("writes the edges of each month between the first and last date", async () => {
    const found = await asked(
      grouped("dia", "month"),
      ["2025-12-28", "2026-02-02"],
      [["2025-12-01", 3]],
    );
    expect(found.queries).toHaveLength(2);
    expect(found.period).toEqual({
      from: "date",
      zone: "Etc/GMT+3",
      stretches: {
        edges: ["2025-12-01", "2026-01-01", "2026-02-01", "2026-03-01"],
        labels: ["2025-12-01", "2026-01-01", "2026-02-01"],
        outside: "0001-01-01",
      },
    });
    expect(found.answer).toEqual([["2025-12-01", 3]]);
  });

  it("asks for nothing more to group a date by day", async () => {
    const found = await asked(grouped("dia", "day"), ["", ""], [["2026-01-01", 4]]);
    expect(found.queries).toHaveLength(1);
    expect(found.period).toBeUndefined();
  });

  it("answers nothing if a date arrives after its range was asked for", async () => {
    const found = await asked(
      grouped("dia", "month"),
      ["2026-01-01", "2026-01-31"],
      [["0001-01-01", 3]],
    );
    expect(found.answer).toBe("source_changed");
  });

  it("does not write more periods than a model would", async () => {
    const found = await asked(grouped("dia", "week"), ["0001-01-01", "2026-01-31"], []);
    expect(found.answer).toBe("date_span_too_long");
    expect(found.queries).toHaveLength(1);
  });

  it("gives no rows for a source without them", async () => {
    const found = await asked(
      grouped("dia", "month"),
      [null as unknown as CommonValue, null as unknown as CommonValue],
      [],
    );
    expect(found.answer).toEqual([]);
  });
});

/** Reads the `CASE` the tree writes: what it gives for `x`, and how deep it nests. */
function evaluate(written: string): { at: (x: number) => string; depth: number } {
  const tokens = written.split(" ").filter((token) => token !== "");
  let position = 0;
  let deepest = 0;
  type Node = (x: number) => string;
  const node = (depth: number): Node => {
    const token = tokens[position++];
    if (token !== "CASE") return () => String(token);
    deepest = Math.max(deepest, depth + 1);
    const whens: [number, Node][] = [];
    while (tokens[position] === "WHEN") {
      // WHEN x < bound THEN node
      const bound = Number(tokens[position + 3]);
      position += 5;
      whens.push([bound, node(depth + 1)]);
    }
    position += 1;
    const last = node(depth + 1);
    position += 1;
    return (x) => (whens.find(([bound]) => x < bound)?.[1] ?? last)(x);
  };
  const root = node(0);
  return { at: root, depth: deepest };
}

describe("the CASE of the periods", () => {
  /** Stretch `i` goes from `10 * i` up to `10 * (i + 1)`. */
  const tree = (count: number) =>
    labelTree(
      "x",
      Array.from({ length: count - 1 }, (_, i) => String(10 * (i + 1))),
      Array.from({ length: count }, (_, i) => `L${i}`),
    );

  it("is the same as before up to 256 periods", () => {
    expect(tree(3)).toBe("CASE WHEN x < 10 THEN L0 ELSE CASE WHEN x < 20 THEN L1 ELSE L2 END END");
    expect(evaluate(tree(256)).depth).toBe(8);
  });

  // SQL Server does not nest more than ten, and what goes around it adds up to two.
  it.each([257, 513, 1000, 6561, 6562, 40_000])("nests at most eight with %i", (count) => {
    const read = evaluate(tree(count));
    expect(read.depth).toBeLessThanOrEqual(8);
    for (let i = 0; i < count; i += Math.max(1, Math.floor(count / 200))) {
      expect(read.at(10 * i)).toBe(`L${i}`);
      expect(read.at(10 * i + 9)).toBe(`L${i}`);
    }
    expect(read.at(10 * count - 1)).toBe(`L${count - 1}`);
  });
});
