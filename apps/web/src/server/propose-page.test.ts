/**
 * A new page that starts from a dataset (ADR 0377): what is proposed with the installed widgets, over
 * the datasets that are hard for it, is ready to publish.
 */

import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import { type Actor, type DatasetColumn, OWNER_ROLE, plainColumn, uuidv7 } from "@mixto/core";
import { connection, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pendingParameters } from "@/lib/page-editor/insert-widget";
import type { EditorDataset } from "@/lib/page-editor/model";
import { type ProposedPiece, proposedDocument, proposePage } from "@/lib/page-editor/propose-page";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { createDataset, type DatasetDeps, saveVersion } from "./datasets";
import { editorDatasets, editorWidgetTypes } from "./page-editor";
import { createPage, type PageDeps, pageDatasetUsages, validatePageDraft } from "./pages";
import { ShapeRunner } from "./shape-runner";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";
import { buildWidgetRegistry } from "./widgets";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
const types = editorWidgetTypes(registry);
const reviewer = new ShapeRunner({
  size: 1,
  memoryMb: 512,
  rowsMb: 256,
  workerOptions: COMPILED,
});

let t: TestDatabase;
let db: Database;
let workspaceId: string;
let owner: Actor;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await reviewer.close();
  await t?.drop();
});
beforeEach(async () => {
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-10)}`, "XTS");
  const user = await insertUser(db, `owner-${uuidv7()}@ejemplo.test`, OWNER_ROLE);
  owner = await addMember(db, workspaceId, user.id, OWNER_ROLE);
});

const datasetDeps = (): DatasetDeps => ({ db, usageProviders: [pageDatasetUsages] });
const pageDeps = (): PageDeps => ({ db, widgets: registry, reviewer });

type Parameters_ = Parameters<typeof createDataset>[2]["definition"] extends infer D
  ? D extends { parameters?: infer P }
    ? P
    : never
  : never;

const date = (name: string): DatasetColumn => plainColumn(name, "date");
const text = (name: string): DatasetColumn => plainColumn(name, "text");
const amount = (name: string): DatasetColumn => plainColumn(name, "decimal");

async function published(
  columns: DatasetColumn[],
  parameters: Parameters_ = [],
): Promise<EditorDataset> {
  const [c] = await db
    .insert(connection)
    .values({
      workspaceId,
      name: `Source ${uuidv7()}`,
      connectorId: createMemorySqlConnector([createSampleSource()]).manifest.id,
      settingsVersion: 1,
      config: {},
    })
    .returning();
  if (!c) throw new Error("no connection");
  const created = await createDataset(datasetDeps(), owner, {
    workspaceId,
    connectionId: c.id,
    name: "Invented movements",
    query: "select 1",
    definition: { parameters, columns, references: [], summaryOf: null },
  });
  await saveVersion(datasetDeps(), owner, { workspaceId, datasetId: created.id, publish: true });
  const found = await editorDatasets(datasetDeps(), owner, workspaceId);
  const dataset = found.find((d) => d.id === created.id);
  if (!dataset) throw new Error("no dataset");
  return dataset;
}

const propose = (dataset: EditorDataset) => proposePage(types, dataset, (type) => type.name.en);
const first = (pieces: readonly ProposedPiece[]) => pieces.map((piece) => piece.options[0]);
const shown = (pieces: readonly ProposedPiece[]) =>
  pieces.map((piece) => [piece.kind, piece.options[0].type.type]);

/** Publishable as it is, and saved as a new page. */
async function expectPublishable(
  dataset: EditorDataset,
  pieces: readonly ProposedPiece[],
  values: Record<string, unknown> = {},
) {
  const document = proposedDocument("Invented page", dataset, first(pieces), types, values);
  const check = await validatePageDraft(pageDeps(), owner, { workspaceId, document });
  expect(check.problems).toEqual([]);
  expect(check.publishable).toBe(true);
  await createPage(pageDeps(), owner, {
    workspaceId,
    name: "Invented page",
    slug: `p-${uuidv7().slice(-10)}`,
    folder: null,
    icon: null,
    document,
  });
  return document.widgets as { type: string }[];
}

describe("the proposal for a page that starts from a dataset", () => {
  it("proposes figures, how they move, their parts and the rows", async () => {
    const dataset = await published([date("day"), text("region"), amount("sales"), amount("cost")]);
    const pieces = propose(dataset);
    expect(shown(pieces)).toEqual([
      ["indicators", "kpi-row"],
      ["series", "line-chart"],
      ["composition", "donut"],
      ["tables", "table"],
    ]);
    const [figures, series, parts, rows] = first(pieces);
    expect(figures?.columns).toEqual(["sales", "cost"]);
    // Over time by the date, although a text column comes first for the others.
    expect(series?.columns).toEqual(["day", "sales"]);
    expect(parts?.columns).toEqual(["region", "sales"]);
    expect(rows?.columns).toEqual(["day", "region", "sales", "cost"]);
    const widgets = await expectPublishable(dataset, pieces);
    expect(widgets.map((w) => w.type)).toEqual(["kpi-row", "line-chart", "donut", "table"]);
  });

  it("compares by the period of the dataset and asks nothing for it", async () => {
    const dataset = await published(
      [date("created"), date("paid"), amount("sales")],
      [
        {
          type: "date_range",
          name: "period",
          label: null,
          required: true,
          default: null,
          validation: { maxDays: null },
          column: "paid",
        },
      ],
    );
    const pieces = propose(dataset);
    expect(pendingParameters({}, dataset)).toEqual([]);
    // Two periods are only compared by the date the period moves.
    const series = pieces.find((piece) => piece.kind === "series")?.options[0];
    expect(series?.columns).toEqual(["paid", "sales"]);
    await expectPublishable(dataset, pieces);
  });

  it("puts the value written for a required parameter in every piece", async () => {
    const dataset = await published(
      [text("region"), amount("sales")],
      [
        {
          type: "text",
          name: "channel",
          label: null,
          required: true,
          default: null,
          validation: { minLength: null, maxLength: null },
        },
      ],
    );
    expect(pendingParameters({}, dataset).map((p) => p.name)).toEqual(["channel"]);
    await expectPublishable(dataset, propose(dataset), { channel: "web" });
  });

  it("does not say the same parts twice when there is no date", async () => {
    const dataset = await published([text("region"), amount("sales")]);
    expect(shown(propose(dataset)).map(([kind]) => kind)).toEqual([
      "indicators",
      "series",
      "tables",
    ]);
    await expectPublishable(dataset, propose(dataset));
  });

  it("proposes only the rows when no column is declared a measure", async () => {
    // A whole number with nothing declared may identify rows: it is not added up (ADR 0326).
    const dataset = await published([text("name"), plainColumn("code", "integer")]);
    const pieces = propose(dataset);
    expect(shown(pieces)).toEqual([["tables", "table"]]);
    await expectPublishable(dataset, pieces);
  });

  it("proposes what one figure column allows", async () => {
    const dataset = await published([amount("sales")]);
    const pieces = propose(dataset);
    expect(shown(pieces)).toEqual([
      ["indicators", "kpi-row"],
      ["tables", "table"],
    ]);
    await expectPublishable(dataset, pieces);
  });

  it("proposes nothing over a dataset without columns", () => {
    const empty: EditorDataset = { id: uuidv7(), name: "Empty", columns: [], parameters: [] };
    expect(propose(empty)).toEqual([]);
    expect(proposedDocument("Invented page", empty, [], types).widgets).toEqual([]);
  });

  it("keeps every piece within what it holds with 500 columns", async () => {
    const dataset = await published([
      date("day"),
      text("region"),
      ...Array.from({ length: 498 }, (_, i) => amount(`m${i}`)),
    ]);
    const pieces = propose(dataset);
    for (const option of first(pieces)) {
      for (const slot of option.type.data?.slots ?? []) {
        expect(option.choice.fields[slot.name]?.length ?? 0).toBeLessThanOrEqual(slot.max);
      }
    }
    expect(pieces).toHaveLength(4);
    await expectPublishable(dataset, pieces);
  });

  it("every other type offered for a piece is also ready to publish", async () => {
    const dataset = await published([date("day"), text("region"), amount("sales"), amount("cost")]);
    const pieces = propose(dataset);
    expect(pieces.some((piece) => piece.options.length > 1)).toBe(true);
    for (const option of pieces.flatMap((piece) => piece.options)) {
      const document = proposedDocument("Invented page", dataset, [option], types);
      const check = await validatePageDraft(pageDeps(), owner, { workspaceId, document });
      expect(check.problems, option.type.type).toEqual([]);
      expect(check.publishable, option.type.type).toBe(true);
    }
  });
});
