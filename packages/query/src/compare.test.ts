/**
 * The alignment of two results with the real shape engine. The sales and stores are made up, the
 * zones are test data and the figures are calculated by hand.
 */
import type { CommonType, Row } from "@mixto/connectors";
import { isAppError, type PageShape } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import {
  type ComparedResult,
  type CompareInput,
  compareMeasure,
  comparePeriod,
  type PeriodPlan,
  pairedRequest,
  planCalendar,
  planShift,
  sameUpTo,
} from "./compare";
import { checkCalendar } from "./compare-dates";
import { type ComparedValue, compareValues } from "./compare-variation";
import { addDays, type DateRange, dayNumber } from "./dates";
import { type ShapeRequest, shapeResult } from "./shape";

const PATH = "/widgets/0/data/compare";
/** It springs forward at 02:00. */
const NORTH = "Europe/Madrid";
/** It springs forward at midnight. */
const SOUTH = "America/Santiago";

const raw = (columns: [string, CommonType][], rows: Row[], truncated = false) => ({
  columns: columns.map(([name, type]) => ({ name, type })),
  rows,
  truncated,
});
const sales = (rows: Row[]) =>
  raw(
    [
      ["fecha", "date"],
      ["tienda", "text"],
      ["venta", "decimal"],
    ],
    rows,
  );

const SUM = { name: "venta_total", agg: "sum", field: "venta" } as const;
const daily: PageShape = {
  groupBy: ["fecha"],
  measures: [SUM],
  sort: [{ field: "fecha", direction: "asc" }],
};
const total: PageShape = { measures: [SUM] };

const input = (
  shape: PageShape | undefined,
  over: Partial<CompareInput> & { slots?: ShapeRequest["slots"]; timezone?: string } = {},
): CompareInput => ({
  request: {
    ...(shape === undefined ? {} : { shape }),
    slots: over.slots ?? { value: ["venta_total"] },
  },
  context: { timezone: over.timezone ?? NORTH, locale: "es", variables: {}, ...over.context },
  datasetMeasures: new Set(["venta"]),
  path: PATH,
  // The range of these tests filters by `fecha`, except where the test says otherwise.
  rangeColumn: over.rangeColumn === undefined ? "fecha" : over.rangeColumn,
  ...(over.datasetMeasures === undefined ? {} : { datasetMeasures: over.datasetMeasures }),
});

const span = (from: string, to: string): DateRange => ({ from, to });
const monthBefore = (range: DateRange) =>
  planShift({ kind: "shift", amount: 1, unit: "month" }, range);
const yearBefore = (range: DateRange, unit?: PeriodPlan["unit"]) =>
  planShift({ kind: "shift", amount: 1, unit: "year" }, range, range.to, unit);
const daysBefore = (amount: number, range: DateRange, unit?: PeriodPlan["unit"]) =>
  planShift({ kind: "shift", amount, unit: "day" }, range, range.to, unit);

/** `[value, comparison, ratio, state]` of the first measure. */
const brief = (v: ComparedValue | undefined) => [
  v?.value,
  v?.comparison,
  v?.variation.ratio,
  v?.variation.status,
];

/** One line per row: date, with which it was compared and the first measure. */
const series = (result: ComparedResult) =>
  result.rows.map((row, i) => [
    result.current.rows[i]?.[0],
    row.comparedWith,
    ...brief(row.values[0]),
  ]);

const loose = (result: ComparedResult) =>
  result.comparisonOnly.map((row) => [row.keys[0], row.currentDate, ...brief(row.values[0])]);

const failure = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    if (!isAppError(error)) throw error;
    const problems = error.details.problems as { reason: string }[] | undefined;
    return problems?.[0]?.reason ?? error.details.reason;
  }
  return "no error";
};

describe("una serie por día", () => {
  it("a third Monday cannot change the previous two daily comparisons", () => {
    const plan = yearBefore(span("2026-03-01", "2026-03-31"));
    for (const count of [0, 1, 2, 3]) {
      const dates = ["09", "16", "23"].slice(0, count);
      const result = comparePeriod(
        input(daily),
        sales(dates.map((day) => [`2026-03-${day}`, "a", "100"])),
        sales(dates.map((day) => [`2025-03-${Number(day) + 1}`, "a", "50"])),
        plan,
      );
      expect(series(result)).toEqual(
        dates.map((day) => [
          `2026-03-${day}`,
          `2025-03-${day}`,
          "100",
          null,
          null,
          "no_comparison",
        ]),
      );
    }
  });

  it("fines de marzo contra febrero: 29 a 31 no tienen pareja y no repiten el 28", () => {
    const range = span("2031-03-27", "2031-03-31");
    const result = comparePeriod(
      input(daily),
      sales([
        ["2031-03-27", "a", "10"],
        ["2031-03-28", "a", "30"],
        ["2031-03-29", "a", "5"],
        ["2031-03-31", "a", "7"],
      ]),
      sales([
        ["2031-02-27", "a", "8"],
        ["2031-02-28", "a", "20"],
      ]),
      monthBefore(range),
    );
    expect(series(result)).toEqual([
      ["2031-03-27", "2031-02-27", "10", "8", 0.25, "ok"],
      ["2031-03-28", "2031-02-28", "30", "20", 0.5, "ok"],
      ["2031-03-29", null, "5", null, null, "no_counterpart"],
      ["2031-03-31", null, "7", null, null, "no_counterpart"],
    ]);
    expect(result.comparisonOnly).toEqual([]);
    expect(result.dateDimension).toBe("fecha");
  });

  it("el 29 de febrero contra un año sin él", () => {
    const result = comparePeriod(
      input(daily),
      sales([
        ["2032-02-28", "a", "10"],
        ["2032-02-29", "a", "11"],
        ["2032-03-01", "a", "12"],
      ]),
      sales([
        ["2031-02-28", "a", "10"],
        ["2031-03-01", "a", "6"],
      ]),
      yearBefore(span("2032-02-28", "2032-03-01")),
    );
    expect(series(result)).toEqual([
      ["2032-02-28", "2031-02-28", "10", "10", 0, "ok"],
      ["2032-02-29", null, "11", null, null, "no_counterpart"],
      ["2032-03-01", "2031-03-01", "12", "6", 1, "ok"],
    ]);
  });

  it("un hueco en cualquiera de las dos no corre a los demás días", () => {
    const result = comparePeriod(
      input(daily),
      // The 9th is missing.
      sales([
        ["2031-06-08", "a", "10"],
        ["2031-06-10", "a", "30"],
      ]),
      // The 1st is missing.
      sales([
        ["2031-06-02", "a", "20"],
        ["2031-06-03", "a", "15"],
      ]),
      daysBefore(7, span("2031-06-08", "2031-06-10")),
    );
    expect(series(result)).toEqual([
      ["2031-06-08", "2031-06-01", "10", null, null, "no_comparison"],
      ["2031-06-10", "2031-06-03", "30", "15", 1, "ok"],
    ]);
    expect(loose(result)).toEqual([["2031-06-02", "2031-06-09", null, "20", null, "no_value"]]);
  });

  it("una semana que cruza el año", () => {
    const result = comparePeriod(
      input(daily),
      sales([
        ["2030-12-31", "a", "4"],
        ["2031-01-01", "a", "9"],
      ]),
      sales([
        ["2030-12-24", "a", "2"],
        ["2030-12-25", "a", "12"],
      ]),
      planShift({ kind: "shift", amount: 1, unit: "week" }, span("2030-12-30", "2031-01-05")),
    );
    expect(series(result)).toEqual([
      ["2030-12-31", "2030-12-24", "4", "2", 1, "ok"],
      ["2031-01-01", "2030-12-25", "9", "12", -0.25, "ok"],
    ]);
  });

  it("el mes en curso contra el mes entero anterior: la serie llega hasta hoy y el resto de octubre queda a la vista", () => {
    const range = span("2031-11-01", "2031-11-30");
    const current = sales([["2031-11-01", "a", "50"]]);
    const previous = sales([
      ["2031-10-01", "a", "40"],
      ["2031-10-30", "a", "7"],
      ["2031-10-31", "a", "3"],
    ]);
    const plan = monthBefore(range);
    expect(plan.fetch).toEqual(span("2031-10-01", "2031-10-31"));
    // The total is the whole previous month, with its 31st day.
    const whole = comparePeriod(input(total), current, previous, plan);
    expect(brief(whole.rows[0]?.values[0])).toEqual(["50", "50", 0, "ok"]);
    const byDay = comparePeriod(input(daily), current, previous, plan);
    expect(loose(byDay)).toEqual([
      ["2031-10-30", "2031-11-30", null, "7", null, "no_value"],
      ["2031-10-31", null, null, "3", null, "no_value"],
    ]);
  });

  it("sin ninguna fecha con pareja no se pide nada y cada fila lo dice", () => {
    const plan = monthBefore(span("2031-03-31", "2031-03-31"));
    expect(plan.fetch).toBeNull();
    const result = comparePeriod(input(daily), sales([["2031-03-31", "a", "7"]]), null, plan);
    expect(series(result)).toEqual([["2031-03-31", null, "7", null, null, "no_counterpart"]]);
  });
});

