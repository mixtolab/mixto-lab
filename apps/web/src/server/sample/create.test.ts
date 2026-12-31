/**
 * Creating the sample (ADR 0304) with the real database and store: what is left, that it can be
 * asked for twice and that a failure leaves nothing halfway. The people are invented.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilesConnector } from "@mixto/connector-files";
import { createConnectorRegistry } from "@mixto/connectors";
import { createTestContext } from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  closeDatabase,
  connection,
  createDatabase,
  type Database,
  dataset,
  fileUpload,
  materialization,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresMaterializationStore,
  type FileStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LOCALES } from "@/i18n/locales";
import { emptyPageDocument } from "@/lib/page-editor/document";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import type { DatasetDeps } from "../datasets";
import { createPage, deletePage, listPages, pageDatasetUsages } from "../pages";
import { fingerprintKey, runQuery } from "../query-run";
import { STORED_SECRETS_PURPOSE } from "../secrets";
import { ShapeRunner } from "../shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "../test-helpers";
import { compiledWorker, SHAPE_WORKER } from "../testing/compiled-worker";
import { buildWidgetRegistry } from "../widgets";
import { SAMPLE_CONTENT } from "./content";
import { createSample, type SampleDeps } from "./create";
import { sampleDates, sampleFile } from "./file";
import { findSample } from "./find";

const COMPILED = await compiledWorker(SHAPE_WORKER);
const NOW = new Date("2031-05-13T15:00:00Z");
const reviewer = new ShapeRunner({
  size: 1,
  memoryMb: 512,
  rowsMb: 256,
  workerOptions: COMPILED,
});

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let folder: string;
let files: FileStore;
let deps: SampleDeps;
let workspaceId: string;
let owner: Actor;
const roles = new Set<string>();

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  store = createPostgresMaterializationStore({
    pool: db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
    logger: createLogger({ sink: () => {} }),
  });
  folder = await mkdtemp(join(tmpdir(), "mixto-sample-"));
  files = createDiskFileStore(folder);
});

afterAll(async () => {
  await reviewer.close();
  await store?.close();
  await t?.drop();
  // The reading roles belong to the whole server: they are dropped after the database.
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  for (const role of roles) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
  await rm(folder, { recursive: true, force: true });
});

beforeEach(async () => {
  const registry = createConnectorRegistry();
  registry.register(createFilesConnector());
  const logger = createLogger({ sink: () => {} });
  const datasets: DatasetDeps = { db, registry, usageProviders: [pageDatasetUsages] };
  deps = {
    files: roomy({
      db,
      box: createSecretBox({
        keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
        purpose: STORED_SECRETS_PURPOSE,
      }),
      registry,
      network: createTestContext().network,
      logger,
      files,
      store,
      limits: { maxUploadBytes: 50 * 1024 * 1024, maxRows: 1_000_000 },
    }),
    datasets,
    pages: {
      db,
      widgets: buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false }),
      reviewer,
    },
    logger,
    now: () => NOW,
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-10)}`, "USD");
  owner = await person(OWNER_ROLE);
});

async function person(role: string): Promise<Actor> {
  const user = await insertUser(db, `${role}-${uuidv7()}@example.test`, role);
  return addMember(db, workspaceId, user.id, role);
}

/** With two weeks of sales: what is looked at does not depend on how much the file brings. */
const short = (): SampleDeps => ({ ...deps, weeks: 2 });

/** What the workspace has of each thing the sample creates. */
async function left() {
  const [connections, datasets, uploads, tables, pages] = await Promise.all([
    db.select().from(connection).where(eq(connection.workspaceId, workspaceId)),
    db.select().from(dataset).where(eq(dataset.workspaceId, workspaceId)),
    db.select().from(fileUpload).where(eq(fileUpload.workspaceId, workspaceId)),
    db.select().from(materialization).where(eq(materialization.workspaceId, workspaceId)),
    listPages({ db }, owner, workspaceId),
  ]);
  for (const { id } of connections)
    roles.add((await store.placeOf({ workspaceId, connectionId: id })).role);
  return { connections, datasets, uploads, tables, pages };
}

