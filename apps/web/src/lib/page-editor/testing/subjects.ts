/**
 * Models and tables of several subjects, as whoever builds a page sees them, and what the server says
 * of a page made with them. What the editor does has to hold for all.
 */
import { type DatasetColumnType, type PageModelData, questionColumns } from "@mixto/core";
import {
  type DataModel,
  dataModelDocument,
  validateDataModel,
  validateDataModelQuestion,
} from "@mixto/core/data-model";
import { validatePageWidgets } from "@mixto/widgets";
import { editorWidgetTypes } from "@/server/page-editor";
import { buildWidgetRegistry } from "@/server/widgets";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import type { DocumentObject, EditorDataset, EditorModel, EditorWidgetType } from "../model";
import { modelFields, modelJoins, modelTables } from "../model-fields";
import { withTableColumns } from "../own-columns";

const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
export const TYPES = editorWidgetTypes(registry);
export const typeOf = (name: string): EditorWidgetType => {
  const found = TYPES.find((one) => one.type === name);
  if (!found) throw new Error(`no type ${name}`);
  return found;
};
type Given = readonly [name: string, type: DatasetColumnType, patch?: object];
export const dataset = (id: number, name: string, columns: readonly Given[]): EditorDataset => ({
  id: `0190f0c4-0000-7000-8000-00000000000${id}`,
  name,
  columns: columns.map(([column, type, patch]) => ({ name: column, type, label: null, ...patch })),
  parameters: [],
});

const idOf = (id: number) => `0190f0c4-0000-7000-8000-00000000000${id}`;

export interface Subject {
  readonly name: string;
  readonly model: DataModel;
  readonly datasets: readonly EditorDataset[];
  readonly seen: EditorModel;
}
/** A model as whoever builds a page sees it, made from its document as the server does. */
export function subject(name: string, datasets: readonly EditorDataset[], given: object): Subject {
  const schemaVersion = dataModelDocument.currentVersion;
  const nothing = { relations: {}, dimensions: {}, hierarchies: {}, measures: {}, openTables: [] };
  const read = validateDataModel({ schemaVersion, ...nothing, ...given });
  if (!read.ok) throw new Error(JSON.stringify(read.problems));
  const { model } = read;
  const columns = new Map(datasets.map((one) => [one.id, one.columns]));
  const offered: EditorModel = {
    id: idOf(9),
    name,
    fields: modelFields(model, columns, new Intl.Collator("en")),
    tables: modelTables(model),
    joins: modelJoins(model),
    currencies: [],
  };
  const [seen] = withTableColumns([offered], datasets);
  if (!seen) throw new Error("no model");
  return { name, model, datasets, seen };
}
const joined = (from: string, to: string, column: string, key: string) => ({
  from,
  to,
  on: [{ from: column, to: key }],
  cardinality: "many_to_one",
  default: true,
});
const rows = (id: number, more: object = {}) => ({ kind: "rows", datasetId: idOf(id), ...more });

/** Nothing declared: neither a measure nor a cut nor a date. One of its tables is joined with none. */
export const WEATHER = subject(
  "Weather",
  [
    dataset(1, "Readings", [
      ["taken_on", "date", { label: "Taken on" }],
      ["station_id", "integer"],
      ["temperature", "decimal", { label: "Temperature", unit: "°C" }],
      ["rain", "decimal", { label: "Rain", unit: "mm" }],
      ["secret", "text", { hidden: true }],
    ]),
    dataset(2, "Stations", [
      ["id", "integer"],
      ["zone", "text", { label: "Zone" }],
      ["since", "datetime", { label: "Since" }],
    ]),
    dataset(3, "Visits", [
      ["day", "date"],
      ["people", "integer", { label: "People", unit: "people" }],
    ]),
  ],
  {
    tables: { readings: rows(1), stations: rows(2, { key: ["id"] }), visits: rows(3) },
    relations: { station: joined("readings", "stations", "station_id", "id") },
  },
);
/** Something declared, and tables without a single number. */
export const LIBRARY = subject(
  "Library",
  [
    dataset(1, "Loans", [
      ["lent_on", "date"],
      ["book", "text"],
      ["days", "integer", { label: "Days out", unit: "days" }],
      ["late", "boolean"],
    ]),
    dataset(2, "Books", [
      ["code", "text"],
      ["theme", "text"],
      ["year", "integer", { format: "plain" }],
    ]),
  ],
  {
    tables: {
      loans: rows(1, { date: { column: "lent_on", kind: "local", grain: "day" } }),
      books: rows(2, { key: ["code"] }),
    },
    relations: { book: joined("loans", "books", "book", "code") },
    dimensions: { theme: { label: "Theme", table: "books", column: "theme" } },
    measures: {
      average_days: {
        label: "Average days",
        table: "loans",
        value: { kind: "aggregate", agg: "avg", column: "days" },
      },
    },
    time: { dimension: "date", zone: "UTC", weekStart: 1, yearStartMonth: 1 },
  },
);
/** Each date brings all its rows again. */
export const STOCK = subject(
  "Pantry",
  [
    dataset(1, "Jars", [
      ["day", "date"],
      ["jar", "text"],
      ["grams", "decimal"],
    ]),
  ],
  {
    tables: {
      jars: {
        kind: "snapshot",
        datasetId: idOf(1),
        date: { column: "day", kind: "local", grain: "day" },
        key: ["jar"],
        gaps: "none",
      },
    },
    time: { dimension: "date", zone: "UTC", weekStart: 1, yearStartMonth: 1 },
  },
);
export const SUBJECTS = [WEATHER, LIBRARY, STOCK].map((one) => [one.name, one] as const);

export const catalogOf = ({ seen, datasets }: Subject) => ({ datasets, models: [seen] });

/** What the server says of the page, and the engine of what each chart asks. */
export function problems(given: Subject, document: DocumentObject): unknown[] {
  const checked = validatePageWidgets(document, registry);
  if (!checked.ok) return [...checked.problems];
  return (document.widgets as Record<string, unknown>[]).flatMap((widget) => {
    if (widget.modelData === undefined) return [];
    const {
      model: _model,
      slots: _slots,
      // The server asks for the other period apart, once the page says which one is looked at.
      compare: _compare,
      currency: _currency,
      ...asked
    } = widget.modelData as {
      [key: string]: unknown;
    };
    const { filters: _filters, ...question } = asked;
    // With the measures of the page it asks for, as the server brings them.
    const columns = questionColumns(checked.page, widget.modelData as PageModelData);
    const read = validateDataModelQuestion(
      { ...question, ...(columns === undefined ? {} : { columns }), model: given.seen.id },
      given.model,
    );
    return read.ok ? [] : [...read.problems];
  });
}
