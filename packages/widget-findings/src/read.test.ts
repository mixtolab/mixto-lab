import { describe, expect, it } from "vitest";
import { datesFrom, dimension, knownOf, measure, resultOf } from "./testing";

const CALM = [100, 104, 99, 103, 98, 105, 99, 104, 101, 103, 99, 102];
const last = CALM.length;
const calm = (by: number) => CALM.map((value) => value + by);

describe("what happened to each one", () => {
  const main = resultOf({
    North: [...calm(0), 104],
    South: [...calm(3), 140],
    East: [...calm(5), 60],
  });

  it("tells the rarest first and leaves out those nothing happened to", () => {
    const { edition } = knownOf(main, { showTotal: false });
    expect(edition.told.map(({ one, news }) => [one.who, news[0].kind])).toEqual([
      ["East", "lowest"],
      ["South", "highest"],
    ]);
    expect(edition.quiet.map(({ who }) => who)).toEqual(["North"]);
  });

  it("tells of all of them together too, when something happened to them", () => {
    const { told } = knownOf(main).edition;
    expect(told.map(({ one }) => one.at)).toContain(-1);
  });

  it("goes in the order, and with the news, somebody chose", () => {
    const names = (options: object) =>
      knownOf(main, { showTotal: false, ...options }).edition.told.map(({ one }) => one.who);
    expect(names({ order: "size" })).toEqual(["South", "East"]);
    expect(names({ order: "change" })).toEqual(["East", "South"]);
    const news = [
      { says: "highest", name: "" },
      { says: "lowest", name: "" },
    ];
    expect(names({ order: "listed", news })).toEqual(["South", "East"]);
    expect(names({ news: news.slice(0, 1) })).toEqual(["South"]);
    expect(names({ news: [] })).toEqual([]);
  });

  it("tells nothing with so few times that nobody knows what is usual", () => {
    const { reading, edition } = knownOf(resultOf({ North: [1, 2, 9], South: [3, 2, 0] }));
    expect(reading.untold).toBe("few");
    expect(edition).toMatchObject({ told: [], quiet: [{ who: "North" }, { who: "South" }] });
  });

  it("works with one on its own, and with none", () => {
    const one = knownOf({ ...main, rows: main.rows.filter(([who]) => who === "South") });
    expect(one.reading.total).toBeNull();
    expect(one.edition.told).toHaveLength(1);
    expect(knownOf({ ...main, rows: [] }).edition).toEqual({ told: [], quiet: [] });
  });

  it("does not take the rest of the source as one of them", () => {
    const rows = [...main.rows, ["Others", "2026-01-01", 900]];
    const { reading } = knownOf({ ...main, rows, restRow: rows.length - 1 });
    expect(reading.series.map(({ who }) => who)).toEqual(["North", "South", "East"]);
  });
});

describe("all of them together", () => {
  it("is what they add up to, with no noise of the decimals", () => {
    const { reading } = knownOf(
      resultOf({ A: [0.1, 0.1], B: [0.2, 0.2] }, { value: measure("v", { type: "decimal" }) }),
    );
    expect(reading.total?.kind).toBe("total");
    expect(reading.total?.series.values).toEqual([0.3, 0.3]);
  });

  it("is not compared with anything while somebody is missing", () => {
    const { reading } = knownOf(resultOf({ A: [...CALM, 100], B: [...CALM, null] }));
    expect(reading.total?.missing.map(({ who }) => who)).toEqual(["B"]);
    expect(reading.total?.series.changes[last]).toBeNull();
    expect(reading.total?.series.news).toEqual([]);
  });

  it("is what the source says of an average, and nothing if it does not say it", () => {
    const value = measure("grade", { agg: "avg", type: "decimal" });
    const main = resultOf({ A: [4, 5, 6, 5], B: [6, 7, 6, 7] }, { value });
    expect(knownOf(main).reading.total).toBeNull();
    const dates = datesFrom("2025-01-01", 4);
    const all = {
      ...main,
      columns: [dimension("day", { type: "date" }), value],
      rows: dates.map((day, at) => [day, 5.2 + at / 10]),
      slots: { axis: ["day"], value: ["grade"] },
    };
    const { reading } = knownOf(main, {}, { data: { wholes: { all } } });
    expect(reading.total?.kind).toBe("average");
    expect(reading.total?.series.raw).toEqual([5.2, 5.3, 5.4, 5.5]);
  });

  it("is not there if nobody asked for it", () => {
    expect(knownOf(resultOf({ A: [1], B: [2] }), { showTotal: false }).reading.total).toBeNull();
  });
});

describe("the times it is looked at", () => {
  const days = datesFrom("2026-01-05", 84, "day");
  const daily = { A: days.map(() => 2), B: days.map((_, at) => at % 7) };

  it("adds up the days of a week, a month or what was asked for", () => {
    const main = resultOf(daily, { dates: days });
    const weekly = knownOf(main, { every: "week" }).reading;
    expect(weekly.times.step).toBe("week");
    expect(weekly.series.map(({ values }) => values[0])).toEqual([14, 21]);
    expect(knownOf(main, { every: "month" }).reading.series[0]?.values).toEqual([56]);
  });

  it("does not average averages: it looks at them as they come", () => {
    const value = measure("grade", { agg: "avg" });
    const { times } = knownOf(resultOf(daily, { dates: days, value }), { every: "week" }).reading;
    expect([times.step, times.asked?.why]).toEqual(["day", "figure"]);
  });

  it("has each one in the order its model says, and not by who came first", () => {
    const main = resultOf({ Mon: [null, 2, 3, 4], Tue: [null, 2, 3, 4], Sun: [1, 2, 3, 4] });
    const rows = [...main.rows].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    const order = (ordered?: readonly string[]) => {
      const columns = main.columns.map((one, at) =>
        at === 0 && ordered ? { ...one, ordered } : one,
      );
      return knownOf({ ...main, rows, columns }).reading.series.map(({ who }) => who);
    };
    expect(order()).toEqual(["Sun", "Mon", "Tue"]);
    expect(order(["Mon", "Tue", "Sun"])).toEqual(["Mon", "Tue", "Sun"]);
  });

  it("looks before the period that was chosen, and never after it", () => {
    const months = datesFrom("2024-01-01", 30);
    const before = { current: { from: "2026-02-01", to: "2026-03-31" }, from: "2024-01-01" };
    const main = resultOf({ A: months.map((_, at) => at) }, { dates: months, more: { before } });
    const { times } = knownOf(main).reading;
    expect(times.moments).toHaveLength(27);
    expect(times.moments.at(-1)?.from).toBe("2026-03-01");
  });
});

describe("its goal", () => {
  it("is not itself, nor something in another currency", () => {
    const pesos = measure("sales", { format: "currency", currency: "CLP" });
    const same = resultOf({ A: [1, 2, 3, 4] }, { value: pesos });
    const itself = { ...same, slots: { ...same.slots, goal: ["sales"] } };
    expect(knownOf(itself).reading).toMatchObject({ goal: undefined, goalApart: false });
    const euros = measure("goal", { format: "currency", currency: "EUR" });
    const apart = resultOf({ A: [1, 2, 3, 4] }, { value: pesos, goal: euros, goals: { A: 3 } });
    expect(knownOf(apart).reading).toMatchObject({ goal: undefined, goalApart: true });
  });
});