describe("cambios de hora", () => {
  const hourly: PageShape = {
    groupBy: ["momento"],
    measures: [SUM],
    sort: [{ field: "momento", direction: "asc" }],
  };
  const events = (rows: Row[]) =>
    raw(
      [
        ["momento", "datetime"],
        ["venta", "integer"],
      ],
      rows,
    );
  const compareHours = (
    zone: string,
    day: string,
    back: number,
    now: Row[],
    then: Row[],
    unit?: PeriodPlan["unit"],
  ) =>
    comparePeriod(
      input(hourly, { timezone: zone, rangeColumn: "momento" }),
      events(now),
      events(then),
      daysBefore(back, span(day, day), unit),
    );
  const pairs = (result: ComparedResult) =>
    result.rows.map((row, i) => [
      result.current.rows[i]?.[0],
      row.values[0]?.comparison,
      row.values[0]?.variation.status,
    ]);

  it("el día que adelanta (norte): las 03:00 se comparan con las 03:00 y las 02:00 quedan sueltas", () => {
    // On March 30 the zone goes from 02:00 to 03:00. In UTC: +1 before, +2 after.
    const result = compareHours(
      NORTH,
      "2031-03-30",
      1,
      [
        ["2031-03-30T00:00:00Z", 10],
        ["2031-03-30T01:00:00Z", 30],
      ],
      [
        ["2031-03-29T00:00:00Z", 1],
        ["2031-03-29T01:00:00Z", 2],
        ["2031-03-29T02:00:00Z", 3],
      ],
    );
    expect(pairs(result)).toEqual([
      ["2031-03-30T00:00:00Z", 1, "ok"],
      ["2031-03-30T01:00:00Z", 3, "ok"],
    ]);
    expect(result.comparisonOnly.map((r) => [r.keys[0], r.values[0]?.comparison])).toEqual([
      ["2031-03-29T01:00:00Z", 2],
    ]);
    expect(result.complete).toBe(false);
  });

  it("el día que atrasa (norte): la segunda vuelta de las 02:00 no tiene pareja", () => {
    const result = compareHours(
      NORTH,
      "2031-10-26",
      1,
      [
        ["2031-10-26T00:00:00Z", 10],
        ["2031-10-26T01:00:00Z", 20],
        ["2031-10-26T02:00:00Z", 30],
      ],
      [
        ["2031-10-25T00:00:00Z", 5],
        ["2031-10-25T01:00:00Z", 6],
      ],
    );
    // First 02:00 with 02:00; the second does not exist the day before: it is not missing data; 03:00
    // with 03:00 (01:00Z of the eve).
    expect(pairs(result)).toEqual([
      ["2031-10-26T00:00:00Z", 5, "ok"],
      ["2031-10-26T01:00:00Z", null, "no_counterpart"],
      ["2031-10-26T02:00:00Z", 6, "ok"],
    ]);
  });

  it("días que son instantes, en una zona que adelanta a la medianoche (sur)", () => {
    // September 7 starts at 01:00 local (04:00Z); the others, at 00:00.
    const result = compareHours(
      SOUTH,
      "2031-09-07",
      7,
      [["2031-09-07T04:00:00Z", 8]],
      [["2031-08-31T04:00:00Z", 4]],
      "day",
    );
    expect(pairs(result)).toEqual([["2031-09-07T04:00:00Z", 4, "ok"]]);
    expect(result.comparisonOnly).toEqual([]);
    expect(result.complete).toBe(true);
  });

  it("an undeclared instant always keeps its local time, even if it is the only one", () => {
    const start: Row = ["2031-09-07T04:00:00Z", 8];
    for (const now of [[start], [start, ["2031-09-07T05:00:00Z", 9]]]) {
      const result = compareHours(SOUTH, "2031-09-07", 7, now, [["2031-08-31T04:00:00Z", 4]]);
      expect(pairs(result)[0]).toEqual([start[0], null, "no_comparison"]);
    }
  });

  it("una serie por hora no se junta por día aunque tenga su medianoche", () => {
    const result = compareHours(
      SOUTH,
      "2031-06-10",
      1,
      [
        ["2031-06-10T04:00:00Z", 8],
        ["2031-06-10T05:00:00Z", 9],
      ],
      [
        ["2031-06-09T05:00:00Z", 3],
        ["2031-06-09T04:00:00Z", 2],
      ],
    );
    expect(pairs(result).map((p) => p[1])).toEqual([2, 3]);
  });

  it("una hora sin datos sigue siendo un hueco, también el día en que cambia la hora", () => {
    // The day before has both: 02:00 with no sales is missing data, not a time that does not exist.
    const result = compareHours(
      NORTH,
      "2031-10-26",
      1,
      [["2031-10-26T00:00:00Z", 20]],
      [["2031-10-25T01:00:00Z", 6]],
    );
    expect(pairs(result)).toEqual([["2031-10-26T00:00:00Z", null, "no_comparison"]]);
    const twice = compareHours(
      NORTH,
      "2031-10-27",
      1,
      [["2031-10-27T01:00:00Z", 20]],
      [["2031-10-26T00:00:00Z", 6]],
    );
    // 02:00 of the 27th goes with the first 02:00, which is the one with sales.
    expect(pairs(twice)).toEqual([["2031-10-27T01:00:00Z", 6, "ok"]]);
  });

  it("la hora que el otro día se saltó no tiene pareja", () => {
    const result = compareHours(
      NORTH,
      "2031-03-31",
      1,
      [
        ["2031-03-31T00:00:00Z", 20],
        ["2031-03-31T01:00:00Z", 30],
      ],
      [["2031-03-30T01:00:00Z", 6]],
    );
    // On the 30th the clock goes from 02:00 to 03:00: there was no 02:00.
    expect(pairs(result)).toEqual([
      ["2031-03-31T00:00:00Z", null, "no_counterpart"],
      ["2031-03-31T01:00:00Z", 6, "ok"],
    ]);
  });

  it("horas de reloj sin zona: no pasan por la zona del espacio", () => {
    const result = compareHours(
      "Mar/Inventado",
      "2031-03-30",
      1,
      [["2031-03-30T02:00:00", 4]],
      [["2031-03-29T02:00:00", 2]],
    );
    expect(pairs(result)).toEqual([["2031-03-30T02:00:00", 2, "ok"]]);
  });
});

