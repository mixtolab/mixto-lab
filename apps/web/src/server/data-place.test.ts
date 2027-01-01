/**
 * The one place for data (ADR 0389): what each person sees of the sources, the tables and the
 * models of a workspace. The data is from a made-up library.
 */
import { randomBytes } from "node:crypto";
import { createConnectorRegistry } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  type DatasetDefinition,
  OWNER_ROLE,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { emptyDataModel } from "@mixto/core/data-model";
import {
  connection,
  type Database,
  dataset,
  datasetSaved,
  page,
  pageVersion,
  queryRun,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDataModel,
  openDataModelDraft,
  saveDataModelDraft,
  saveDataModelVersion,
} from "./data-models";
import { dataPlace } from "./data-place";
import { observeResultSchema } from "./dataset-schema";
import { createDataset, saveVersion } from "./datasets";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";

const registry = createConnectorRegistry();
const connector = createMemorySqlConnector([createSampleSource()]);
registry.register(connector);
const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const { network } = createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } });
const logger = createLogger({ level: "error", sink: () => {} });
const NOW = new Date("2026-03-05T12:00:00Z");

let t: TestDatabase;
let db: Database;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
let viewer: Actor;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

const person = async (space: string, role: string): Promise<Actor> => {
  const { id } = await insertUser(db, `${role}-${uuidv7()}@ejemplo.test`, role);
  return addMember(db, space, id, role);
};

beforeEach(async () => {
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-10)}`, "XTS");
  [owner, editor, viewer] = await Promise.all([
    person(workspaceId, OWNER_ROLE),
    person(workspaceId, "editor"),
    person(workspaceId, "viewer"),
  ]);
});

const see = (who: Actor, space = workspaceId) =>
  dataPlace(
    {
      datasets: { db, registry, usageProviders: [] },
      models: { db, dialectOf: () => connector.manifest.dialect },
      connections: { db, box, registry, network, logger },
    },
    who,
    space,
    "es",
    NOW,
  );

async function source(name: string, values: Partial<typeof connection.$inferInsert> = {}) {
  const [row] = await db
    .insert(connection)
    .values({
      workspaceId,
      name,
      connectorId: connector.manifest.id,
      settingsVersion: 1,
      config: {},
      ...values,
    })
    .returning({ id: connection.id });
  if (!row) throw new Error("no connection");
  return row.id;
}

async function table(
  name: string,
  connectionId: string | null,
  {
    publish = true,
    from = {},
    columns = [plainColumn("code", "integer"), plainColumn("title", "text")],
  }: {
    publish?: boolean;
    from?: Record<string, string>;
    columns?: DatasetDefinition["columns"];
  } = {},
): Promise<string> {
  const deps = { db, registry, usageProviders: [] };
  const { id } = await createDataset(deps, owner, {
    workspaceId,
    connectionId,
    name,
    query: "select 1",
    definition: {
      parameters: [],
      columns,
      references: Object.entries(from).map(([alias, datasetId]) => ({ name: alias, datasetId })),
      summaryOf: null,
    },
  });
  if (publish) await saveVersion(deps, owner, { workspaceId, datasetId: id, publish: true });
  return id;
}

const over = (datasetId: string) => ({
  ...emptyDataModel(),
  schemaVersion: 1,
  tables: { books: { datasetId, kind: "rows" } },
  measures: { books: { table: "books", value: { kind: "aggregate", agg: "count_rows" } } },
});

async function model(who: Actor, name: string, document: unknown, publish: boolean) {
  const { id: modelId } = await createDataModel({ db }, who, { workspaceId, name });
  const target = { workspaceId, modelId };
  const { revision } = await openDataModelDraft({ db }, who, target);
  await saveDataModelDraft({ db }, who, { ...target, document, expectedRevision: revision });
  if (publish) {
    await saveDataModelVersion({ db, dialectOf: () => connector.manifest.dialect }, who, {
      ...target,
      publish: true,
    });
  }
  return modelId;
}

/** A page whose pieces draw these measures of a model. */
async function drawing(name: string, modelId: string, measures: string[], publish: boolean) {
  const [made] = await db
    .insert(page)
    .values({ workspaceId, name, slug: `p-${uuidv7().slice(-12)}` })
    .returning({ id: page.id });
  if (!made) throw new Error("no page");
  const [version] = await db
    .insert(pageVersion)
    .values({
      workspaceId,
      pageId: made.id,
      number: 1,
      schemaVersion: 1,
      document: {
        schemaVersion: 1,
        models: { library: { id: modelId.toUpperCase() } },
        widgets: [{ id: "a", nested: [{ modelData: { model: "library", measures } }] }],
      },
      datasetIds: [],
      authorId: owner.userId,
    })
    .returning({ id: pageVersion.id });
  if (publish && version) {
    await db.update(page).set({ publishedVersionId: version.id }).where(eq(page.id, made.id));
  }
  return made.id;
}

describe("the sources", () => {
  it("says how each one answered to whoever connects them, and only its name to who writes queries", async () => {
    const at = new Date("2026-03-05T11:00:00Z");
    await source("Archive", { lastTestedAt: at, lastTestOk: false });
    await source("Bodega", { connectorId: "gone-connector" });
    const seen = async (who: Actor) =>
      (await see(who)).sources.map(({ name, installed, test }) => [name, installed, test]);
    expect(await seen(owner)).toEqual([
      ["Archive", true, { at: at.toISOString(), ok: false }],
      ["Bodega", false, null],
    ]);
    expect(await seen(editor)).toEqual([
      ["Archive", true, null],
      ["Bodega", false, null],
    ]);
  });

  it("shows nothing to whoever only reads pages, nor what is of another workspace", async () => {
    const id = await table("Books", await source("Archive"));
    await model(owner, "Library", over(id), true);
    expect(await see(viewer)).toEqual({ sources: [], tables: [], models: [] });
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-10)}`, "XTS");
    expect(await see(await person(other, OWNER_ROLE), other)).toEqual({
      sources: [],
      tables: [],
      models: [],
    });
  });
});

