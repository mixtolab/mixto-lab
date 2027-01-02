/** What of a model stops working when a dataset changes (ADR 0358). The network is made up. */
import { describe, expect, it } from "vitest";
import { type DataModel, emptyDataModel, validateDataModel } from "./data-model";
import { dataModelLosses, lostInQuestion } from "./data-model-losses";
import { type DatasetDefinition, plainColumn } from "./datasets";
import { parseFormula } from "./formula/text";

const READINGS = "0190dddd-0000-7000-8000-000000000001";
const STATIONS = "0190dddd-0000-7000-8000-000000000002";
const DAYS = "0190dddd-0000-7000-8000-000000000003";

const formula = (text: string) => {
  const parsed = parseFormula(text, { kind: "model" });
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  return { value: { kind: "formula", formula: parsed.formula } };
};
const gathered = (agg: string, column: string, label?: string) => ({
  table: "readings",
  value: { kind: "aggregate", agg, column },
  ...(label === undefined ? {} : { label }),
});

function read(changes: Record<string, unknown> = {}): DataModel {
  const checked = validateDataModel({
    schemaVersion: 2,
    ...emptyDataModel(),
    tables: {
      readings: {
        datasetId: READINGS,
        kind: "rows",
        date: { column: "day", kind: "local", grain: "day" },
      },
      stations: { datasetId: STATIONS, kind: "rows", key: ["id"] },
      days: { datasetId: DAYS, kind: "rows", key: ["day"] },
    },
    relations: {
      by_station: {
        from: "readings",
        to: "stations",
        on: [{ from: "station", to: "id" }],
        cardinality: "many_to_one",
        default: true,
      },
    },
    time: {
      dimension: "when",
      label: "Date",
      zone: "Etc/UTC",
      weekStart: 1,
      yearStartMonth: 1,
      calendar: { table: "days", dayColumn: "day", levels: [{ name: "season", column: "season" }] },
    },
    dimensions: {
      zone: { table: "stations", column: "zone", label: "Zone" },
      sky: { table: "readings", column: "sky" },
    },
    measures: {
      warmth: gathered("avg", "warmth", "Mean warmth"),
      rain: gathered("sum", "rain"),
      ratio: formula("[rain] / [warmth]"),
      twice: formula("[ratio] * 2"),
      rows: { table: "readings", value: { kind: "aggregate", agg: "count_rows" } },
    },
    ...changes,
  });
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  return checked.model;
}

const definition = (columns: DatasetDefinition["columns"]): DatasetDefinition => ({
  parameters: [],
  columns,
  references: [],
  summaryOf: null,
});
const readings = [
  plainColumn("day", "date"),
  plainColumn("station", "text"),
  plainColumn("warmth", "decimal"),
  plainColumn("rain", "decimal"),
  plainColumn("sky", "text"),
];
const stations = [plainColumn("id", "text"), plainColumn("zone", "text")];
const days = [plainColumn("day", "date"), plainColumn("season", "text")];
const datasets = (changed: { readings?: string[]; stations?: string[]; days?: string[] } = {}) => {
  const without = (columns: typeof readings, names: string[] = []) =>
    definition(columns.filter((one) => !names.includes(one.name)));
  return new Map([
    [READINGS, without(readings, changed.readings)],
    [STATIONS, without(stations, changed.stations)],
    [DAYS, without(days, changed.days)],
  ]);
};

const model = read();
const question = (
  measures: string[],
  by: { dimension: string; level?: string }[] = [],
  more: { filters?: { field: string }[]; relations?: string[] } = {},
) => ({ measures, by, filters: [], relations: [], ...more });