describe("una serie por semana o por mes", () => {
  const monday = (date: string) => addDays(date, -((dayNumber(date) + 3) % 7));
  const firstOfMonth = (date: string) => `${date.slice(0, 7)}-01`;
  const DAYS = 90_000;
  /** What a source that cuts by stretches answers: each day sells its own number. */
  const cutBy = (
    start: (date: string) => string,
    range: DateRange,
    sells = (_: string) => true,
  ) => {
    const sums = new Map<string, number>();
    for (let day = dayNumber(range.from); day <= dayNumber(range.to); day += 1) {
      const date = addDays("1970-01-01", day);
      if (!sells(date)) continue;
      sums.set(start(date), (sums.get(start(date)) ?? 0) + (DAYS - day));
    }
    return sales([...sums].map(([date, sum]) => [date, "a", String(sum)]));
  };
  const compareStretches = (
    start: (date: string) => string,
    range: DateRange,
    plan: PeriodPlan,
    sells?: (date: string) => boolean,
  ) =>
    comparePeriod(
      input(daily),
      cutBy(start, range, sells),
      plan.fetch === null ? null : cutBy(start, plan.fetch, sells),
      plan,
    );

  it.each([
    ["2020-12-28", "2019-12-30"], // ISO week 53
    ["2026-03-08", "2025-03-09"], // Sunday
    ["2024-02-29", "2023-03-02"], // Thursday
  ])("a single week starting %s aligns with or without rows on the other side", (now, then) => {
    const plan = yearBefore(span(addDays(now, -14), addDays(now, 14)), "week");
    const one = sales([[now, "a", "100"]]);
    const zero = sales([[then, "a", "0"]]);
    expect(series(comparePeriod(input(daily), one, zero, plan))).toEqual([
      [now, then, "100", "0", null, "zero_base"],
    ]);
    expect(series(comparePeriod(input(daily), one, sales([]), plan))).toEqual([
      [now, then, "100", null, null, "no_comparison"],
    ]);
    expect(loose(comparePeriod(input(daily), sales([]), zero, plan))[0]?.slice(0, 2)).toEqual([
      then,
      now,
    ]);
  });

  it("a partial week is paired only when both sides cover the same weekdays", () => {
    const range = span("2026-03-01", "2026-03-31");
    const plan = planShift({ kind: "shift", amount: 1, unit: "year" }, range, "2026-03-19", "week");
    expect(plan.fetch?.to).toBe("2025-03-19");
    expect(plan.pairOf("2026-03-09")).toBe("2025-03-10");
    expect(plan.pairOf("2026-03-16")).toBeNull();
    expect(plan.pairOf("2026-03-23")).toBeNull();
  });

  it("sparse daily groups keep exact dates across ordering, nulls and a limit", () => {
    const plan = yearBefore(span("2026-03-01", "2026-03-31"), "day");
    const many = Array.from(
      { length: 3000 },
      (_, i): Row => [
        ["2026-03-09", "2026-03-16", "2026-03-23"][i % 3] ?? null,
        "a",
        i % 3 === 0 ? null : "1",
      ],
    );
    const prior = sales([
      ["2025-03-10", "a", "50"],
      ["2025-03-17", "a", "50"],
      ["2025-03-24", "a", "50"],
    ]);
    const run = (rows: Row[], count: number) =>
      series(
        comparePeriod(input({ ...daily, limit: { count, rest: false } }), sales(rows), prior, plan),
      );
    const all = run(many, 3);
    expect(all.map((row) => row[1])).toEqual(["2025-03-09", "2025-03-16", "2025-03-23"]);
    expect(run(many.reverse(), 2)).toEqual(all.slice(0, 2));
  });

  it("contra el año anterior, cada semana entera se compara con la de 52 semanas antes", () => {
    const range = span("2026-03-01", "2026-03-31");
    const result = compareStretches(monday, range, yearBefore(range, "week"));
    const rows = result.rows.map((row, i) => [
      result.current.rows[i]?.[0],
      row.comparedWith,
      row.values[0]?.variation.status,
    ]);
    expect(rows).toEqual([
      // 1 March 2026 is a Sunday; in 2025, that week brings Saturday and Sunday.
      ["2026-02-23", null, "no_counterpart"],
      ["2026-03-02", "2025-03-03", "ok"],
      ["2026-03-09", "2025-03-10", "ok"],
      ["2026-03-16", "2025-03-17", "ok"],
      ["2026-03-23", "2025-03-24", "ok"],
      // Monday and Tuesday, against a Monday alone.
      ["2026-03-30", null, "no_counterpart"],
    ]);
    // 3 to 9 March 2025, day by day.
    const first = dayNumber("2025-03-03");
    expect(Number(result.rows[1]?.values[0]?.comparison)).toBe(7 * (DAYS - first) - 21);
  });

  it("en un año fiscal, con un 29 de febrero en medio y restos de meses, ninguna semana se repite ni mezcla días", () => {
    const units = [
      { kind: "shift", amount: 1, unit: "year" },
      { kind: "shift", amount: 3, unit: "year" },
      { kind: "shift", amount: 1, unit: "month" },
      { kind: "shift", amount: 7, unit: "month" },
      { kind: "shift", amount: 30, unit: "day" },
      { kind: "previous_period" },
    ] as const;
    for (const from of ["2023-07-01", "2024-02-29", "2027-07-01", "2028-01-31", "2030-12-30"]) {
      for (const length of [45, 91, 366]) {
        for (const rule of units) {
          const range = span(from, addDays(from, length - 1));
          const plan = planShift(rule, range, range.to, "week");
          const result = compareStretches(monday, range, plan);
          const used = result.rows.flatMap((row) => row.comparedWith ?? []);
          expect(new Set(used).size).toBe(used.length);
          // Every whole week of the range that is whole in the other period has its figure.
          expect(used.length).toBeGreaterThanOrEqual(Math.floor(length / 7) - 2);
          for (const row of result.rows) {
            if (row.comparedWith === null) continue;
            const inside = [0, 1, 2, 3, 4, 5, 6]
              .map((offset) => dayNumber(row.comparedWith ?? "") + offset)
              .filter(
                (day) =>
                  day >= dayNumber(plan.fetch?.from ?? "") &&
                  day <= dayNumber(plan.fetch?.to ?? ""),
              );
            const expected = inside.reduce((sum, day) => sum + (DAYS - day), 0);
            expect(Number(row.values[0]?.comparison)).toBe(expected);
          }
        }
      }
    }
  });

  it("una fórmula con COMPARED lee la misma semana que la comparación de siempre", () => {
    const range = span("2026-03-01", "2026-03-31");
    const plan = yearBefore(range, "week");
    const parsed = parseFormula("COMPARED([venta_total])", {
      kind: "dataset",
      isMeasure: (one) => one === "venta_total",
    });
    if (!parsed.ok) throw new Error(parsed.problem.reason);
    const shape: PageShape = {
      ...daily,
      calculated: [{ name: "antes", op: "formula", formula: parsed.formula }],
    };
    const context = {
      timezone: NORTH,
      locale: "es",
      variables: {},
      formulas: {
        today: "2026-03-31",
        weekStart: 1,
        columns: {
          fecha: { magnitude: null },
          tienda: { magnitude: null },
          venta: { magnitude: null },
        },
        variables: {},
      },
    } as const;
    const result = comparePeriod(
      input(shape, { context, slots: { value: ["venta_total", "antes"] } }),
      cutBy(monday, range),
      cutBy(monday, plan.fetch ?? range),
      plan,
    );
    const at = result.current.columns.findIndex((column) => column.name === "antes");
    const read = result.current.rows.map((row) => (row[at] === null ? null : Number(row[at])));
    const usual = result.rows.map((row) => {
      const value = row.values[0]?.comparison ?? null;
      return value === null ? null : Number(value);
    });
    expect(read).toEqual(usual);
    expect(usual.filter((value) => value !== null)).toHaveLength(4);
  });

  it("una serie por día no pasa por semanal: el lunes no se compara con el lunes más cercano", () => {
    const range = span("2026-03-02", "2026-03-15");
    const result = compareStretches((date) => date, range, yearBefore(range));
    expect(result.rows.map((row) => row.comparedWith)).toEqual(
      Array.from({ length: 14 }, (_, day) => addDays("2025-03-02", day)),
    );
    // Two loose Mondays are not a series of weeks either.
    const loose = (date: string) =>
      date === "2026-03-02" || date === "2026-03-09" || date === "2025-03-03";
    const few = compareStretches((date) => date, range, yearBefore(range), loose);
    expect(few.rows.map((row) => row.values[0]?.variation.status)).toEqual([
      "no_comparison",
      "no_comparison",
    ]);
  });

  it("semanas contra tantas semanas antes siguen con su fecha", () => {
    const range = span("2026-03-04", "2026-03-31");
    const result = compareStretches(monday, range, daysBefore(28, range, "week"));
    expect(result.rows.map((row) => row.comparedWith)).toEqual([
      "2026-02-02",
      "2026-02-09",
      "2026-02-16",
      "2026-02-23",
      "2026-03-02",
    ]);
  });

  it("meses contra tantos días antes no calzan nunca: se dice, en vez de una serie sin datos", () => {
    const range = span("2026-01-15", "2026-03-20");
    expect(
      failure(() =>
        compareStretches(
          firstOfMonth,
          range,
          planShift({ kind: "previous_period" }, range, range.to, "month"),
        ),
      ),
    ).toBe("date_stretches_not_aligned");
    // Against the year before, each month has its own.
    expect(
      compareStretches(firstOfMonth, range, yearBefore(range, "month")).rows.map(
        (row) => row.comparedWith,
      ),
    ).toEqual(["2025-01-01", "2025-02-01", "2025-03-01"]);
  });

  it("sin filas en uno de los dos períodos no hay nada que calzar", () => {
    const range = span("2026-03-01", "2026-03-31");
    const plan = yearBefore(range, "week");
    const none = comparePeriod(input(daily), sales([]), cutBy(monday, plan.fetch ?? range), plan);
    expect(none.rows).toEqual([]);
    const before = comparePeriod(input(daily), cutBy(monday, range), sales([]), plan);
    expect(new Set(before.rows.map((row) => row.values[0]?.comparison))).toEqual(new Set([null]));
  });
});

