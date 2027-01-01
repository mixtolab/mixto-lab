import {
  type DataModel,
  dataModelQuestionSchema,
  emptyDataModel,
  ownColumnProblems,
} from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import type { ModelClient } from "@/lib/model-client";
import { askPublished, questionToPublished } from "./ask-published";
import { columnAsked, figures, joinAsked, measureBy, rowCounts } from "./questions";
import { unnamed } from "./readings";

const id = (at: number) => `00000000-0000-4000-8000-00000000000${at}`;
const RELATION = {
  from: "readings",
  to: "stations",
  on: [{ from: "station_id", to: "station_id" }],
  cardinality: "many_to_one" as const,
  default: true,
};
const MODEL: DataModel = {
  ...emptyDataModel(),
  tables: {
    readings: { datasetId: id(1), kind: "rows", key: ["day"] },
    stations: { datasetId: id(2), kind: "rows", key: ["station_id"] },
    stock: {
      datasetId: id(3),
      kind: "snapshot",
      key: ["part"],
      date: { column: "day", kind: "local", grain: "day" },
      gaps: "none",
    },
  },
  relations: { station: RELATION },
  dimensions: { zone: { table: "stations", column: "zone", label: "Zone" } },
  measures: {
    rain: {
      label: "Rain",
      table: "readings",
      value: { kind: "aggregate", agg: "sum", column: "rain" },
    },
  },
};
const asked = (one: Parameters<typeof questionToPublished>[1]) => {
  // As the readings send it: without what its pieces are called.
  const found = questionToPublished(MODEL, { ...one, document: unnamed(one.document) });
  if (found === null) throw new Error("it cannot be asked");
  const question = dataModelQuestionSchema.parse({ ...found.question, model: id(9) });
  expect(ownColumnProblems(MODEL, question.columns)).toEqual([]);
  return found;
};

describe("what the screen asks, asked to what is published", () => {
  it("leaves as it is what the model already says", () => {
    const [whole] = figures(MODEL);
    if (whole === undefined) throw new Error("no figures");
    expect(asked(whole)).toEqual({ question: { measures: ["rain"] }, names: new Map() });
    const cut = measureBy(MODEL, "rain", { dimension: "zone" });
    expect(asked(cut).question).toEqual(cut.question);
  });

  it("brings in the question what only serves to ask", () => {
    const counts = rowCounts(MODEL);
    if (!counts.readings || !counts.stock) throw new Error("no counts");
    expect(asked(counts.readings)).toEqual({
      question: {
        measures: ["_table_rows"],
        columns: { _table_rows: { kind: "rows", table: "readings" } },
      },
      names: new Map([["_table_rows", "table_rows"]]),
    });
    // Of photos, those of the last one.
    expect(asked(counts.stock).question.columns).toEqual({
      _table_rows: { kind: "rows", table: "stock", overTime: "last" },
    });
    const spread = asked(columnAsked(MODEL, "readings", { name: "rain", type: "decimal" }).asked);
    expect(spread.question.measures).toEqual(["_lowest", "_average", "_highest"]);
    const dated = asked(columnAsked(MODEL, "readings", { name: "day", type: "date" }).asked);
    expect(dated.question).toMatchObject({
      columns: { _each_value: { kind: "dimension", date: true } },
      by: [{ dimension: "_each_value", level: "month" }],
      sort: [{ field: "_each_value", direction: "desc" }],
    });
  });

  it("asks a join by its keys, and not one that is only offered", () => {
    const join = joinAsked(MODEL, "station", RELATION, ["zone"]);
    expect(asked(join.orphans).question).toMatchObject({
      by: [{ dimension: "_from_0" }],
      filters: [{ field: "_to_0", op: "is_null" }],
      relations: ["station"],
    });
    const offered = joinAsked({ ...MODEL, relations: {} }, null, RELATION, []);
    expect(questionToPublished(MODEL, offered.orphans)).toBeNull();
  });

  it("does not take a measure of the screen for one of the model with its name", () => {
    const counts = rowCounts(MODEL).readings;
    const taken: DataModel = {
      ...MODEL,
      measures: {
        table_rows: { table: "readings", value: { kind: "aggregate", agg: "max", column: "rain" } },
      },
    };
    if (counts === undefined) throw new Error("no counts");
    expect(questionToPublished(taken, counts)?.question.measures).toEqual(["_table_rows"]);
  });

  it("gives back the answer with the names of the screen", async () => {
    const counts = rowCounts(MODEL).readings;
    if (counts === undefined) throw new Error("no counts");
    const sent: unknown[] = [];
    const client = {
      figures: async (_id: string, request: unknown) => {
        sent.push(request);
        return {
          ok: true as const,
          value: {
            columns: [{ name: "_table_rows", type: "integer" as const, role: "measure" as const }],
            rows: [[12]],
          },
        };
      },
    } as unknown as Pick<ModelClient, "figures">;
    const answer = await askPublished(
      client,
      id(9),
      MODEL,
    )({ ...counts, unasked: true }, new AbortController().signal);
    expect(sent).toMatchObject([{ unasked: true, question: { measures: ["_table_rows"] } }]);
    expect(answer.ok && answer.value.columns[0]?.name).toBe("table_rows");
  });
});
