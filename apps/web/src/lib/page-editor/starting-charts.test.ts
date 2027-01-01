/**
 * The charts a page that is still empty starts with (ADR 0369): made with data of several subjects,
 * and with what those data say when they arrive.
 */
import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { emptyPageDocument } from "./document";
import type { EditorDataset, EditorWidgetType } from "./model";
import type { DataSource } from "./place-field";
import {
  inPlace,
  leftOut,
  NOTHING_SEEN,
  type Seen,
  STARTING_CHARTS,
  type StartingChart,
  sawData,
  startingCharts,
  startingPage,
  stillStands,
  tellsMost,
  withStartingChart,
} from "./starting-charts";
import {
  dataset,
  LIBRARY,
  problems,
  STOCK,
  SUBJECTS,
  type Subject,
  TYPES,
  WEATHER,
} from "./testing/subjects";

/** Of the readings of a garden, with figures, and of requests, without a single one. */
const GARDEN = dataset(1, "Garden", [
  ["day", "date"],
  ["bed", "text"],
  ["plant", "text"],
  ["water", "decimal", { unit: "l" }],
  ["shade", "decimal", { format: "percent" }],
  ["secret", "text", { hidden: true }],
]);
const REQUESTS = dataset(2, "Requests", [
  ["asked_on", "date"],
  ["state", "text"],
  ["team", "text"],
]);
const model = (given: Subject): DataSource => ({ kind: "model", model: given.seen });
const table = (one: EditorDataset): DataSource => ({ kind: "dataset", dataset: one });

const catalog = (source: DataSource) => ({
  types: TYPES,
  datasets: source.kind === "dataset" ? [source.dataset] : [],
  models: source.kind === "model" ? [source.model] : [],
  titleOf: (type: EditorWidgetType) => `One of ${type.type}`,
  nameOf: (type: EditorWidgetType) => type.type,
});
const pageOf = (source: DataSource, charts: readonly StartingChart[]) => {
  const ids = new Map(charts.map((one, index) => [one.key, `one_${index}`]));
  const idOf = (one: StartingChart) => ids.get(one.key) ?? "none";
  return startingPage(emptyPageDocument("Any"), charts, idOf, catalog(source));
};
const keys = (charts: readonly StartingChart[]) => charts.map((one) => one.key);
const asked = (charts: readonly StartingChart[]) => charts.map((one) => one.question);
/** What arrives for a chart: each cut with that many values and each figure with those numbers. */
function arrived(
  chart: StartingChart,
  rows: number,
  figure: (row: number, place: number) => unknown = (row) => row + 1,
  more: Partial<WidgetResult> = {},
): WidgetResult {
  const names = chart.placed.map((one) => `${one.slot}_${one.index}`);
  const slots: Record<string, string[]> = {};
  chart.placed.forEach((one, at) => {
    slots[one.slot] = [...(slots[one.slot] ?? []), names[at] ?? ""];
  });
  return {
    columns: chart.placed.map((one, at) => ({
      name: names[at] ?? "",
      type: one.role === "measure" ? "decimal" : "text",
      role: one.role,
      label: "Any",
    })),
    rows: Array.from({ length: rows }, (_, row) =>
      chart.placed.map((one, place) =>
        one.role === "measure" ? figure(row, place) : `value ${row}`,
      ),
    ),
    slots,
    restRow: null,
    rowsBeforeLimit: rows,
    truncated: false,
    ...more,
  };
}
const first = (source: DataSource, question: string, seen: Seen = NOTHING_SEEN): StartingChart => {
  const found = startingCharts(source, TYPES, seen).find((one) => one.question === question);
  if (!found) throw new Error(`nothing answers ${question}`);
  return found;
};