describe("hasta el mismo punto del período (ADR 0312)", () => {
  const month = { kind: "shift", amount: 1, unit: "month" } as const;
  const year = { kind: "shift", amount: 1, unit: "year" } as const;

  it.each([
    // The rule is that of the whole range: March goes against February, not against the 12 days before.
    [
      "el mes en curso",
      { kind: "previous_period" },
      "2031-03-01",
      "2031-03-31",
      "2031-03-12",
      "2031-02-01",
      "2031-02-12",
    ],
    [
      "un día que el otro mes no tiene",
      month,
      "2031-03-01",
      "2031-03-31",
      "2031-03-30",
      "2031-02-01",
      "2031-02-28",
    ],
    [
      "28 de febrero, a mitad del trimestre",
      { kind: "shift", amount: 3, unit: "month" },
      "2031-01-01",
      "2031-03-31",
      "2031-02-28",
      "2030-10-01",
      "2030-11-28",
    ],
    ["un año fiscal", year, "2030-07-01", "2031-06-30", "2031-01-15", "2029-07-01", "2030-01-15"],
    [
      "29 de febrero contra un año sin él",
      year,
      "2032-01-01",
      "2032-12-31",
      "2032-02-29",
      "2031-01-01",
      "2031-02-28",
    ],
    [
      "28 de febrero contra un año que tiene 29",
      year,
      "2033-01-01",
      "2033-12-31",
      "2033-02-28",
      "2032-01-01",
      "2032-02-28",
    ],
    ["el primer día", month, "2031-03-01", "2031-03-31", "2031-03-01", "2031-02-01", "2031-02-01"],
    // The last day is already the whole period.
    ["el último día", month, "2031-03-01", "2031-03-31", "2031-03-31", "2031-02-01", "2031-02-28"],
    [
      "un período ya terminado",
      month,
      "2031-03-01",
      "2031-03-31",
      "2031-05-10",
      "2031-02-01",
      "2031-02-28",
    ],
  ] as const)("%s", (_, rule, from, to, today, wantedFrom, wantedTo) => {
    const plan = planShift(rule, span(from, to), today);
    expect(plan.fetch).toEqual(span(wantedFrom, wantedTo));
    expect(plan.current).toEqual(span(from, to));
  });

  it("un período que no ha empezado no tiene con qué compararse", () => {
    const plan = planShift(month, span("2031-03-01", "2031-03-31"), "2031-02-20");
    expect(plan.fetch).toBeNull();
    expect(plan.pairOf("2031-03-01")).toBeNull();
  });

  it("los días que faltan no tienen pareja, y ningún día de más entra al total", () => {
    const plan = planShift(month, span("2031-03-01", "2031-03-31"), "2031-03-02");
    const current = sales([
      ["2031-03-01", "a", "10"],
      ["2031-03-02", "a", "20"],
      ["2031-03-03", "a", null],
    ]);
    const other = sales([
      ["2031-02-01", "a", "5"],
      ["2031-02-02", "a", "10"],
    ]);
    expect(series(comparePeriod(input(daily), current, other, plan))).toEqual([
      ["2031-03-01", "2031-02-01", "10", "5", 1, "ok"],
      ["2031-03-02", "2031-02-02", "20", "10", 1, "ok"],
      ["2031-03-03", null, null, null, null, "no_counterpart"],
    ]);
  });

  describe("la cifra actual no puede contar lo que viene después de hoy", () => {
    /** What the query brings with its range cut at today. */
    const upToday = (rows: Row[]) => rows.filter(([date]) => String(date) <= "2031-03-02");
    const same = (shape: PageShape, rows: Row[], cut = upToday(rows)) => {
      const timezone = NORTH;
      const value = (shape.measures ?? []).map((measure) => measure.name);
      const asked = pairedRequest(input(shape, { slots: { value } }).request);
      const context = { timezone, locale: "es", variables: {} };
      return sameUpTo(
        asked,
        shapeResult(sales(rows), asked, context),
        shapeResult(sales(cut), asked, context),
        {
          datasetMeasures: new Set(["venta"]),
          rangeColumn: "fecha",
          until: "2031-03-02",
          timezone,
        },
      );
    };
    const past: Row[] = [
      ["2031-03-01", "a", "10.10"],
      ["2031-03-02", "b", "20"],
    ];
    const byStore: PageShape = { groupBy: ["tienda"], measures: [SUM] };

    it("sin filas futuras, o con filas futuras que no suman nada, es la misma", () => {
      expect(same(total, past)).toBe(true);
      expect(same(total, [])).toBe(true);
      expect(same(total, [...past, ["2031-03-09", "a", null]])).toBe(true);
      expect(same(byStore, [...past, ["2031-03-09", "a", "0"]])).toBe(true);
      // In a daily series, the days that have not arrived are seen apart.
      expect(same(daily, [...past, ["2031-03-09", "a", "30"]])).toBe(true);
    });

    it("con una venta futura no lo es: en el total, en su tienda ni en la participación", () => {
      const future: Row[] = [...past, ["2031-03-09", "a", "30"]];
      expect(same(total, future)).toBe(false);
      expect(same(byStore, future)).toBe(false);
      // A count sees the row even if it is worth nothing.
      expect(
        same({ measures: [SUM, { name: "filas", agg: "count_rows" }] }, [
          ...past,
          ["2031-03-09", "a", null],
        ]),
      ).toBe(false);
      // A store that only sells later on is one more group.
      expect(same(byStore, [...past, ["2031-03-09", "c", null]])).toBe(false);
    });

    it("los grupos en otro orden son la misma cifra", () => {
      expect(same(byStore, past, [...past].reverse())).toBe(true);
    });

    it("con coma flotante, sumar en otro orden no es otra cifra; una venta chica sí", () => {
      const floats = (rows: Row[]) =>
        shapeResult(
          raw(
            [
              ["fecha", "date"],
              ["tienda", "text"],
              ["venta", "float"],
            ],
            rows,
          ),
          input(total).request,
          { timezone: NORTH, locale: "es", variables: {} },
        );
      const check = (whole: Row[], cut: Row[]) =>
        sameUpTo(input(total).request, floats(whole), floats(cut), {
          datasetMeasures: new Set(["venta"]),
          rangeColumn: "fecha",
          until: "2031-03-02",
          timezone: NORTH,
        });
      const rows: Row[] = [0.1, 0.2, 0.3].map((value) => ["2031-03-01", "a", value]);
      expect(0.1 + 0.2 + 0.3).not.toBe(0.3 + 0.2 + 0.1);
      expect(check(rows, [...rows].reverse())).toBe(true);
      expect(check([...rows, ["2031-03-09", "a", 0.0001]], rows)).toBe(false);
    });
  });
});