describe("what a model loses", () => {
  it("nothing while its datasets bring what it uses", () => {
    const losses = dataModelLosses(model, datasets());
    expect([losses.measures.size, losses.dimensions.size, losses.relations.size]).toEqual([
      0, 0, 0,
    ]);
    expect(losses.calendar).toBeNull();
  });

  it("the metric of a missing column, and every formula above it, with that column", () => {
    const { measures, dimensions } = dataModelLosses(model, datasets({ readings: ["warmth"] }));
    expect(Object.fromEntries(measures)).toEqual({
      warmth: "warmth",
      ratio: "warmth",
      twice: "warmth",
    });
    expect(dimensions.size).toBe(0);
  });

  it("everything of a table that lost its date or its dataset", () => {
    const noDate = dataModelLosses(model, datasets({ readings: ["day"] }));
    expect([...noDate.measures.keys()].sort()).toEqual([
      "rain",
      "ratio",
      "rows",
      "twice",
      "warmth",
    ]);
    expect(noDate.measures.get("rows")).toBe("day");
    expect(Object.fromEntries(noDate.dimensions)).toEqual({ sky: "day" });

    const gone = datasets();
    gone.delete(STATIONS);
    expect(Object.fromEntries(dataModelLosses(model, gone).dimensions)).toEqual({ zone: null });
  });

  it("a set falls with what it is made of, and so does what looks only at it", () => {
    const { rain, warmth, rows } = model.measures;
    const withSet = read({
      schemaVersion: 3,
      measures: {
        rain,
        warmth,
        rows,
        rain_there: { ...rain, sets: ["wet"] },
        twice_there: {
          value: { kind: "formula", formula: { kind: "measure", name: "rain_there" } },
        },
      },
      sets: { wet: { label: "Wet zones", dimension: "zone", has: "warmth" } },
    });
    const gone = dataModelLosses(withSet, datasets({ stations: ["zone"] }));
    expect(Object.fromEntries(gone.sets)).toEqual({ wet: "zone" });
    expect([...gone.measures.keys()].sort()).toEqual(["rain_there", "twice_there"]);
    const cold = dataModelLosses(withSet, datasets({ readings: ["warmth"] }));
    expect(Object.fromEntries(cold.sets)).toEqual({ wet: "warmth" });
    expect(lostInQuestion(withSet, cold, { ...question(["rain"]), sets: ["wet"] })).toEqual([
      { label: "Wet zones", column: "warmth" },
    ]);
    expect(lostInQuestion(withSet, cold, question(["rain"]))).toEqual([]);
  });

  it("nothing when what is missing is only the column a cut goes by", () => {
    const ordered = read({
      schemaVersion: 3,
      dimensions: { ...model.dimensions, zone: { ...model.dimensions.zone, orderBy: "place" } },
    });
    const losses = dataModelLosses(ordered, datasets());
    expect([losses.measures.size, losses.dimensions.size]).toEqual([0, 0]);
  });

  it("a column that changed type is lost without being missing", () => {
    const changed = datasets();
    changed.set(
      READINGS,
      definition(readings.map((one) => (one.name === "rain" ? plainColumn("rain", "text") : one))),
    );
    expect(dataModelLosses(model, changed).measures.get("rain")).toBeNull();
  });
});

describe("what a question asks for of what was lost", () => {
  it("names each piece once, as the person knows it", () => {
    const losses = dataModelLosses(model, datasets({ readings: ["warmth", "sky"] }));
    const asked = question(["warmth", "rain"], [{ dimension: "sky" }], {
      filters: [{ field: "sky" }],
    });
    expect(lostInQuestion(model, losses, asked)).toEqual([
      { label: "Mean warmth", column: "warmth" },
      { label: "sky", column: "sky" },
    ]);
    expect(lostInQuestion(model, losses, question(["rain"], [{ dimension: "zone" }]))).toEqual([]);
  });

  it("a cut falls with the relationship it is reached through, also for a formula", () => {
    const losses = dataModelLosses(model, datasets({ readings: ["station"] }));
    const zone = [{ label: "Zone", column: "station" }];
    expect(lostInQuestion(model, losses, question(["rain"], [{ dimension: "zone" }]))).toEqual(
      zone,
    );
    expect(lostInQuestion(model, losses, question(["twice"], [{ dimension: "zone" }]))).toEqual(
      zone,
    );
    expect(
      lostInQuestion(
        model,
        losses,
        question(["rain"], [{ dimension: "zone" }], { relations: ["by_station"] }),
      ),
    ).toEqual(zone);
    // In its own table no relationship is walked.
    expect(lostInQuestion(model, losses, question(["rain"], [{ dimension: "sky" }]))).toEqual([]);
  });

  it("the calendar only counts for its own levels", () => {
    const losses = dataModelLosses(model, datasets({ days: ["season"] }));
    const cut = (level: string) => question(["rain"], [{ dimension: "when", level }]);
    expect(lostInQuestion(model, losses, cut("season"))).toEqual([
      { label: "Date", column: "season" },
    ]);
    expect(lostInQuestion(model, losses, cut("month"))).toEqual([]);
  });
});
