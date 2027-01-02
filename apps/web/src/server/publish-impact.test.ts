/**
 * What publishing a dataset or a model would stop working (ADR 0358), with a test database and the
 * real check of a page. The data is from a made-up network of weather stations.
 */

import { POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import {
  type Actor,
  type DatasetColumn,
  type DatasetDefinition,
  OWNER_ROLE,
  plainColumn,
  uuidv7,
} from "@mixto/core";
import { emptyDataModel } from "@mixto/core/data-model";
import { parseFormula } from "@mixto/core/formula";
import { connection, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { mockRegistry } from "@mixto/widgets/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createComparisonRule } from "./comparison-rules";
import {
  createDataModel,
  openDataModelDraft,
  publishDataModelVersion,
  saveDataModelDraft,
  saveDataModelVersion,
} from "./data-models";
import { createDataset, openDraft, publishVersion, saveDraft, saveVersion } from "./datasets";
import { createPage, type PageDeps, publishPageVersion } from "./pages";
import { dataModelPublishImpact, datasetPublishImpact } from "./publish-impact";
import { ShapeRunner } from "./shape-runner";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

const COMPILED = await compiledWorker(SHAPE_WORKER);
const reviewer = new ShapeRunner({
  size: 1,
  memoryMb: 512,
  rowsMb: 256,
  workerOptions: COMPILED,
});
const widgets = mockRegistry();

let t: TestDatabase;
let db: Database;
let workspaceId: string;
let owner: Actor;
let readings: string;
let stations: string;

const deps = (more: Partial<PageDeps> = {}): PageDeps => ({ db, widgets, reviewer, ...more });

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
  owner = await person(OWNER_ROLE);
  readings = await publishedDataset("Readings", READINGS);
  stations = await publishedDataset("Stations", [
    plainColumn("id", "text"),
    plainColumn("zone", "text"),
  ]);
});

const READINGS = [
  plainColumn("day", "date"),
  plainColumn("station", "text"),
  plainColumn("warmth", "decimal"),
  plainColumn("rain", "decimal"),
];
const without = (...names: string[]) => READINGS.filter((one) => !names.includes(one.name));

async function person(role: string): Promise<Actor> {
  const user = await insertUser(db, `${role}-${uuidv7()}@example.test`, role);
  return addMember(db, workspaceId, user.id, role);
}

const definitionOf = (
  columns: DatasetColumn[],
  more: Partial<DatasetDefinition> = {},
): DatasetDefinition => ({ parameters: [], columns, references: [], summaryOf: null, ...more });

async function publishedDataset(name: string, columns: DatasetColumn[]): Promise<string> {
  const [source] = await db
    .insert(connection)
    .values({
      workspaceId,
      name: `Source ${uuidv7()}`,
      connectorId: createMemorySqlConnector([createSampleSource()]).manifest.id,
      settingsVersion: 1,
      config: {},
    })
    .returning();
  const { id } = await createDataset({ db }, owner, {
    workspaceId,
    connectionId: source?.id ?? "",
    name,
    query: "select 1",
    definition: definitionOf(columns),
  });
  await saveVersion({ db }, owner, { workspaceId, datasetId: id, publish: true });
  return id;
}

/** Leaves those columns in the draft of the owner, without publishing them. */
async function draftColumns(datasetId: string, columns: DatasetColumn[]) {
  const target = { workspaceId, datasetId };
  const { revision } = await openDraft({ db }, owner, target);
  await saveDraft({ db }, owner, {
    ...target,
    query: `select ${columns.length}`,
    definition: definitionOf(columns),
    expectedRevision: revision,
  });
  return target;
}