describe("tablas y totales", () => {
  const byStore: PageShape = {
    groupBy: ["tienda"],
    measures: [SUM],
    sort: [{ field: "venta_total", direction: "desc" }],
  };
  const march = span("2031-03-01", "2031-03-31");

  it("sin fecha, las filas se emparejan por sus dimensiones", () => {
    const result = comparePeriod(
      input(byStore, { slots: { x: ["tienda"], y: ["venta_total"] } }),
      sales([
        ["2031-03-02", "norte", "30"],
        ["2031-03-03", "nueva", "10"],
      ]),
      sales([
        ["2031-02-02", "cerrada", "99"],
        ["2031-02-03", "norte", "20"],
      ]),
      monthBefore(march),
    );
    expect(result.rows.map((r) => brief(r.values[0]))).toEqual([
      ["30", "20", 0.5, "ok"],
      ["10", null, null, "no_comparison"],
    ]);
    expect(loose(result)).toEqual([["cerrada", null, null, "99", null, "no_value"]]);
  });

  it("las dimensiones viajan aunque ninguna ranura las use", () => {
    const result = comparePeriod(
      input(byStore),
      sales([["2031-03-02", "norte", "30"]]),
      sales([["2031-02-03", "sur", "20"]]),
      monthBefore(march),
    );
    expect(result.rows.map((r) => r.values[0]?.variation.status)).toEqual(["no_comparison"]);
    expect(result.current.columns.map((c) => c.name)).toEqual(["tienda", "venta_total"]);
  });

  it("el resto se compara con lo que quedó fuera de los mismos grupos, y su participación no se inventa", () => {
    const shape: PageShape = {
      ...byStore,
      calculated: [{ name: "parte", op: "share", field: "venta_total" }],
      limit: { count: 1, rest: true },
    };
    const result = comparePeriod(
      input(shape, { slots: { x: ["tienda"], y: ["venta_total", "parte"] } }),
      sales([
        ["2031-03-02", "a", "100"],
        ["2031-03-02", "b", "40"],
        ["2031-03-02", "c", "10"],
      ]),
      // In the previous period b ruled: that does not make it enter first place.
      sales([
        ["2031-02-02", "a", "60"],
        ["2031-02-02", "b", "300"],
        ["2031-02-02", "c", "20"],
        ["2031-02-02", "d", "5"],
      ]),
      monthBefore(march),
    );
    expect(result.current.restRow).toBe(1);
    expect(result.measures).toEqual(["venta_total", "parte"]);
    // Current rest: 40 + 10 = 50. Previous, everything except a: 300 + 20 + 5 = 325.
    expect(result.rows.map((r) => brief(r.values[0]))).toEqual([
      ["100", "60", 0.6666666666666666, "ok"],
      ["50", "325", -0.8461538461538461, "ok"],
    ]);
    expect(result.rows.map((r) => r.values[1]?.variation.status)).toEqual(["ok", "not_comparable"]);
    expect(result.rows[1]?.values[1]?.comparison).toBeNull();
    expect(result.comparisonOnly).toEqual([]);
  });

  it.each([
    ["solo con fórmulas", undefined],
    ["con una medida además", [SUM]],
  ])(
    "el resto de una fórmula se calcula desde lo que quedó fuera en cada período (%s)",
    (_, measures) => {
      const formula = (name: string, text: string) => {
        const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
        if (!parsed.ok) throw new Error(`${text}: ${parsed.problem.reason}`);
        return { name, op: "formula", formula: parsed.formula } as const;
      };
      const shape: PageShape = {
        groupBy: ["tienda"],
        ...(measures === undefined ? {} : { measures }),
        calculated: [
          formula("vendido", "SUM([venta])"),
          formula("por_venta", "SUM([venta]) / COUNTROWS()"),
          formula("parte", "SUM([venta]) / TOTAL(SUM([venta]))"),
        ],
        sort: [{ field: "vendido", direction: "desc" }],
        limit: { count: 1, rest: true },
      };
      const result = comparePeriod(
        input(shape, {
          slots: { x: ["tienda"], y: ["vendido", "por_venta", "parte"] },
          context: {
            timezone: NORTH,
            locale: "es",
            variables: {},
            formulas: {
              today: "2031-03-31",
              weekStart: 1,
              columns: { venta: { magnitude: null } },
              variables: {},
            },
          },
        }),
        sales([
          ["2031-03-02", "a", "100"],
          ["2031-03-02", "b", "40"],
          ["2031-03-02", "c", "10"],
        ]),
        sales([
          ["2031-02-02", "a", "60"],
          ["2031-02-02", "b", "300"],
          ["2031-02-02", "c", "20"],
          ["2031-02-02", "d", "10"],
        ]),
        monthBefore(march),
      );
      expect(result.current.restRow).toBe(1);
      expect(result.measures).toEqual(["vendido", "por_venta", "parte"]);
      const figures = (row: number) =>
        result.rows[row]?.values.map((v) => [
          Number(v.value),
          v.comparison === null ? null : Number(v.comparison),
          v.variation.status,
        ]);
      expect(figures(0)).toEqual([
        [100, 60, "ok"],
        [100, 60, "ok"],
        [expect.closeTo(100 / 150), expect.closeTo(60 / 390), "ok"],
      ]);
      // Current rest: 40 + 10 in two sales. Previous, everything except a: 300 + 20 + 10 in three.
      expect(figures(1)).toEqual([
        [50, 330, "ok"],
        [25, 110, "ok"],
        // It looks at the whole response: it is not drawn from the rows that were left out.
        [expect.closeTo(50 / 150), null, "not_comparable"],
      ]);
    },
  );

  it("un total sin datos en la comparación no es cero: es sin dato", () => {
    const result = comparePeriod(
      input(
        { measures: [SUM, { name: "filas", agg: "count_rows" }] },
        { slots: { value: ["venta_total", "filas"] } },
      ),
      sales([["2031-03-02", "a", "30"]]),
      sales([]),
      monthBefore(march),
    );
    expect(result.rows[0]?.values.map(brief)).toEqual([
      ["30", null, null, "no_comparison"],
      // Counting does not give null: zero rows is a value, and the ratio over zero does not exist.
      [1, 0, null, "zero_base"],
    ]);
  });

  it("un dataset que ya viene agregado compara sus columnas de medida", () => {
    const rows = (amount: string, day: string) => sales([[day, "a", amount]]);
    const result = comparePeriod(
      input(undefined, { slots: { x: ["fecha", "tienda"], y: ["venta"] } }),
      rows("12", "2031-03-05"),
      rows("10", "2031-02-05"),
      monthBefore(march),
    );
    expect(result.dimensions).toEqual(["fecha", "tienda"]);
    expect(brief(result.rows[0]?.values[0])).toEqual(["12", "10", 0.2, "ok"]);
  });

  it("no cambia lo que recibe", () => {
    const current = sales([["2031-03-02", "a", "1"]]);
    const previous = sales([["2031-02-02", "a", "2"]]);
    const before = JSON.stringify([current, previous]);
    comparePeriod(input(daily), current, previous, monthBefore(march));
    expect(JSON.stringify([current, previous])).toBe(before);
  });
});