describe("the charts an empty page starts with", () => {
  it.each(SUBJECTS)("%s: all of them can be saved, and the engine answers them", (_, given) => {
    const source = model(given);
    const charts = startingCharts(source, TYPES);
    expect(charts.length).toBeGreaterThan(3);
    expect(new Set(keys(charts)).size).toBe(charts.length);
    expect(problems(given, pageOf(source, charts))).toEqual([]);
    // Also each one on its own, which is how it stays in the page.
    for (const one of charts) {
      const made = withStartingChart(emptyPageDocument("Any"), one, catalog(source));
      expect(problems(given, made.document), one.key).toEqual([]);
    }
  });

  it.each([
    ["with figures", GARDEN],
    ["without a single figure", REQUESTS],
  ])("a table on its own, %s, starts too", (_, one) => {
    const source = table(one);
    const charts = startingCharts(source, TYPES);
    expect(charts.length).toBeGreaterThan(3);
    const page = pageOf(source, charts);
    expect(problems(WEATHER, page)).toEqual([]);
    expect(JSON.stringify(page)).not.toContain("secret");
  });

  it("a table without figures shows its rows as they come, and they do not count its values", () => {
    const source = table(REQUESTS);
    const detail = first(source, "detail");
    expect(detail.choice.dataset === null ? null : detail.choice.fields).toEqual({
      columns: ["asked_on", "state", "team"].map((column) => ({ column, agg: null })),
    });
    const many = arrived(detail, 500, undefined, { truncated: true });
    expect(sawData(NOTHING_SEEN, detail, many)).toBe(NOTHING_SEEN);
  });

  it("of several tables it starts with the one with most to say, and the first among equals", () => {
    const codes = dataset(4, "Codes", [["code", "text"]]);
    expect(tellsMost([codes, REQUESTS, GARDEN])).toBe(GARDEN);
    expect(tellsMost([codes, REQUESTS, { ...REQUESTS, name: "Others" }])).toBe(REQUESTS);
    expect(tellsMost([])).toBeUndefined();
  });

  it("each one answers a different question before any is repeated", () => {
    const charts = startingCharts(table(GARDEN), TYPES);
    expect(charts).toHaveLength(STARTING_CHARTS);
    expect(asked(charts).slice(0, 5)).toEqual([
      "over_time",
      "by_name",
      "crossed",
      "share",
      "detail",
    ]);
  });

  it("what is averaged has no parts of a total", () => {
    const { choice } = first(table(GARDEN), "share");
    expect(choice.dataset === null ? null : choice.fields).toMatchObject({
      value: [{ column: "water", agg: "sum" }],
    });
    // The only figure the library declares is an average: its rows are what adds up.
    const { placed } = first(model(LIBRARY), "share");
    expect(placed.find((one) => one.role === "measure")?.key).not.toBe("average_days");
  });

  it("nothing is joined with what does not reach it", () => {
    for (const chart of startingCharts(model(WEATHER), TYPES)) {
      const at = new Set(chart.placed.map((one) => one.key.split(".")[0]));
      expect(at.has("visits") && at.size > 1, chart.key).toBe(false);
    }
  });

  it("a table shows the figures that go together, although others are between them", () => {
    const { placed } = first(model(WEATHER), "detail");
    expect(placed.map((one) => one.key)).toEqual([
      "stations.zone",
      "readings.temperature",
      "readings.rain",
      "readings.*",
    ]);
  });

  it("a photo of each day is not added up over the days", () => {
    const { choice } = first(model(STOCK), "over_time");
    const own = choice.dataset === null ? choice.model.model.fields : [];
    expect(own.find((one) => one.own?.kind === "measure")?.own).toMatchObject({ overTime: "last" });
  });

  it("without data to put there is nothing to propose", () => {
    expect(startingCharts(table(dataset(3, "Empty", [])), TYPES)).toEqual([]);
    expect(startingCharts(table(GARDEN), [])).toEqual([]);
  });
});