const formula = (text: string) => {
  const parsed = parseFormula(text, { kind: "model" });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problem));
  return { value: { kind: "formula", formula: parsed.formula } };
};
const gathered = (column: string, label?: string) => ({
  table: "readings",
  value: { kind: "aggregate", agg: "sum", column },
  ...(label === undefined ? {} : { label }),
});
const network = (measures: Record<string, unknown> = {}) => ({
  schemaVersion: 2,
  ...emptyDataModel(),
  tables: {
    readings: { datasetId: readings, kind: "rows" },
    stations: { datasetId: stations, kind: "rows", key: ["id"], label: "Stations" },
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
  dimensions: { zone: { table: "stations", column: "zone", label: "Zone" } },
  measures: {
    warmth: gathered("warmth", "Warmth"),
    rain: gathered("rain", "Rain"),
    ratio: { ...formula("[rain] / [warmth]"), label: "Ratio" },
    ...measures,
  },
});

async function publishedModel(document: unknown = network()): Promise<string> {
  const model = await createDataModel({ db }, owner, { workspaceId, name: "Weather" });
  await draftModel(model.id, document);
  await saveDataModelVersion(modelDeps(), owner, { workspaceId, modelId: model.id, publish: true });
  return model.id;
}
async function draftModel(modelId: string, document: unknown) {
  const target = { workspaceId, modelId };
  const { revision } = await openDataModelDraft({ db }, owner, target);
  await saveDataModelDraft({ db }, owner, { ...target, document, expectedRevision: revision });
  return target;
}

const box = (y: number) => ({ x: 0, y, w: 12, h: 4 });
const place = (y: number) => ({ phone: box(y), tablet: box(y), desktop: box(y) });
const ofDataset = (id: string, y: number, column: string, more: Record<string, unknown> = {}) => ({
  id,
  type: "text",
  typeVersion: 1,
  layout: place(y),
  options: { text: "Readings" },
  data: { dataset: "readings", params: {}, slots: { values: [column] } },
  ...more,
});
const ofModel = (id: string, y: number, measure: string, more: Record<string, unknown> = {}) => ({
  id,
  type: "table",
  typeVersion: 1,
  layout: place(y),
  options: {},
  modelData: {
    model: "weather",
    measures: [measure],
    by: [{ dimension: "zone" }],
    slots: { rows: ["zone"], values: [measure] },
  },
  ...more,
});

async function newPage(
  name: string,
  parts: Record<string, unknown>[],
  {
    model,
    publish = true,
    variables = {},
  }: { model?: string; publish?: boolean; variables?: Record<string, unknown> } = {},
) {
  const { page, version } = await createPage(deps(), owner, {
    workspaceId,
    name,
    slug: `page-${uuidv7()}`,
    document: {
      schemaVersion: 2,
      title: name,
      datasets: { readings: { id: readings } },
      models: model === undefined ? {} : { weather: { id: model } },
      variables,
      widgets: parts,
    },
  });
  if (publish) {
    const target = { workspaceId, pageId: page.id, versionId: version.id };
    await publishPageVersion(deps(), owner, target);
  }
  return page.id;
}

const modelDeps = () => ({ db, dialectOf: () => POSTGRES_MANIFEST.dialect });
const NOTHING = { complete: true, broken: [], readers: [] };
const TEXT = widgets.get("text")?.manifest.name;
const TABLE = widgets.get("table")?.manifest.name;

describe("publishing a dataset", () => {
  it("says which metrics and which widgets lose what they use, and by what name", async () => {
    const model = await publishedModel();
    const page = await newPage(
      "Board",
      [
        ofDataset("a", 0, "warmth", { title: "Heat by day" }),
        ofDataset("b", 4, "rain"),
        ofModel("c", 8, "ratio"),
        ofModel("d", 12, "rain", { title: "Rain by zone" }),
      ],
      { model },
    );
    const target = await draftColumns(readings, without("warmth"));

    expect(await datasetPublishImpact(deps(), owner, target)).toEqual({
      complete: true,
      broken: [
        {
          kind: "data_model",
          id: model,
          name: "Weather",
          pieces: [
            { title: "Warmth", type: null, missing: ["warmth"] },
            { title: "Ratio", type: null, missing: ["warmth"] },
          ],
        },
        {
          kind: "page",
          id: page,
          name: "Board",
          pieces: [
            { title: "Heat by day", type: TEXT, missing: ["warmth"] },
            { title: null, type: TABLE, missing: ["Ratio"] },
          ],
        },
      ],
      readers: [],
    });
  });

  it("taking away a calculated column says it like any other", async () => {
    const parsed = parseFormula("[rain] * 2", { kind: "dataset", isMeasure: () => false });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problem));
    const twice: DatasetColumn = { ...plainColumn("twice", "decimal"), formula: parsed.formula };
    const target = await draftColumns(readings, [...READINGS, twice]);
    await saveVersion({ db }, owner, { ...target, publish: true });
    const model = await publishedModel(network({ twice: gathered("twice", "Twice") }));
    expect(await datasetPublishImpact(deps(), owner, target)).toEqual(NOTHING);

    await draftColumns(readings, READINGS);
    expect((await datasetPublishImpact(deps(), owner, target)).broken).toMatchObject([
      { id: model, pieces: [{ title: "Twice", type: null, missing: ["twice"] }] },
    ]);
  });

  it("a relationship that breaks takes the cut it leads to", async () => {
    const model = await publishedModel();
    await newPage("Board", [ofModel("a", 0, "rain")], { model });
    const target = await draftColumns(readings, without("station"));
    const { broken } = await datasetPublishImpact(deps(), owner, target);
    expect(broken.map((one) => one.pieces)).toEqual([
      [{ title: "readings – Stations", type: null, missing: ["station"] }],
      [{ title: null, type: TABLE, missing: ["Zone"] }],
    ]);
  });

  it("says nothing of what keeps working, nor of what was already broken", async () => {
    const model = await publishedModel();
    await newPage("Board", [ofDataset("a", 0, "warmth"), ofModel("b", 4, "rain")], { model });
    const target = { workspaceId, datasetId: readings };
    // The same as what is published, without a draft of one's own.
    expect(await datasetPublishImpact(deps(), owner, target)).toEqual(NOTHING);
    await draftColumns(readings, [...READINGS, plainColumn("wind", "decimal")]);
    expect(await datasetPublishImpact(deps(), owner, target)).toEqual(NOTHING);

    await draftColumns(readings, without("warmth"));
    await saveVersion({ db }, owner, { ...target, publish: true });
    // `warmth` is already missing: only what falls from here on is said.
    await draftColumns(readings, without("warmth", "rain"));
    const { broken } = await datasetPublishImpact(deps(), owner, target);
    expect(broken.map((one) => one.pieces.map((piece) => piece.missing))).toEqual([
      [["rain"]],
      [["Rain"]],
    ]);
  });

  it("going back to an old version is looked at with that version", async () => {
    await draftColumns(readings, [...READINGS, plainColumn("wind", "decimal")]);
    const target = { workspaceId, datasetId: readings };
    const { version } = await saveVersion({ db }, owner, { ...target, publish: true });
    await newPage("Board", [ofDataset("a", 0, "wind", { title: "Wind" })]);
    const [first] = await db.query.datasetVersion.findMany({
      where: (row, { and, eq }) => and(eq(row.datasetId, readings), eq(row.number, 1)),
    });
    const versionId = first?.id ?? "";
    const { broken } = await datasetPublishImpact(deps(), owner, { ...target, versionId });
    expect(broken).toMatchObject([{ pieces: [{ title: "Wind", missing: ["wind"] }] }]);
    expect(await datasetPublishImpact(deps(), owner, { ...target, versionId: version.id })).toEqual(
      NOTHING,
    );
    // Nothing was published on asking.
    await publishVersion({ db }, owner, { ...target, versionId: version.id });
  });

  it("looks at the last version of a page that was never published", async () => {
    await newPage("Unfinished", [ofDataset("a", 0, "warmth")], { publish: false });
    const target = await draftColumns(readings, without("warmth"));
    const { broken } = await datasetPublishImpact(deps(), owner, target);
    expect(broken).toMatchObject([{ kind: "page", name: "Unfinished" }]);
  });

  it("the datasets that read from it are named when it loses a column, not when it gains one", async () => {
    const { id: reader } = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: null,
      name: "By month",
      query: "select sum(warmth) as warmth from readings",
      definition: definitionOf([plainColumn("warmth", "decimal")], {
        references: [{ name: "readings", datasetId: readings }],
      }),
    });
    await saveVersion({ db }, owner, { workspaceId, datasetId: reader });
    const target = await draftColumns(readings, [...READINGS, plainColumn("wind", "decimal")]);
    expect(await datasetPublishImpact(deps(), owner, target)).toEqual(NOTHING);
    await draftColumns(readings, without("warmth"));
    expect((await datasetPublishImpact(deps(), owner, target)).readers).toEqual([
      { id: reader, name: "By month" },
    ]);
  });

  it("the calendar of a comparison rule reaches the pages that name the rule", async () => {
    const calendar = await publishedDataset("Days", [
      plainColumn("day", "date"),
      plainColumn("same_day", "date"),
    ]);
    await createComparisonRule({ db }, owner, {
      workspaceId,
      name: "same_day",
      alignment: {
        kind: "calendar",
        datasetId: calendar,
        dateColumn: "day",
        compareColumn: "same_day",
      },
    });
    const target = await draftColumns(calendar, [plainColumn("day", "date")]);
    // No page names it yet.
    expect(await datasetPublishImpact(deps(), owner, target)).toEqual(NOTHING);
    const against = { kind: "rule", name: "same_day" };
    await newPage("Board", [ofDataset("a", 0, "warmth", { title: "Heat" })], {
      variables: { against: { type: "comparison", default: against } },
    });
    // It is in no widget: the page is said all the same.
    expect((await datasetPublishImpact(deps(), owner, target)).broken).toMatchObject([
      { kind: "page", name: "Board", pieces: [] },
    ]);
  });

  it("what whoever asks cannot see goes without its name, and is still counted", async () => {
    const model = await publishedModel();
    await newPage("Board", [ofModel("a", 0, "warmth")], { model });
    const target = await draftColumns(readings, without("warmth"));
    const { versionId } = await saveVersion({ db }, owner, { ...target, publish: false }).then(
      ({ version }) => ({ versionId: version.id }),
    );
    const blind: Actor = { ...owner, permissions: ["query.edit"] };
    const { broken } = await datasetPublishImpact(deps(), blind, { ...target, versionId });
    expect(broken).toMatchObject([
      { kind: "data_model", name: "Weather" },
      { kind: "page", id: "", name: "", pieces: [] },
    ]);
  });

  it("whoever only looks cannot ask, and another workspace does not find it", async () => {
    const target = { workspaceId, datasetId: readings };
    const viewer = await person("viewer");
    await expect(datasetPublishImpact(deps(), viewer, target)).rejects.toMatchObject({
      code: "forbidden",
    });
    const elsewhere = await insertWorkspace(db, `ws-${uuidv7().slice(-10)}`, "XTS");
    await expect(
      datasetPublishImpact(deps(), owner, { ...target, workspaceId: elsewhere }),
    ).rejects.toMatchObject({ code: expect.stringMatching(/forbidden|not_found/) });
  });

  it("if the check of a page has no room, it says it did not look at everything", async () => {
    await newPage("Board", [ofDataset("a", 0, "warmth")]);
    const target = await draftColumns(readings, without("warmth"));
    const down = new ShapeRunner({
      size: 1,
      memoryMb: 512,
      rowsMb: 256,
      workerOptions: { execArgv: ["--import", "file:///does-not-exist/loader.mjs"] },
    });
    try {
      const impact = await datasetPublishImpact(deps({ reviewer: down }), owner, target);
      expect(impact.complete).toBe(false);
    } finally {
      await down.close();
    }
  });
});