describe("con un calendario propio", () => {
  /** The sale week: two days of April against two scattered ones of the previous year. */
  function moved(): PeriodPlan {
    const range = span("2031-04-07", "2031-04-08");
    const check = checkCalendar(
      [
        { date: "2031-04-07", compareTo: "2030-04-22" },
        { date: "2031-04-08", compareTo: "2030-04-24" },
      ],
      range,
      { date: "dia", compareTo: "contra" },
    );
    if (!check.ok) throw new Error("calendario de la prueba mal puesto");
    return planCalendar(check.alignment, range);
  }
  const now = sales([
    ["2031-04-07", "a", "10"],
    ["2031-04-08", "a", "30"],
  ]);
  // The source delivers the whole requested range, also the 23rd, which is nobody's pair.
  const then = sales([
    ["2030-04-22", "a", "5"],
    ["2030-04-23", "a", "1000"],
    ["2030-04-24", "a", "15"],
  ]);

  it("empareja lo que dice el calendario", () => {
    const result = comparePeriod(input(daily), now, then, moved());
    expect(series(result)).toEqual([
      ["2031-04-07", "2030-04-22", "10", "5", 1, "ok"],
      ["2031-04-08", "2030-04-24", "30", "15", 1, "ok"],
    ]);
    expect(result.comparisonOnly).toEqual([]);
  });

  it("las participaciones salen solo de las parejas", () => {
    const shape: PageShape = {
      ...daily,
      calculated: [{ name: "parte", op: "share", field: "venta_total" }],
    };
    const result = comparePeriod(
      input(shape, { slots: { y: ["venta_total", "parte"] } }),
      now,
      then,
      moved(),
    );
    // 5 / 20 and 15 / 20; with the 23rd they would have been 5 / 1020.
    expect(result.rows.map((r) => r.values[1]?.comparison)).toEqual([0.25, 0.75]);
  });

  it("un total sin la fecha en el resultado no se puede dejar solo con las parejas: es un error", () => {
    const aggregated = raw([["venta", "decimal"]], [["1020"]]);
    expect(failure(() => comparePeriod(input(total), aggregated, aggregated, moved()))).toBe(
      "calendar_not_contiguous",
    );
    // With the date grouped outside the shape neither: the column would have to be guessed.
    expect(failure(() => comparePeriod(input(total), now, then, moved()))).toBe(
      "calendar_not_contiguous",
    );
  });
});

describe("las fechas difíciles, con un calendario propio", () => {
  /** A test calendar: each date of the range, in order, with the pair it is given. */
  function calendar(range: DateRange, pairs: readonly [string, string][]): PeriodPlan {
    const check = checkCalendar(
      pairs.map(([date, compareTo]) => ({ date, compareTo })),
      range,
      { date: "dia", compareTo: "contra" },
    );
    if (!check.ok)
      throw new Error(`calendario de la prueba mal puesto: ${check.problems[0]?.path}`);
    return planCalendar(check.alignment, range);
  }

  it("el 29 de febrero se compara con la fecha que diga el calendario", () => {
    const range = span("2032-02-28", "2032-03-01");
    const result = comparePeriod(
      input(daily),
      sales([
        ["2032-02-28", "a", "10"],
        ["2032-02-29", "a", "11"],
        ["2032-03-01", "a", "12"],
      ]),
      sales([
        ["2031-02-27", "a", "5"],
        ["2031-02-28", "a", "22"],
        ["2031-03-01", "a", "6"],
      ]),
      calendar(range, [
        ["2032-02-28", "2031-02-27"],
        ["2032-02-29", "2031-02-28"],
        ["2032-03-01", "2031-03-01"],
      ]),
    );
    expect(series(result)).toEqual([
      ["2032-02-28", "2031-02-27", "10", "5", 1, "ok"],
      ["2032-02-29", "2031-02-28", "11", "22", -0.5, "ok"],
      ["2032-03-01", "2031-03-01", "12", "6", 1, "ok"],
    ]);
    // Leaving out the 29th does not leave it without a pair: it is a calendar missing a date.
    expect(
      checkCalendar(
        [
          { date: "2032-02-28", compareTo: "2031-02-28" },
          { date: "2032-03-01", compareTo: "2031-03-01" },
        ],
        range,
        { date: "dia", compareTo: "contra" },
      ),
    ).toEqual({
      ok: false,
      problems: [
        { path: "/dates/2032-02-29", reason: "missing_date", params: { date: "2032-02-29" } },
      ],
    });
  });

  it("el día que adelanta la hora: las parejas son por reloj, como al desplazar", () => {
    const hourly: PageShape = {
      groupBy: ["momento"],
      measures: [SUM],
      sort: [{ field: "momento", direction: "asc" }],
    };
    const events = (rows: Row[]) =>
      raw(
        [
          ["momento", "datetime"],
          ["venta", "integer"],
        ],
        rows,
      );
    for (const [zone, day, pair, now, then, expected] of [
      // North: March 30 has no local 02:00.
      [
        NORTH,
        "2031-03-30",
        "2031-03-23",
        ["2031-03-30T00:00:00Z", "2031-03-30T01:00:00Z"],
        ["2031-03-23T00:00:00Z", "2031-03-23T01:00:00Z", "2031-03-23T02:00:00Z"],
        { compared: [1, 3], loose: ["2031-03-23T01:00:00Z"] },
      ],
      // South: September 7 starts at 01:00 local and the other day's 00:00 is left loose.
      [
        SOUTH,
        "2031-09-07",
        "2031-08-31",
        ["2031-09-07T04:00:00Z", "2031-09-07T05:00:00Z"],
        ["2031-08-31T04:00:00Z", "2031-08-31T05:00:00Z", "2031-08-31T06:00:00Z"],
        { compared: [2, 3], loose: ["2031-08-31T04:00:00Z"] },
      ],
    ] as const) {
      const result = comparePeriod(
        input(hourly, { timezone: zone, rangeColumn: "momento" }),
        events(now.map((at) => [at, 10])),
        events(then.map((at, i) => [at, i + 1])),
        calendar(span(day, day), [[day, pair]]),
      );
      expect(
        {
          compared: result.rows.map((row) => row.values[0]?.comparison),
          loose: result.comparisonOnly.map((row) => row.keys[0]),
        },
        zone,
      ).toEqual(expected);
    }
  });

  it("una semana que cruza el año contra dos tramos que el calendario elige", () => {
    const result = comparePeriod(
      input(daily),
      sales([
        ["2030-12-31", "a", "4"],
        ["2031-01-01", "a", "9"],
      ]),
      sales([
        ["2029-12-31", "a", "2"],
        ["2030-01-01", "a", "12"],
      ]),
      calendar(span("2030-12-31", "2031-01-01"), [
        ["2030-12-31", "2029-12-31"],
        ["2031-01-01", "2030-01-01"],
      ]),
    );
    expect(series(result)).toEqual([
      ["2030-12-31", "2029-12-31", "4", "2", 1, "ok"],
      ["2031-01-01", "2030-01-01", "9", "12", -0.25, "ok"],
    ]);
  });

  it("el mes en curso: el calendario tiene que traer el rango entero, y el total es el de sus parejas", () => {
    const range = span("2031-11-01", "2031-11-30");
    const pairs = Array.from({ length: 30 }, (_, i): [string, string] => {
      const day = String(i + 1).padStart(2, "0");
      return [`2031-11-${day}`, `2031-10-${day}`];
    });
    const plan = calendar(range, pairs);
    // October 31 is nobody's pair: it is not even requested.
    expect(plan.fetch).toEqual(span("2031-10-01", "2031-10-30"));
    const whole = comparePeriod(
      input(total),
      sales([["2031-11-01", "a", "50"]]),
      sales([
        ["2031-10-01", "a", "40"],
        ["2031-10-30", "a", "10"],
      ]),
      plan,
    );
    expect(brief(whole.rows[0]?.values[0])).toEqual(["50", "50", 0, "ok"]);
    // One that only reaches today is not enough: the remaining days of the month are missing.
    const short = checkCalendar(
      pairs.slice(0, 29).map(([date, compareTo]) => ({ date, compareTo })),
      range,
      { date: "dia", compareTo: "contra" },
    );
    expect(short.ok ? [] : short.problems.map((p) => p.params.date)).toEqual(["2031-11-30"]);
  });

  it("un hueco en cualquiera de las dos no corre a los demás días", () => {
    const result = comparePeriod(
      input(daily),
      sales([
        ["2031-06-08", "a", "10"],
        ["2031-06-10", "a", "30"],
      ]),
      sales([
        ["2031-05-02", "a", "20"],
        ["2031-05-03", "a", "15"],
      ]),
      calendar(span("2031-06-08", "2031-06-10"), [
        ["2031-06-08", "2031-05-01"],
        ["2031-06-09", "2031-05-02"],
        ["2031-06-10", "2031-05-03"],
      ]),
    );
    expect(series(result)).toEqual([
      ["2031-06-08", "2031-05-01", "10", null, null, "no_comparison"],
      ["2031-06-10", "2031-05-03", "30", "15", 1, "ok"],
    ]);
    expect(loose(result)).toEqual([["2031-05-02", "2031-06-09", null, "20", null, "no_value"]]);
  });
});