describe("creating the sample", () => {
  it.each(LOCALES)("in %s it leaves a published page over the whole file", async (locale) => {
    const content = SAMPLE_CONTENT[locale];
    const { pageSlug } = await createSample(deps, owner, { workspaceId, locale });
    const found = await left();
    expect(pageSlug).toBe(content.pageSlug);
    expect(found.connections.map((c) => c.name)).toEqual([content.connection]);
    expect(found.tables).toMatchObject([{ tableName: content.table, status: "ready" }]);
    // Publishing checked every reference of the page: datasets, fields and widget types.
    expect(found.pages).toMatchObject([
      { name: content.page, slug: content.pageSlug, published: { number: 1 } },
    ]);

    // The period it opens with adds up to what the file says.
    const [saved] = found.datasets;
    if (!saved) throw new Error("no dataset");
    const { registry, box, network, logger } = deps.files;
    const result = await runQuery(
      {
        db,
        box,
        registry,
        network,
        logger,
        store,
        limits: {
          maxRows: 100_000,
          timeoutMs: 60_000,
          maxResultBytes: 50 * 1024 * 1024,
          maxBytesRead: 10 ** 9,
        },
        fingerprintKey: fingerprintKey("invented-secret-of-the-installation-123456"),
        concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
      },
      owner,
      workspaceId,
      {
        target: { kind: "dataset", datasetId: saved.id, source: "published" },
        params: {},
        origin: "page",
      },
    );
    const dates = sampleDates("2031-05-13", 1);
    const cents = (value: unknown) => Math.round(Number(value) * 100);
    const inFile = sampleFile(content, dates, "USD")
      .trimEnd()
      .split("\n")
      .slice(1)
      .map((line) => line.split(","))
      .filter(([day = ""]) => day >= dates.from && day <= dates.to);
    const at = result.columns.findIndex((c) => c.name === content.columns.sales);
    expect(result.rows).toHaveLength(inFile.length);
    expect(result.rows.reduce((sum, row) => sum + cents(row[at]), 0)).toBe(
      inFile.reduce((sum, row) => sum + cents(row[7]), 0),
    );
  });

  it("asked for twice, the second answer is the page of the first and nothing is added", async () => {
    const first = await createSample(short(), owner, { workspaceId, locale: "es" });
    const before = await left();
    const second = await createSample(short(), owner, { workspaceId, locale: "en" });
    expect(second).toEqual(first);
    expect(await left()).toEqual(before);
  });

  it("two asked for at once leave a single one", async () => {
    const ask = () => createSample(short(), owner, { workspaceId, locale: "es" });
    const [one, other] = await Promise.all([ask(), ask()]);
    expect(one).toEqual(other);
    const found = await left();
    expect(found.pages.map((page) => page.slug)).toEqual([one.pageSlug]);
    expect([found.connections, found.datasets, found.tables].map((list) => list.length)).toEqual([
      1, 1, 1,
    ]);
  });

  it("with its page deleted, another one takes other names and touches nothing of the first", async () => {
    const first = await createSample(short(), owner, { workspaceId, locale: "en" });
    const [page] = (await left()).pages;
    if (!page) throw new Error("no page");
    await deletePage(deps.pages, owner, { workspaceId, pageId: page.id });
    expect(await findSample(db, workspaceId)).toEqual({ pageSlug: null });
    const second = await createSample(short(), owner, { workspaceId, locale: "en" });
    // A deleted page leaves its address free.
    expect(second).toEqual(first);
    const found = await left();
    expect(found.connections.map((c) => c.name).sort()).toEqual([
      "Sample: made-up sales",
      "Sample: made-up sales (2)",
    ]);
    expect(found.tables.map((table) => table.tableName).sort()).toEqual([
      "sample_sales",
      "sample_sales_2",
    ]);
    expect(found.pages.every((page) => page.published !== null)).toBe(true);
    expect(await findSample(db, workspaceId)).toEqual(second);
  });

  it("a page of somebody's own with that name is not the sample", async () => {
    const mine = { workspaceId, name: "Metas del trimestre", slug: "metas-del-trimestre" };
    await createPage(deps.pages, owner, { ...mine, document: emptyPageDocument(mine.name) });
    expect(await findSample(db, workspaceId)).toBeNull();
    const { pageSlug } = await createSample(short(), owner, { workspaceId, locale: "es" });
    expect(pageSlug).toBe("metas-del-trimestre-2");
    expect(await findSample(db, workspaceId)).toEqual({ pageSlug });
  });

  it("if a step fails, nothing is left halfway and the error is the one of that step", async () => {
    const broken: SampleDeps = {
      ...deps,
      weeks: 2,
      pages: { ...deps.pages, reviewer: { review: () => Promise.reject(new Error("no thread")) } },
    };
    await expect(createSample(broken, owner, { workspaceId, locale: "en" })).rejects.toThrow(
      "no thread",
    );
    expect(await left()).toEqual({
      connections: [],
      datasets: [],
      uploads: [],
      tables: [],
      pages: [],
    });
  });

  it("whoever cannot create connections creates nothing", async () => {
    const editor = await person("editor");
    await expect(createSample(deps, editor, { workspaceId, locale: "en" })).rejects.toMatchObject({
      code: "forbidden",
    });
    expect((await left()).connections).toEqual([]);
  });
});