describe("publishing a model", () => {
  it("says which widgets ask for a metric it no longer has", async () => {
    const model = await publishedModel();
    const page = await newPage("Board", [ofModel("a", 0, "warmth"), ofModel("b", 4, "rain")], {
      model,
    });
    const { measures, ...rest } = network();
    const { warmth: _warmth, ratio: _ratio, ...kept } = measures as Record<string, unknown>;
    const target = await draftModel(model, { ...rest, measures: kept });
    expect(await dataModelPublishImpact(deps(), owner, target)).toEqual({
      complete: true,
      broken: [
        {
          kind: "page",
          id: page,
          name: "Board",
          pieces: [{ title: null, type: TABLE, missing: ["warmth"] }],
        },
      ],
      readers: [],
    });
  });

  it("says nothing of a metric that is added, nor of a model nobody uses", async () => {
    const model = await publishedModel();
    const target = await draftModel(model, network({ drizzle: gathered("rain") }));
    expect(await dataModelPublishImpact(deps(), owner, target)).toEqual(NOTHING);
    await newPage("Board", [ofModel("a", 0, "warmth")], { model });
    expect(await dataModelPublishImpact(deps(), owner, target)).toEqual(NOTHING);
    const { version } = await saveDataModelVersion(modelDeps(), owner, {
      ...target,
      publish: false,
    });
    const named = { ...target, versionId: version.id };
    expect(await dataModelPublishImpact(deps(), owner, named)).toEqual(NOTHING);
    await publishDataModelVersion(modelDeps(), owner, named);
  });
});