describe("the tables", () => {
  it("says which source each one comes from, also the ones made from others", async () => {
    const [archive, desk] = [await source("Archive"), await source("Desk")];
    const books = await table("Books", archive);
    const loans = await table("Loans", desk);
    // One made from others reads what is saved of them.
    await db.insert(datasetSaved).values(
      [books, loans].map((datasetId) => ({
        datasetId,
        workspaceId,
        enabled: true,
        fallback: "source" as const,
      })),
    );
    await table("Both", null, { from: { books, loans } });
    const { tables } = await see(editor);
    const from = new Map(tables.map((one) => [one.name, [...one.sources].sort()]));
    expect(from.get("Books")).toEqual([archive]);
    expect(from.get("Loans")).toEqual([desk]);
    expect(from.get("Both")).toEqual([archive, desk].sort());
  });

  it("brings the columns of what is published, and says what is not", async () => {
    const archive = await source("Archive");
    await table("Books", archive);
    await table("Draft", archive, { publish: false });
    const { tables } = await see(owner);
    expect(
      tables.map(({ name, published, columns }) => [
        name,
        published,
        columns?.map((column) => column.name) ?? null,
      ]),
    ).toEqual([
      ["Books", true, ["code", "title"]],
      ["Draft", false, null],
    ]);
  });

  it("does not know the columns of one that was published before it was read", async () => {
    await table("Unread", await source("Archive"), { columns: [] });
    expect((await see(owner)).tables[0]).toMatchObject({ published: true, columns: null });
  });

  it("says which columns no longer come", async () => {
    const id = await table("Books", await source("Archive"));
    const [row] = await db
      .select({ version: dataset.publishedVersionId })
      .from(dataset)
      .where(eq(dataset.id, id));
    if (!row?.version) throw new Error("not published");
    await observeResultSchema({ db, logger }, owner, {
      workspaceId,
      datasetId: id,
      version: {
        id: row.version,
        number: 1,
        columns: [plainColumn("code", "integer"), plainColumn("title", "text")],
      },
      hidden: [],
      measured: [{ name: "code", type: "integer" }],
    });
    expect((await see(owner)).tables[0]?.lost).toEqual([{ name: "title", label: "title" }]);
  });

  it("counts what each person received the last time, and not what another one did", async () => {
    const id = await table("Books", await source("Archive"));
    const received = (
      who: Actor,
      minutes: number,
      rowCount: number,
      rest: Partial<typeof queryRun.$inferInsert> = {},
    ) =>
      db.insert(queryRun).values({
        workspaceId,
        userId: who.userId,
        origin: "editor",
        datasetId: id,
        datasetVersion: 1,
        status: "succeeded",
        durationMs: 5,
        rowCount,
        createdAt: new Date(NOW.getTime() - minutes * 60_000),
        ...rest,
      });
    await received(owner, 30, 900);
    await received(owner, 20, 1000, { truncatedBy: "rows" });
    // A draft that is being written says nothing of what is published, and neither does a piece.
    await received(owner, 10, 3, { datasetVersion: null });
    await received(owner, 5, 7, { origin: "page" });
    const rows = async (who: Actor) => (await see(who)).tables[0]?.rows;
    expect(await rows(owner)).toEqual({ count: 1000, more: true });
    expect(await rows(editor)).toBeNull();
    await received(editor, 1, 12);
    expect(await rows(editor)).toEqual({ count: 12, more: false });
    expect(await rows(owner)).toEqual({ count: 1000, more: true });
  });
});

describe("the models", () => {
  it("shows what is published, and a draft only to whoever writes it", async () => {
    const id = await table("Books", await source("Archive"));
    await model(owner, "Library", over(id), true);
    await model(owner, "Trial", over(id), false);
    const seen = async (who: Actor) =>
      (await see(who)).models.map(({ name, published, document }) => [
        name,
        published,
        document === null ? null : Object.keys(document.tables),
      ]);
    expect(await seen(owner)).toEqual([
      ["Library", true, ["books"]],
      ["Trial", false, ["books"]],
    ]);
    expect(await seen(editor)).toEqual([
      ["Library", true, ["books"]],
      ["Trial", false, null],
    ]);
  });

  it("says in which pages each one is, and which measures they draw", async () => {
    const id = await table("Books", await source("Archive"));
    const library = await model(owner, "Library", over(id), true);
    await model(owner, "Unused", over(id), true);
    const reading = await drawing("Reading", library, ["books"], true);
    const wall = await drawing("Wall", library, ["books", "loans"], false);
    await drawing("Empty", library, [], true);
    const gone = await drawing("Gone", library, ["books"], true);
    await db.update(page).set({ deletedAt: NOW }).where(eq(page.id, gone));
    const { models } = await see(editor);
    const byName = new Map(models.map((one) => [one.name, one]));
    expect(byName.get("Library")?.pages.total).toBe(3);
    expect(byName.get("Library")?.pages.seen.map((one) => one.id)).toEqual(
      expect.arrayContaining([reading, wall]),
    );
    expect(byName.get("Library")?.asked).toEqual({ books: 2, loans: 1 });
    expect(byName.get("Unused")).toMatchObject({ pages: { seen: [], total: 0 }, asked: {} });
  });
});
