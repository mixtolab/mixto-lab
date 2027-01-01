/** What the map of a model says before anything is read, as the server draws it (ADR 0360). */
import { type DataModel, emptyDataModel } from "@mixto/core/data-model";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { modelMap } from "@/lib/model-map/graph";
import type { EditorDataset } from "@/lib/page-editor/model";
import es from "../../../messages/es.json";
import { ModelMapView } from "./model-map";
import type { ModelFigures } from "./use-model-figures";

const id = (at: number) => `00000000-0000-4000-8000-00000000000${at}`;
const dataset = (at: number, name: string, columns: readonly string[]): EditorDataset => ({
  id: id(at),
  name,
  parameters: [],
  columns: columns.map((column) => ({ name: column, type: "integer", label: null })),
});
const DATASETS = new Map(
  [dataset(1, "Loans", ["book", "days"]), dataset(2, "Books", ["book", "pages"])].map((one) => [
    one.id,
    one,
  ]),
);
const ALONE: DataModel = {
  ...emptyDataModel(),
  tables: { loans: { datasetId: id(1), kind: "rows" } },
  measures: {
    days: {
      label: "Days out",
      table: "loans",
      value: { kind: "aggregate", agg: "sum", column: "days" },
    },
  },
};
const JOINED: DataModel = {
  ...ALONE,
  tables: { ...ALONE.tables, books: { datasetId: id(2), kind: "rows" } },
  relations: {
    book: {
      from: "loans",
      to: "books",
      on: [{ from: "book", to: "book" }],
      cardinality: "many_to_one",
      default: false,
    },
  },
};
const NOTHING: ModelFigures = {
  measures: new Map(),
  tables: new Map(),
  failed: new Set(),
  reading: true,
  problems: null,
  waiting: [],
};
const drawn = (model: DataModel, figures: Partial<ModelFigures> = {}) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
      <ModelMapView
        map={modelMap(model, DATASETS, [], new Intl.Collator("es"))}
        choice={{ kind: "measure", name: "days" }}
        broken={new Set()}
        figures={{ ...NOTHING, ...figures }}
        verified={new Set()}
        now={new Date("2026-03-01T12:00:00Z")}
        onChoose={() => undefined}
        onAddMeasure={() => undefined}
        onOffers={null}
      />
    </NextIntlClientProvider>,
  );

describe("the map of a model, as the server draws it", () => {
  it("carries no style of its own: the content policy would block it", () => {
    for (const model of [ALONE, JOINED]) expect(drawn(model)).not.toMatch(/\sstyle="/);
  });

  it("tells what is being read from what has no figure", () => {
    expect(drawn(ALONE)).toContain("…");
    expect(drawn(ALONE, { reading: false })).toContain("–");
    const known = drawn(ALONE, { measures: new Map([["days", "1.204"]]) });
    expect(known).toContain("1.204");
  });
});