describe("lo que no se compara es un error con su razón", () => {
  const march = monthBefore(span("2031-03-01", "2031-03-31"));
  const rows = sales([["2031-03-02", "a", "1"]]);
  const before = sales([["2031-02-02", "a", "1"]]);
  const run = (compared: CompareInput, current = rows, previous = before) =>
    failure(() => comparePeriod(compared, current, previous, march));

  it("un filtro de la forma sobre una fecha recortaría el otro período", () => {
    const filtered: PageShape = {
      ...total,
      filters: [{ field: "fecha", op: "gte", value: { kind: "value", value: "2031-03-01" } }],
    };
    expect(run(input(filtered))).toBe("date_filter_not_comparable");
  });

  it("el mismo filtro sin elegir no recorta nada", () => {
    const filtered: PageShape = {
      ...total,
      filters: [{ field: "fecha", op: "gte", value: { kind: "variable", name: "desde" } }],
    };
    const context = { timezone: NORTH, locale: "es", variables: { desde: null } };
    expect(run(input(filtered, { context }))).toBe("no error");
  });

  it("dos dimensiones de fecha", () => {
    const two = raw(
      [
        ["pedido", "date"],
        ["entrega", "date"],
        ["venta", "decimal"],
      ],
      [["2031-03-02", "2031-03-03", "1"]],
    );
    const shape: PageShape = { groupBy: ["pedido", "entrega"], measures: [SUM] };
    expect(run(input(shape), two, two)).toBe("date_dimension_ambiguous");
  });

  it("una dimensión de fecha que no es la del rango no se desplaza", () => {
    // The range is March; grouped by another date, there are points of other months.
    const afterRange = sales([["2031-04-02", "a", "1"]]);
    const longBefore = sales([
      ["2029-07-01", "a", "1"],
      ["2030-09-12", "a", "1"],
    ]);
    const february = sales([["2031-02-02", "a", "1"]]);
    expect(run(input(daily), afterRange, february)).toBe("date_dimension_outside_range");
    expect(run(input(daily), longBefore, february)).toBe("date_dimension_outside_range");
    expect(run(input(daily), rows, sales([["2031-03-01", "a", "1"]]))).toBe(
      "date_dimension_outside_range",
    );
  });

  describe("instantes de una fuente que no corta los días en la zona del espacio", () => {
    const hourly: PageShape = { ...daily, groupBy: ["momento"], sort: [] };
    /** What a source delivers that filters by UTC day and has one value per hour. */
    const utcDay = (day: string) =>
      raw(
        [
          ["momento", "datetime"],
          ["venta", "integer"],
        ],
        Array.from({ length: 24 }, (_, hour) => [
          `${day}T${String(hour).padStart(2, "0")}:00:00Z`,
          hour + 1,
        ]),
      );
    const week = (zone: string, now: string, then: string) =>
      failure(() =>
        comparePeriod(
          input(hourly, { timezone: zone, rangeColumn: "momento" }),
          utcDay(now),
          utcDay(then),
          daysBefore(7, span(now, now)),
        ),
      );

    it("en una zona adelantada a UTC trae horas del día siguiente: se dice la causa", () => {
      expect(week(NORTH, "2031-06-10", "2031-06-03")).toBe("date_dimension_other_zone");
    });

    it("en una zona atrasada trae horas de la víspera, aunque sean un solo día", () => {
      // Between the two weeks the time changes: accepting it left 20:00 of the eve «without data»,
      // which the source has and does not deliver for the shifted range.
      expect(week(SOUTH, "2031-04-10", "2031-04-03")).toBe("date_dimension_other_zone");
    });

    it("un tramo que se cortó en la zona del espacio sí puede empezar antes del rango", () => {
      // Monday June 9, 2031 at 00:00 in the northern zone.
      const weekly = (monday: string) =>
        raw(
          [
            ["momento", "datetime"],
            ["venta", "integer"],
          ],
          [[monday, 5]],
        );
      const result = comparePeriod(
        input(hourly, { rangeColumn: "momento" }),
        weekly("2031-06-08T22:00:00Z"),
        weekly("2031-06-01T22:00:00Z"),
        daysBefore(7, span("2031-06-10", "2031-06-16")),
      );
      expect(result.rows.map((row) => row.values[0]?.variation.status)).toEqual(["ok"]);
    });
  });

  it("el primer tramo, ya empezado antes del rango, es de la serie", () => {
    const monthly = sales([["2031-02-24", "a", "1"]]);
    const previous = sales([["2031-01-24", "a", "1"]]);
    expect(run(input(daily), monthly, previous)).toBe("no error");
  });

  it("dos filas con las mismas dimensiones", () => {
    const repeated = sales([
      ["2031-03-02", "a", "1"],
      ["2031-03-02", "a", "2"],
    ]);
    const flat = input(undefined, { slots: { x: ["fecha", "tienda"], y: ["venta"] } });
    expect(run(flat, repeated)).toBe("duplicate_key");
    expect(
      run(
        flat,
        rows,
        sales([
          ["2031-02-02", "a", "1"],
          ["2031-02-02", "a", "2"],
        ]),
      ),
    ).toBe("duplicate_key");
  });

  it("un resultado cortado, el actual o el de comparación", () => {
    const flat = input(undefined, { slots: { x: ["fecha"], y: ["venta"] } });
    const cut = { ...rows, truncated: true };
    expect(run(flat, cut)).toBe("comparison_truncated");
    expect(run(flat, rows, { ...before, truncated: true })).toBe("comparison_truncated");
  });

  it("ninguna medida numérica", () => {
    expect(run(input(undefined, { slots: { x: ["tienda"] } }))).toBe("nothing_to_compare");
  });

  it("una medida vacía por permisos no da una variación", () => {
    const hidden = {
      ...rows,
      columns: rows.columns.map((c) => (c.name === "venta" ? { ...c, masked: true as const } : c)),
      rows: [["2031-03-02", "a", null]],
    };
    const result = comparePeriod(input(total), hidden, hidden, march);
    expect(result.rows[0]?.values[0]?.variation).toEqual({
      delta: null,
      ratio: null,
      status: "masked",
    });
  });
});