describe("what the data say when they arrive", () => {
  it("a chart that says something stays, and nothing else moves", () => {
    const source = model(WEATHER);
    const before = startingCharts(source, TYPES);
    let seen = NOTHING_SEEN;
    for (const one of before) seen = sawData(seen, one, arrived(one, 6));
    expect(before.every((one) => stillStands(one, seen))).toBe(true);
    expect(keys(startingCharts(source, TYPES, seen))).toEqual(keys(before));
    // Seeing the same again changes nothing: the page is not drawn again.
    const [one] = before;
    expect(one && sawData(seen, one, arrived(one, 6))).toBe(seen);
  });

  it("a figure that is always zero is not proposed again in any chart", () => {
    const source = table(GARDEN);
    const one = first(source, "over_time");
    const measure = one.placed.find((at) => at.role === "measure")?.key;
    const seen = sawData(
      NOTHING_SEEN,
      one,
      arrived(one, 12, () => 0),
    );
    expect(stillStands(one, seen)).toBe(false);
    for (const chart of startingCharts(source, TYPES, seen)) {
      expect(chart.placed.map((at) => at.key)).not.toContain(measure);
    }
  });

  it("a name with one value, or with too many, gives its place to another", () => {
    const source = table(GARDEN);
    for (const rows of [1, 300]) {
      const one = first(source, "by_name");
      const seen = sawData(NOTHING_SEEN, one, arrived(one, rows));
      const next = startingCharts(source, TYPES, seen);
      expect(next.find((chart) => chart.question === "by_name")?.key).not.toBe(one.key);
      expect(keys(next)).not.toContain(one.key);
    }
  });

  it("the same figure in all says nothing, and what came cut has more than is seen", () => {
    const source = model(WEATHER);
    const one = first(source, "by_name");
    expect(
      stillStands(
        one,
        sawData(
          NOTHING_SEEN,
          one,
          arrived(one, 4, () => 2),
        ),
      ),
    ).toBe(false);
    const cut = arrived(one, 4, undefined, { truncated: true });
    expect(stillStands(one, sawData(NOTHING_SEEN, one, cut))).toBe(false);
  });

  it("a line of many days stays if it can be followed, and leaves if it is a stain", () => {
    const one = first(table(GARDEN), "over_time");
    const days = (figure: (row: number) => number) =>
      stillStands(one, sawData(NOTHING_SEEN, one, arrived(one, 700, figure)));
    expect(days((row) => 10 + 8 * Math.sin(row / 60) + (row % 2) * 0.3)).toBe(true);
    expect(days((row) => (row % 2 === 0 ? 2 : 9))).toBe(false);
    // Few points that go up and down are still read one by one.
    const few = arrived(one, 24, (row) => (row % 2 === 0 ? 2 : 9));
    expect(stillStands(one, sawData(NOTHING_SEEN, one, few))).toBe(true);
  });

  it("a date is cut finer with few months, and coarser with many", () => {
    const source = model(WEATHER);
    const levelOf = (seen: Seen) => {
      const { choice } = first(source, "over_time", seen);
      return choice.dataset === null ? Object.values(choice.model.levels) : [];
    };
    expect(levelOf(NOTHING_SEEN)).toEqual(["month"]);
    const one = first(source, "over_time");
    expect(levelOf(sawData(NOTHING_SEEN, one, arrived(one, 1)))).toEqual(["day"]);
    const many = sawData(NOTHING_SEEN, one, arrived(one, 200));
    expect(levelOf(many)).toEqual(["quarter"]);
    const next = first(source, "over_time", many);
    expect(levelOf(sawData(many, next, arrived(next, 80)))).toEqual(["year"]);
  });

  it("with nothing that reads well, it runs out and does not go round", () => {
    const source = model(LIBRARY);
    let seen = NOTHING_SEEN;
    let rounds = 0;
    for (;;) {
      const charts = startingCharts(source, TYPES, seen);
      if (charts.length === 0) break;
      for (const one of charts)
        seen = sawData(
          seen,
          one,
          arrived(one, 1, () => null),
        );
      rounds += 1;
      expect(rounds).toBeLessThan(30);
    }
    expect(rounds).toBeGreaterThan(0);
  });

  it("one that leaves gives its place, and the others stay where they were", () => {
    const source = table(GARDEN);
    const before = startingCharts(source, TYPES);
    const gone = before[1];
    if (!gone) throw new Error("there is no second one");
    const now = inPlace(before, startingCharts(source, TYPES, leftOut(NOTHING_SEEN, gone)));
    expect(now).toHaveLength(before.length);
    before.forEach((one, at) => {
      if (at !== 1) expect(now[at]?.key).toBe(one.key);
    });
    expect(now[1]?.key).not.toBe(gone.key);
  });
});
