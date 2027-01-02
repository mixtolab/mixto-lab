import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { DEFAULT_FORM } from "@mixto/widgets-kit/choices";
import {
  amountOf,
  companionsOf,
  contrastsOf,
  type FiguresAsked,
  figuresView,
  headsOf,
  measureOf,
  projectedOf,
  rankOf,
  rowShape,
  summaryOf,
} from "@mixto/widgets-kit/figures";
import { writers } from "@mixto/widgets-kit/numbers";
import { type PlotRoom, saidOnce } from "@mixto/widgets-kit/plot-columns";
import { describe, expect, it } from "vitest";
import { linePlan, wordsOf } from "./component";
import { readOptions } from "./options";

const environment = { locale: "en", timeZone: "UTC", currency: "EUR", weekStart: 1 } as const;
const write = writers({ environment, reasonText: (reason) => `(${reason})` });
const DAY: WidgetColumn = { name: "day", type: "date", role: "dimension" };
const summed = (name: string): WidgetColumn => ({
  name,
  type: "integer",
  role: "measure",
  agg: "sum",
});
const averaged = (name: string): WidgetColumn => ({ ...summed(name), type: "decimal", agg: "avg" });

const daysFrom = (first: string, count: number) =>
  Array.from({ length: count }, (_, i) =>
    new Date(Date.parse(`${first}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10),
  );

function result(
  columns: readonly WidgetColumn[],
  rows: readonly (readonly unknown[])[],
  more: Partial<WidgetResult> = {},
): WidgetResult {
  return {
    columns,
    rows,
    slots: { axis: ["day"], values: columns.slice(1).map(({ name }) => name) },
    restRow: null,
    rowsBeforeLimit: rows.length,
    truncated: false,
    ...more,
  } as WidgetResult;
}
const partsOf = (main: WidgetResult, options: unknown = {}) =>
  linePlan(main, readOptions(options)).series;

/** A box of `width`, where each letter takes seven. */
const roomOf = (width: number): PlotRoom => ({
  width,
  inset: 20,
  names: [64, 80, 96, 112, 128, 144],
  margins: { none: 0, tiny: 8, small: 16, medium: 32, large: 64, huge: 144 },
  widthOf: (text) => text.length * 7,
});
const texts = {
  difference: "Difference",
  versus: (name: string) => `vs ${name}`,
  inPoints: (name: string) => `${name} (pp)`,
  choose: (name: string) => `Draw ${name}`,
};

function askedOf(main: WidgetResult, more: Partial<FiguresAsked> = {}): FiguresAsked {
  const [part] = partsOf(main);
  if (!part) throw new Error("no line");
  return {
    lines: [
      {
        ...measureOf(main, "values", 0),
        key: "values:0",
        name: part.name,
        swatch: undefined,
        projected: projectedOf(main, part, write.comparable),
      },
    ],
    contrasts: [],
    chosen: null,
    choose: () => undefined,
    differences: "both",
    showValues: true,
    columnDays: "auto",
    changeDecimals: null,
    goodWhen: "neither",
    form: DEFAULT_FORM,
    keys: measureOf(main, "axis", 0).values,
    axis: main.columns[0],
    margins: { left: null, right: null },
    ...more,
  };
}
const viewOf = (asked: FiguresAsked, width: number) =>
  figuresView(asked, roomOf(width), write, environment, texts);
const said = (row: { figures: readonly { text: string }[] } | undefined) =>
  row?.figures.map(({ text }) => text);

describe("what sums up a line", () => {
  it("is its total, and what it is compared with only where both are known", () => {
    const measure = { column: summed("a"), values: [10, 20, 30] };
    expect(summaryOf(measure, { column: summed("b"), values: [5, 10, null] }, "total")).toEqual({
      value: 60,
      row: null,
      // The last one has nothing to be compared with: neither does it count on this side.
      pair: { value: 30, base: 15 },
      partial: true,
    });
  });

  it("with both sides settled, is all of one against all of the other (ADR 0471)", () => {
    const measure = { column: summed("a"), values: [10, null, 30] };
    const before = { column: summed("a"), values: [5, 40, null] };
    expect(summaryOf(measure, { ...before, settled: true }, "total")).toMatchObject({
      value: 40,
      pair: { value: 40, base: 45 },
      partial: false,
    });
    // Of something new there is nothing to say, and not that it grew from zero.
    const none = { column: summed("a"), values: [null, null, null], settled: true };
    expect(summaryOf(measure, none, "total")).toMatchObject({
      value: 40,
      pair: null,
      partial: false,
    });
    // With a part of the other period in no row, the change is of those that have both, and it is said.
    const even = { column: summed("a"), values: [5, 40, 6], short: true };
    expect(summaryOf(measure, even, "total")).toMatchObject({
      pair: { value: 40, base: 11 },
      partial: true,
    });
  });

  it("is the last value of what is not added up, and says which one it is", () => {
    const measure = { column: averaged("a"), values: ["1.5", "2.5", null] };
    expect(summaryOf(measure, null, "total")).toEqual({
      value: "2.5",
      row: 1,
      pair: null,
      partial: false,
    });
  });

  it("is what the source says of everything, when its rows do not give it (ADR 0426)", () => {
    const rate = { column: averaged("a"), values: ["0.10", "0.20", "0.14"] };
    const before = { column: averaged("a"), values: ["0.30", "0.18", "0.06"] };
    const whole = { value: "0.16", base: "0.17" };
    expect(summaryOf(rate, before, "total", whole)).toEqual({
      value: "0.16",
      row: null,
      pair: { value: "0.16", base: "0.17" },
      partial: false,
    });
    expect(summaryOf(rate, null, "total", whole)?.pair).toBeNull();
    // It could not say it: nothing goes in its place.
    expect(summaryOf(rate, before, "total", null)).toBeNull();
    // Who asks for the last one is given the last one, and a sum is still that of its rows.
    expect(summaryOf(rate, before, "last", whole)?.value).toBe("0.14");
    const sold = { column: summed("a"), values: [10, 20] };
    expect(summaryOf(sold, null, "total", { value: 99, base: null })?.value).toBe(30);
  });

  it("is the highest or the lowest of its rows, and not the last of them", () => {
    const most = { column: { ...summed("a"), agg: "max" as const }, values: [10, 40, 20] };
    const before = { column: { ...summed("a"), agg: "max" as const }, values: [30, 5, 5] };
    expect(summaryOf(most, before, "total")).toMatchObject({
      value: 40,
      row: null,
      pair: { value: 40, base: 30 },
    });
  });

  it("is nothing without values", () => {
    expect(summaryOf({ column: summed("a"), values: [null, null] }, null, "total")).toBeNull();
    expect(summaryOf({ column: summed("a"), values: [] }, null, "last")).toBeNull();
  });
});

describe("how much one is over the other", () => {
  it("has no more decimals than they do", () => {
    expect(amountOf("0.3", "0.1")).toBe(0.2);
    expect(amountOf("4.4", "4.35")).toBe(0.05);
    expect(amountOf(null, 3)).toBeNull();
  });
});

describe("the place of a value in its line", () => {
  it("is said among three or more that are not all the same", () => {
    expect(rankOf([3, 9, 5], 1)).toEqual({ place: 1, count: 3, kind: "highest" });
    expect(rankOf([3, 9, 5], 0)).toEqual({ place: 3, count: 3, kind: "lowest" });
    expect(rankOf([3, 9, 5, null], 2)).toEqual({ place: 2, count: 3, kind: "other" });
    expect(rankOf([3, 9], 1)).toBeNull();
    expect(rankOf([4, 4, 4], 1)).toBeNull();
    expect(rankOf([3, 9, null, 5], 2)).toBeNull();
  });
});

describe("what a line is compared with", () => {
  const columns = [DAY, summed("a"), summed("goal of a"), summed("b"), summed("before b")];
  const main = result(columns, [
    ["2031-03-01", 1, 2, 3, 4],
    ["2031-03-02", 5, 6, 7, 8],
  ]);
  const parts = partsOf(main, { styles: ["solid", "target", "solid", "muted"] });
  const [a, , b] = parts;

  it("one at a time, takes the gray and dashed lines that come after it", () => {
    if (!a || !b) throw new Error("no lines");
    expect(companionsOf(parts, a).map(({ name }) => name)).toEqual(["goal of a"]);
    expect(companionsOf(parts, b).map(({ name }) => name)).toEqual(["before b"]);
  });

  it("the first one also takes those that come before it", () => {
    const [goal, first] = partsOf(main, { styles: ["target", "solid", "solid", "solid"] });
    if (!goal || !first) throw new Error("no lines");
    expect(companionsOf([goal, first], first)).toEqual([goal]);
  });

  it("is the period of the query and then the others, never one in another unit", () => {
    const compared = result(columns, main.rows, {
      comparison: {
        measures: ["a"],
        values: [[9], [null]],
        against: { kind: "previous_period" },
        periods: null,
      },
    } as unknown as Partial<WidgetResult>);
    if (!a) throw new Error("no line");
    const period = { name: "previous", lead: "Feb" };
    const contrasts = contrastsOf(compared, a, companionsOf(parts, a), period, () => true);
    expect(contrasts.map(({ key, name, values }) => [key, name, values])).toEqual([
      ["comparison", "previous", [9, null]],
      ["values:1", "goal of a", [2, 6]],
    ]);
    const other = contrastsOf(compared, a, companionsOf(parts, a), period, () => false);
    expect(other.map(({ key }) => key)).toEqual(["comparison"]);
  });

  it("knows whether a row without a figure had nothing (ADR 0471)", () => {
    const over = { current: { from: "2031-03-01", to: "2031-03-02" }, comparison: null };
    const sides = (periods: unknown, complete?: boolean) => {
      const compared = result(columns, main.rows, {
        comparison: {
          measures: ["a"],
          values: [[9], [null]],
          against: { kind: "previous_period" },
          periods,
          complete,
        },
      } as unknown as Partial<WidgetResult>);
      if (!a) throw new Error("no line");
      const [period] = contrastsOf(compared, a, [], { name: "previous", lead: "Feb" }, () => true);
      return [period?.settled, period?.short];
    };
    expect(sides({ ...over, inProgress: false }, true)).toEqual([true, false]);
    expect(sides({ ...over, inProgress: true, samePoint: true }, true)).toEqual([true, false]);
    // A day still to come has nothing yet, against a whole period.
    expect(sides({ ...over, inProgress: true }, true)).toEqual([false, false]);
    expect(sides({ ...over, inProgress: false }, false)).toEqual([false, true]);
    expect(sides({ ...over, inProgress: false })).toEqual([false, false]);
    expect(sides(null, true)).toEqual([false, false]);
  });
});

describe("where a line ends and its projection goes on", () => {
  const goesOn = result(
    [DAY, summed("a"), summed("plan")],
    [
      ["2031-03-01", 10, 9],
      ["2031-03-02", 12, 11],
      ["2031-03-03", null, 14],
    ],
    { slots: { axis: ["day"], values: ["a"], projection: ["plan"] } },
  );

  it("starts after the last value and is said quieter", () => {
    const view = viewOf(askedOf(goesOn), 900);
    expect(view?.above[0]?.figures).toEqual([
      { text: "10", tone: undefined },
      { text: "12", tone: undefined },
      { text: "14", tone: "quiet" },
    ]);
  });
});

describe("the heads of the columns", () => {
  const heads = (keys: readonly unknown[], size = 1, axis = DAY) => {
    const groups = Array.from({ length: Math.ceil(keys.length / size) }, (_, i) => ({
      from: i * size,
      to: Math.min(keys.length, (i + 1) * size) - 1,
    }));
    const { heads, corner } = headsOf({ keys, axis }, groups, write, { locale: "en" });
    return [corner, ...heads.map(({ over, text }) => (over ? `${over} ${text}` : text))];
  };

  it("say each day by its weekday and number, and the month once", () => {
    expect(heads(daysFrom("2031-03-01", 3))).toEqual(["Mar", "S 1", "S 2", "M 3"]);
  });

  it("say several days together by their numbers inside a month, and with it outside", () => {
    expect(heads(daysFrom("2031-03-03", 14), 7)).toEqual(["Mar", "3–9", "10–16"]);
    const [corner, first] = heads(daysFrom("2031-03-24", 14), 7);
    // The spaces of a period are thin ones, as the language writes them.
    expect([corner, first?.replace(/\s/g, " ")]).toEqual(["2031", "Mar 24 – 30"]);
  });

  it("say by its name what starts a month or a year, and the year under it when it changes", () => {
    expect(heads(["2031-01-01", "2031-02-01"])).toEqual(["2031", "Jan", "Feb"]);
    expect(heads(["2030-01-01", "2031-01-01"])).toEqual([null, "2030", "2031"]);
    const across = headsOf(
      { keys: ["2031-12-01", "2032-01-01"], axis: DAY },
      [
        { from: 0, to: 0 },
        { from: 1, to: 1 },
      ],
      write,
      { locale: "en" },
    );
    expect(across).toEqual({
      corner: null,
      heads: [
        { text: "Dec", year: "2031", full: "December 2031" },
        { text: "Jan", year: "2032", full: "January 2032" },
      ],
    });
  });

  it("say each year once, over the first of its months that is drawn", () => {
    const __ = undefined;
    expect(saidOnce(["2031", "2031", "2032", "2032"])).toEqual(["2031", __, "2032", __]);
    // With the month it starts left out for lack of room, the next one says it.
    expect(saidOnce(["2031", __, __, "2032"])).toEqual(["2031", __, __, "2032"]);
    expect(saidOnce([__, __])).toEqual([__, __]);
  });

  it("do not take a day for the month it starts, unless it is said", () => {
    const first = (starts?: "month") =>
      headsOf(
        { keys: ["2031-03-01"], axis: DAY },
        [{ from: 0, to: 0 }],
        write,
        { locale: "en" },
        { daily: false, ...(starts && { starts }) },
      ).heads[0]?.full;
    expect(first()).toBe("Mar 1, 2031");
    expect(first("month")).toBe("March 2031");
  });

  it("say a category, or a day that did not come, as an axis would", () => {
    const place: WidgetColumn = { name: "place", type: "text", role: "dimension" };
    expect(heads(["North", "South"], 1, place)).toEqual([null, "North", "South"]);
    expect(heads(["2031-01-01", null])[0]).toBeNull();
  });
});

describe("how the figures of a row are written", () => {
  it("says once, in its name, the currency or the unit they are in", () => {
    const money: WidgetColumn = {
      ...summed("a"),
      format: "currency",
      currency: "USD",
      decimals: 0,
    };
    expect(rowShape(money, DEFAULT_FORM, [5], environment)).toMatchObject({
      shape: { kind: "number", decimals: 0 },
      unit: "$",
    });
    const degrees: WidgetColumn = {
      ...averaged("a"),
      format: "number",
      unit: "°C",
      decimals: 1,
    };
    expect(rowShape(degrees, DEFAULT_FORM, [5], environment)).toMatchObject({
      shape: { kind: "number", decimals: 1, unit: undefined },
      unit: "°C",
    });
    expect(rowShape(summed("a"), DEFAULT_FORM, [5], environment).unit).toBeUndefined();
  });
});

describe("the figures in the columns that fit", () => {
  const values = daysFrom("2031-03-03", 28).map((day, i) => [day, 100 + i]);
  const main = result([DAY, summed("a")], values);

  it("go day by day with room, by weeks with less, and on the axis with none", () => {
    expect(viewOf(askedOf(main), 1200)?.groups).toHaveLength(28);
    const weeks = viewOf(askedOf(main), 400);
    expect(weeks?.groups).toHaveLength(4);
    expect(said(weeks?.above[0])).toEqual(["721", "770", "819", "868"]);
    expect(viewOf(askedOf(main), 90)).toBeNull();
  });

  it("go by the days whoever builds the page asked for, or by more if they do not fit", () => {
    const sizes = (columnDays: FiguresAsked["columnDays"], width: number, given = main) =>
      viewOf(askedOf(given, { columnDays }), width)?.groups.map(({ from, to }) => to - from + 1);
    expect(sizes("7", 1200)).toEqual([7, 7, 7, 7]);
    expect(sizes("14", 1200)).toEqual([14, 14]);
    // With room for four columns, each day cannot have its own.
    expect(sizes("1", 400)).toEqual([7, 7, 7, 7]);
    // Fewer days than those asked for: the most that go together.
    expect(sizes("28", 1200)).toEqual([14, 14]);
    // What is not added up has no other way than its own day.
    expect(sizes("7", 1200, result([DAY, averaged("a")], values))).toHaveLength(28);
  });

  it("put the first day of a column over the last one before giving up on the table", () => {
    const year = result(
      [DAY, summed("a")],
      daysFrom("2031-01-01", 364).map((day) => [day, 3]),
    );
    const heads = (width: number) =>
      viewOf(askedOf(year), width)?.heads.map(({ over, text }) => [over, text])[0];
    // The spaces of a period are thin ones, as the language writes them.
    expect(heads(1700)?.[1]?.replace(/\s/g, " ")).toBe("Jan 1 – 28");
    expect(heads(900)).toEqual(["Jan 1 –", "Jan 28"]);
    expect(viewOf(askedOf(year), 500)).toBeNull();
  });

  it("are not put together when they are not added up", () => {
    const average = result([DAY, averaged("a")], values);
    expect(viewOf(askedOf(average), 1200)?.groups).toHaveLength(28);
    expect(viewOf(askedOf(average), 400)).toBeNull();
  });

  it("stay on the axis with instants, and without a box or lines", () => {
    const instant: WidgetColumn = { ...DAY, type: "datetime" };
    expect(viewOf(askedOf(main, { axis: instant }), 1200)).toBeNull();
    expect(viewOf(askedOf(main), 0)).toBeNull();
    expect(viewOf(askedOf(main, { lines: [] }), 1200)).toBeNull();
  });

  it("a single row has its column, and none leaves the axis to say it", () => {
    const one = result([DAY, summed("a")], [["2031-03-03", 7]]);
    expect(said(viewOf(askedOf(one), 600)?.above[0])).toEqual(["7"]);
    const none = result([DAY, summed("a")], []);
    expect(viewOf(askedOf(none), 600)?.groups ?? []).toHaveLength(0);
  });

  it("a value that is missing is a dash, and never a zero", () => {
    const gap = result(
      [DAY, summed("a")],
      [
        ["2031-03-03", 7],
        ["2031-03-04", null],
      ],
    );
    expect(said(viewOf(askedOf(gap), 600)?.above[0])).toEqual(["7", "–"]);
  });

  const contrast = (key: string, name: string, base: readonly unknown[]) => ({
    key,
    name,
    lead: name,
    position: key === "comparison" ? null : 1,
    column: summed("a"),
    values: base,
  });
  const few = result(
    [DAY, summed("a")],
    [
      ["2031-03-03", 110],
      ["2031-03-04", 90],
      ["2031-03-05", 50],
    ],
  );
  const before = contrast("comparison", "previous", [100, 100, null]);
  const goal = contrast("values:1", "Goal", [100, 100, 100]);

  it("under them goes how much each one differs, and a dash where there is nothing to say", () => {
    const asked = askedOf(few, { contrasts: [before], chosen: before, goodWhen: "up" });
    const below = viewOf(asked, 900)?.below;
    expect(below?.map(({ name }) => name)).toEqual(["Difference", "vs previous"]);
    expect(said(below?.[0])).toEqual(["+10", "-10", "–"]);
    expect(below?.[1]?.figures).toEqual([
      { text: "+10%", tone: "up" },
      { text: "-10%", tone: "down" },
      { text: "–", tone: "quiet" },
    ]);
    // With only one there is nothing to choose.
    expect(below?.[1]?.choose).toBeUndefined();
  });

  it("under a day without sales goes all it fell, and its columns add up to the whole (ADR 0471)", () => {
    const main = result(
      [DAY, summed("a")],
      [
        ["2031-03-01", 10],
        ["2031-03-02", null],
        ["2031-03-03", 30],
      ],
    );
    const contrast = {
      key: "comparison",
      name: "before",
      lead: "Feb",
      position: null,
      column: summed("a"),
      values: [5, 40, null],
      settled: true,
    };
    const rows = (settled: boolean) => {
      const one = { ...contrast, settled };
      return viewOf(askedOf(main, { contrasts: [one], chosen: one }), 900)?.below.map(said);
    };
    expect(rows(true)).toEqual([
      ["+5", "-40", "+30"],
      ["+100%", "-100%", "–"],
    ]);
    expect(rows(false)).toEqual([
      ["+5", "–", "–"],
      ["+100%", "–", "–"],
    ]);
  });

  it("says neither good nor bad if nobody said which way is good", () => {
    const below = viewOf(askedOf(few, { contrasts: [before], chosen: before }), 900)?.below;
    expect(below?.[1]?.figures.map(({ tone }) => tone)).toEqual(["quiet", "quiet", "quiet"]);
  });

  it("with several, each one is chosen by its row, and all say if they are good", () => {
    const run: string[] = [];
    const asked = askedOf(few, {
      contrasts: [before, goal],
      chosen: goal,
      goodWhen: "down",
      choose: (key) => run.push(key),
    });
    const [difference, first, second] = viewOf(asked, 900)?.below ?? [];
    expect(said(difference)).toEqual(["+10", "-10", "-50"]);
    expect(first?.choose).toMatchObject({ chosen: false, label: "Draw vs previous" });
    expect(second?.choose).toMatchObject({ chosen: true, label: "Draw vs Goal" });
    expect(first?.figures.map(({ tone }) => tone)).toEqual(["down", "up", "quiet"]);
    expect(second?.figures.map(({ tone }) => tone)).toEqual(["down", "up", "up"]);
    first?.choose?.run();
    expect(run).toEqual(["comparison"]);
  });

  it("says only what whoever builds the page asked for", () => {
    const below = (differences: FiguresAsked["differences"]) =>
      viewOf(askedOf(few, { contrasts: [before], chosen: before, differences }), 900)?.below;
    expect(below("none")).toEqual([]);
    expect(below("amount")?.map(said)).toEqual([["+10", "-10", "–"]]);
    expect(below("percent")?.map(said)).toEqual([["+10%", "-10%", "–"]]);
  });

  it("leaves out the row of the values, and writes the percentages with the decimals asked", () => {
    const asked = askedOf(few, {
      contrasts: [before],
      chosen: before,
      differences: "percent",
      showValues: false,
      changeDecimals: 1,
    });
    const view = viewOf(asked, 900);
    expect(view?.above).toEqual([]);
    expect(view?.below.map(said)).toEqual([["+10.0%", "-10.0%", "–"]]);
  });

  it("leaves room beside the names for the marks of a scale", () => {
    const start = (beside: readonly string[]) =>
      figuresView(askedOf(few), roomOf(900), write, environment, texts, beside)?.split.start;
    expect(start([])).toBe(64);
    expect(start(["$1,250,000"])).toBe(112);
  });

  it("dates that do not fit are not cut: it is called by how long before it is", () => {
    const dated = {
      ...contrast("comparison", "2 de dic de 2030 al 1 de ene de 2031", [100, 100]),
      dated: true,
      brief: "52 weeks before",
    };
    const below = (width: number, one: typeof dated | Omit<typeof dated, "brief">) =>
      viewOf(askedOf(few, { contrasts: [one], chosen: one }), width)?.below.map(({ name }) => name);
    expect(below(900, dated)).toContain("vs 52 weeks before");
    // What has no other way of being called keeps its name, and what fits is said whole.
    const { brief: _brief, ...unnamed } = dated;
    expect(below(900, unnamed)).toContain("vs 2 de dic de 2030 al 1 de ene de 2031");
    expect(below(900, { ...dated, name: "1–3 dic" })).toContain("vs 1–3 dic");
  });

  it("leaves room for each word that says where the values begin: none of them is cut", () => {
    const room = roomOf(900);
    for (const words of [wordsOf("Empieza en "), wordsOf("Starts at "), wordsOf("Anfangswert")]) {
      const view = figuresView(askedOf(few), room, write, environment, texts, words);
      // What the layer writes them in: from the padding of the cell to where the plot starts.
      const width = (view?.split.start ?? 0) - room.inset;
      for (const word of words) expect(room.widthOf(word), word).toBeLessThanOrEqual(width);
    }
    expect(wordsOf("Empieza en ")).toEqual(["Empieza", "en"]);
  });

  it("between percentages the difference goes in points, and is said once", () => {
    const share: WidgetColumn = { ...averaged("a"), format: "percent", decimals: 0 };
    const rate = result([DAY, share], [["2031-03-03", "0.40"]]);
    const base = { ...contrast("comparison", "previous", ["0.35"]), column: share };
    const below = viewOf(askedOf(rate, { contrasts: [base], chosen: base }), 900)?.below;
    expect(below?.map(({ name }) => name)).toEqual(["vs previous (pp)"]);
    expect(said(below?.[0])?.[0]).toMatch(/^\+5/);
  });
});