describe("contra otra medida del mismo resultado", () => {
  const goals = raw(
    [
      ["tienda", "text"],
      ["venta", "decimal"],
      ["meta", "integer"],
    ],
    [
      ["a", "150.50", 100],
      ["b", "10", 0],
      ["c", "10", null],
    ],
  );
  const flat = input(undefined, {
    slots: { x: ["tienda"], y: ["venta"] },
    datasetMeasures: new Set(["venta", "meta"]),
  });

  it("no desplaza nada: compara fila por fila", () => {
    const result = compareMeasure(
      {
        ...flat,
        request: { ...flat.request, compare: { against: { kind: "measure", field: "meta" } } },
      },
      goals,
      "meta",
    );
    expect(result.measures).toEqual(["venta"]);
    expect(result.rows.map((r) => brief(r.values[0]))).toEqual([
      ["150.50", 100, 0.505, "ok"],
      ["10", 0, null, "zero_base"],
      ["10", null, null, "no_comparison"],
    ]);
    expect(result.rows[0]?.values[0]?.variation.delta).toBe("50.50");
  });

  it("la columna contra la que se compara no depende de que la forma la nombre", () => {
    const result = compareMeasure(flat, goals, "meta");
    expect(result.current.columns.map((c) => c.name)).toContain("meta");
    expect(result.rows.map((r) => r.values[0]?.comparison)).toEqual([100, 0, null]);
  });

  it("contra un texto es un error", () => {
    const compared = {
      ...flat,
      request: { ...flat.request, compare: { against: { kind: "measure", field: "tienda" } } },
    };
    expect(failure(() => compareMeasure(compared, goals, "tienda"))).toBe("against_not_numeric");
  });
});

describe("la variación", () => {
  const of = (type: CommonType, value: unknown, base: unknown) => {
    const result = compareValues(
      { type, value: value as Row[number] },
      { type, value: base as Row[number] },
    );
    return result.variation;
  };

  it.each<[string, CommonType, unknown, unknown, unknown]>([
    ["sube", "integer", 125, 100, { delta: 25, ratio: 0.25, status: "ok" }],
    ["base negativa que sube", "integer", -50, -100, { delta: 50, ratio: 0.5, status: "ok" }],
    ["base negativa que baja", "integer", -150, -100, { delta: -50, ratio: -0.5, status: "ok" }],
    ["decimales exactos", "decimal", "0.3", "0.1", { delta: "0.2", ratio: 2, status: "ok" }],
    ["base cero", "integer", 5, 0, { delta: 5, ratio: null, status: "zero_base" }],
    [
      "cero contra cero",
      "decimal",
      "0.00",
      "0",
      { delta: "0.00", ratio: null, status: "zero_base" },
    ],
    ["sin comparación", "integer", 5, null, { delta: null, ratio: null, status: "no_comparison" }],
    ["sin valor", "integer", null, 5, { delta: null, ratio: null, status: "no_value" }],
    ["sin nada", "integer", null, null, { delta: null, ratio: null, status: "no_comparison" }],
    ["flotante sobre cero", "float", 1.5, 0, { delta: 1.5, ratio: null, status: "zero_base" }],
    [
      "una razón que no cabe",
      "float",
      Number.MAX_VALUE,
      Number.MIN_VALUE,
      { delta: Number.MAX_VALUE, ratio: null, status: "too_large" },
    ],
    [
      "una diferencia que no cabe",
      "float",
      Number.MAX_VALUE,
      -Number.MAX_VALUE,
      { delta: null, ratio: null, status: "too_large" },
    ],
  ])("%s", (_name, type, value, base, expected) => {
    expect(of(type, value, base)).toEqual(expected);
  });

  it("un entero que no cabe en un número no pierde dígitos", () => {
    expect(of("integer", "9007199254740995", "1").delta).toBe("9007199254740994");
  });
});

describe("la fecha que filtra el rango la dice el dataset (ADR 0176)", () => {
  // The dataset range filters by the purchase date. The sign-ups of those who buy also fall within
  // each range: grouping by them passed the date check and compared backwards.
  const purchases = (rows: Row[]) =>
    raw(
      [
        ["fecha_compra", "date"],
        ["fecha_alta", "date"],
        ["venta", "decimal"],
      ],
      rows,
    );
  const march = monthBefore(span("2031-03-01", "2031-03-31"));
  const now = purchases([
    ["2031-03-05", "2031-03-02", "10"],
    ["2031-03-10", "2031-03-09", "7"],
    ["2031-03-20", "2031-03-02", "9"],
  ]);
  const then = purchases([
    ["2031-02-05", "2031-02-02", "4"],
    ["2031-02-20", "2031-02-09", "6"],
    ["2031-02-25", "2031-02-09", "3"],
  ]);
  const by = (field: string): PageShape => ({
    groupBy: [field],
    measures: [SUM],
    sort: [{ field, direction: "asc" }],
  });
  /** The first problem whole: path, reason and values. */
  const problem = (run: () => unknown): unknown => {
    try {
      run();
    } catch (error) {
      if (!isAppError(error)) throw error;
      return (error.details.problems as unknown[] | undefined)?.[0];
    }
    return "no error";
  };

  it("agrupada por el alta, con el rango sobre la compra, no se compara", () => {
    expect(
      problem(() =>
        comparePeriod(input(by("fecha_alta"), { rangeColumn: "fecha_compra" }), now, then, march),
      ),
    ).toEqual({
      path: PATH,
      reason: "date_dimension_not_range",
      params: { name: "fecha_alta", column: "fecha_compra" },
    });
  });

  it("sin la columna dicha, una serie de fechas no se compara: no se puede probar cuál es", () => {
    for (const field of ["fecha_alta", "fecha_compra"]) {
      expect(
        problem(() => comparePeriod(input(by(field), { rangeColumn: null }), now, then, march)),
      ).toEqual({ path: PATH, reason: "date_dimension_unproven", params: { name: field } });
    }
  });

  it("sin la columna dicha, un total sí se compara", () => {
    const whole = comparePeriod(input(total, { rangeColumn: null }), now, then, march);
    // 10 + 7 + 9 = 26 against 4 + 6 + 3 = 13: double.
    expect(whole.rows.map((row) => row.values[0])).toEqual([
      { value: "26", comparison: "13", variation: { delta: "13", ratio: 1, status: "ok" } },
    ]);
    expect(whole.dateDimension).toBeNull();
  });

  it("agrupada por la compra, que es la columna del rango, se compara fecha con fecha", () => {
    const result = comparePeriod(
      input(by("fecha_compra"), { rangeColumn: "fecha_compra" }),
      now,
      then,
      march,
    );
    expect(result.dateDimension).toBe("fecha_compra");
    // A month back: the 5th with the 5th (10 against 4), the 10th with February 10, which has no
    // sales, and the 20th with the 20th (9 against 6). February 25 is left loose: its pair would be
    // March 25, without sales.
    expect(series(result)).toEqual([
      ["2031-03-05", "2031-02-05", "10", "4", 1.5, "ok"],
      ["2031-03-10", "2031-02-10", "7", null, null, "no_comparison"],
      ["2031-03-20", "2031-02-20", "9", "6", 0.5, "ok"],
    ]);
    expect(result.rows.map((row) => row.values[0]?.variation.delta)).toEqual(["6", null, "3"]);
    expect(loose(result)).toEqual([["2031-02-25", "2031-03-25", null, "3", null, "no_value"]]);
  });

  it("contra otra medida del mismo resultado no hay fecha que probar", () => {
    const withGoal = raw(
      [
        ["fecha_alta", "date"],
        ["venta", "decimal"],
        ["meta", "decimal"],
      ],
      [["2031-03-02", "10", "8"]],
    );
    const flat = input(undefined, {
      slots: { x: ["fecha_alta"], y: ["venta"] },
      datasetMeasures: new Set(["venta", "meta"]),
      rangeColumn: null,
    });
    const result = compareMeasure(flat, withGoal, "meta");
    expect(result.rows.map((r) => brief(r.values[0]))).toEqual([["10", "8", 0.25, "ok"]]);
  });
});
