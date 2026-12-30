/**
 * The datasets of a page wait for each other (ADR 0309): with the page door, the query engine, its
 * cache and the thread group. What is tested, with only one person looking:
 *
 * - a page whose results do not fit together in memory gets all its figures, and none is rejected;
 * - what a result weighed is remembered: the next time, the source answers once per dataset;
 * - waiting for one's own work, for room or for a thread, does not run out;
 * - the one that would not fit even alone says so, and the others come out.
 *
 * The group has a thread and room for a MiB of rows, and each large dataset weighs more than half:
 * the same as three results of 100,000 rows in the 96 MiB of the small size. The stores and the
 * sales are made up.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnectorRegistry } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  type MemorySource,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
  SAMPLE_PORT,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  OWNER_ROLE,
  type PageWidget,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import type { Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createResultCache,
  type FileStore,
} from "@mixto/platform";
import { resultMemoryBytes } from "@mixto/query";
import { mockRegistry } from "@mixto/widgets/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WidgetDataPart } from "@/lib/viewer/protocol";
import { setDatasetCachePolicy } from "./cache-settings";
import { createConnection } from "./connections";
import { createDataset, saveVersion } from "./datasets";
import { pageDataProvider } from "./page-data";
import { openPageData } from "./page-viewer";
import { createPage, publishPageVersion } from "./pages";
import { fingerprintKey, type QueryRunDeps } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, type ShapeRunnerOptions, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

const MIB = 1024 * 1024;
const COLUMNS = [
  { name: "tienda", type: "text" as const },
  { name: "momento", type: "datetime" as const },
  { name: "monto", type: "decimal" as const },
  { name: "meta", type: "decimal" as const },
];
const table = (name: string, rows: number) => ({
  path: ["tienda", name],
  kind: "table" as const,
  columns: COLUMNS,
  rows: Array.from({ length: rows }, (_, i) => [
    `Tienda ${i % 7}`,
    new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString().replace(".000", ""),
    `${i % 1000}.${String(i % 100).padStart(2, "0")}`,
    "2.50",
  ]),
});
/** Between half a MiB and one: in the group of these tests, two do not fit together. */
const LARGE = table("grande", 2_000);
/** More than a MiB: it does not fit even alone. */
const HUGE = table("enorme", 6_000);
const EMPTY = table("vacia", 0);
const ONE = table("una", 1);
/** The sum of `monto`, in cents so that it is exact. */
const totalOf = ({ rows }: typeof LARGE): string => {
  const cents = rows.reduce((sum, row) => sum + Math.round(Number(row[2]) * 100), 0);
  return (cents / 100).toFixed(2);
};

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const LOADER = await compiledWorker(SHAPE_WORKER);

let t: TestDatabase;
let db: Database;
let dir: string;
let files: FileStore;
let source: MemorySource;
let workspaceId: string;
let ana: Actor;

beforeAll(async () => {
  // If this were not so, the tests below would prove nothing.
  const weight = resultMemoryBytes({ rows: LARGE.rows });
  expect(weight).toBeGreaterThan(MIB / 2);
  expect(weight).toBeLessThan(MIB);
  t = await createTestDatabase();
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-turnos-"));
  files = createDiskFileStore(dir);
});
afterAll(async () => {
  await t?.drop();
  await rm(dir, { recursive: true, force: true });
});

const runners: ShapeRunner[] = [];
/** The small size, with room for a MiB of rows. */
function runnerOf(options: Partial<ShapeRunnerOptions> = {}): ShapeRunner {
  const pool = shapePoolOf({ INSTALLATION_SIZE: "small" });
  const runner = new ShapeRunner({ ...pool, rowsMb: 1, workerOptions: LOADER, ...options });
  runners.push(runner);
  return runner;
}

beforeEach(async () => {
  source = createSampleSource({ tables: [LARGE, HUGE, EMPTY, ONE] });
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const user = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`);
  ana = await addMember(db, workspaceId, user.id, OWNER_ROLE);
});
afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.close()));
});

function instance(): QueryRunDeps {
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([source]));
  const cache = createPostgresCache(db);
  const maxAgeMs = 24 * 3600_000;
  const pollMs = { min: 10, max: 50 };
  return {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    limits: { maxRows: 100_000, timeoutMs: 10_000, maxResultBytes: 8 * MIB, maxBytesRead: 1e9 },
    concurrency: { maxConcurrent: 6, maxWaiting: 16, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    queryCache: {
      results: createResultCache({ cache, files, inlineMaxBytes: 256 * 1024, maxAgeMs, pollMs }),
      cache,
      installation: { kind: "none" },
      maxAgeMs,
      now: () => new Date(),
    },
  };
}

/** A dataset over a whole table, each with its own connection. */
async function datasetOf({ path }: typeof LARGE, cached = false): Promise<string> {
  const connection = await createConnection(roomy(instance()), ana, {
    workspaceId,
    name: `Tienda ${uuidv7().slice(-6)}`,
    connectorId: "memory-sql",
    config: { host: SAMPLE_HOST, port: SAMPLE_PORT, user: "lectora", password: SAMPLE_PASSWORD },
  });
  const { id: datasetId } = await createDataset({ db }, ana, {
    workspaceId,
    connectionId: connection.id,
    name: `Ventas ${uuidv7().slice(-6)}`,
    query: `select * from "${path[0]}"."${path[1]}"`,
    definition: {
      parameters: [],
      columns: COLUMNS.map(({ name, type }) => plainColumn(name, type)),
      references: [],
      summaryOf: null,
    },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId, publish: true });
  if (cached) {
    const deps = { db, installation: { kind: "none" as const } };
    const policy = { kind: "duration" as const, seconds: 3600 };
    await setDatasetCachePolicy(deps, ana, { workspaceId, datasetId }, policy);
  }
  return datasetId;
}

type Data = NonNullable<PageWidget["data"]>;
const total = (dataset: string, more: Partial<Data> = {}): Data => ({
  dataset,
  params: {},
  shape: { measures: [{ name: "venta", agg: "sum", field: "monto" }] },
  slots: { value: ["venta"] },
  ...more,
});

/** Publishes a page with a card per data and opens it as the route does. */
async function pageOf(datasets: Record<string, string>, data: readonly Data[]) {
  const deps = { db, widgets: mockRegistry(), reviewer: runnerOf() };
  const widgets = data.map((binding, i) => {
    const at = { x: 0, y: i * 2, w: 3, h: 2 };
    const layout = { phone: at, tablet: at, desktop: at };
    return { id: `w${i}`, type: "kpi-card", typeVersion: 1, layout, options: {}, data: binding };
  });
  const made = await createPage(deps, ana, {
    workspaceId,
    name: "Tablero",
    slug: `tablero-${uuidv7().slice(-12)}`,
    document: {
      schemaVersion: 1,
      title: "Ventas del mes",
      datasets: Object.fromEntries(Object.entries(datasets).map(([key, id]) => [key, { id }])),
      variables: {},
      widgets,
    },
  });
  const target = { workspaceId, pageId: made.page.id };
  await publishPageVersion(deps, ana, { ...target, versionId: made.version.id });
  const asked = { versionId: made.version.id, widgets: widgets.map(({ id }) => id) };
  return openPageData(deps, ana, target, asked);
}

type OpenPage = Awaited<ReturnType<typeof pageOf>>;
const partsOf = (page: OpenPage, runner: ShapeRunner, signal?: AbortSignal) =>
  pageDataProvider(instance(), ana, workspaceId, {
    parallel: 6,
    registerDenied: () => {},
    runner,
    signal,
  })(page);

/** What each widget shows: its rows, or its error. */
async function look(page: OpenPage, runner: ShapeRunner): Promise<Record<string, unknown>> {
  const parts: WidgetDataPart[] = [];
  for await (const part of partsOf(page, runner)) parts.push(part);
  parts.sort((a, b) => a.widget.localeCompare(b.widget));
  return Object.fromEntries(
    parts.map((part) => [part.widget, part.status === "ok" ? part.data.main.rows : part]),
  );
}

/** A page with a card over each of so many large datasets. */
async function largePage(count: number, cached = false): Promise<OpenPage> {
  const names = Array.from({ length: count }, (_, i) => `d${i}`);
  const ids = await Promise.all(names.map(() => datasetOf(LARGE, cached)));
  const datasets = Object.fromEntries(names.map((name, i) => [name, ids[i] ?? ""]));
  const shapes = names.map((name) => total(name));
  return pageOf(datasets, shapes);
}
const figures = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`w${i}`, [[totalOf(LARGE)]]]));

describe("the results of a page that do not fit together", () => {
  it("come out one after another, and none is rejected", async () => {
    const runner = runnerOf();
    expect(await look(await largePage(4), runner)).toEqual(figures(4));
    expect(runner.reservedBytes()).toBe(0);
  });

  it("are asked of the source once each the next time: what they weigh is already known", async () => {
    const page = await largePage(3);
    const runner = runnerOf();
    await look(page, runner);
    const before = source.activity.queries;
    expect(await look(page, runner)).toEqual(figures(3));
    expect(source.activity.queries - before).toBe(3);
  });

  it("with a saved copy, are read again from it and not from the source", async () => {
    const runner = runnerOf();
    expect(await look(await largePage(3, true), runner)).toEqual(figures(3));
    expect(source.activity.queries).toBe(3);
  });

  it("do not hold back the light ones, nor those without rows", async () => {
    const [d0, d1, empty, one] = await Promise.all([
      datasetOf(LARGE),
      datasetOf(LARGE),
      datasetOf(EMPTY),
      datasetOf(ONE),
    ]);
    const datasets = { d0, d1, empty, one };
    const page = await pageOf(datasets, [total("d0"), total("d1"), total("empty"), total("one")]);
    const runner = runnerOf();
    const all = { ...figures(2), w2: [[null]], w3: [["0.00"]] };
    expect(await look(page, runner)).toEqual(all);
    // The second time the two large ones go in turns. The first is held until the light ones come
    // out: they do not wait for it, however long it takes, and the second has not started.
    let release = () => {};
    const lightOnesOut = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = runner.run.bind(runner);
    let started = 0;
    vi.spyOn(runner, "run").mockImplementation(async (job, ...rest) => {
      if (job.input.rows.length === LARGE.rows.length) {
        started += 1;
        await lightOnesOut;
      }
      return run(job, ...rest);
    });
    const before = source.activity.queries;
    const order: string[] = [];
    for await (const { widget } of partsOf(page, runner)) {
      order.push(widget);
      if (order.length < 2) continue;
      if (order.length === 2) expect(started).toBeLessThan(2);
      release();
    }
    expect(order.slice(0, 2).toSorted()).toEqual(["w2", "w3"]);
    expect(order.slice(2)).toEqual(["w0", "w1"]);
    expect(source.activity.queries - before).toBe(4);
  });

  it("are also compared, each when it is its turn", async () => {
    const compare = { against: { kind: "measure" as const, field: "objetivo" } };
    const shape: Data["shape"] = {
      measures: [
        { name: "venta", agg: "sum", field: "monto" },
        { name: "objetivo", agg: "sum", field: "meta" },
      ],
    };
    const ids = await Promise.all([datasetOf(LARGE), datasetOf(LARGE), datasetOf(LARGE)]);
    const datasets = { d0: ids[0], d1: ids[1], d2: ids[2] };
    const data = Object.keys(datasets).map((name) => total(name, { shape, compare }));
    const parts: WidgetDataPart[] = [];
    for await (const part of partsOf(await pageOf(datasets, data), runnerOf())) parts.push(part);
    expect(parts).toHaveLength(3);
    for (const part of parts) {
      expect(part).toMatchObject({
        status: "ok",
        data: { main: { comparison: { values: [["5000.00"]] } } },
      });
    }
  });

  it("the one that would not fit even alone says so, and the others come out", async () => {
    const [d0, d1, huge] = await Promise.all([datasetOf(LARGE), datasetOf(LARGE), datasetOf(HUGE)]);
    const page = await pageOf({ d0, d1, huge }, [total("d0"), total("d1"), total("huge")]);
    const seen = await look(page, runnerOf());
    expect(seen).toMatchObject({ ...figures(2), w2: { status: "error", cause: "too_much_data" } });
  });
});

describe("the wait of a page behind its own work", () => {
  /** A shape that takes hundreds of ms in a thread. */
  const slow = (dataset: string, order: number): Data => ({
    dataset,
    params: {},
    shape: {
      groupBy: ["momento"],
      measures: Array.from({ length: 50 }, (_, i) => ({
        name: `m${i}`,
        agg: "count_distinct" as const,
        field: "tienda",
      })),
      sort: [{ field: `m${order}`, direction: "desc" as const }],
    },
    slots: { value: ["m0"] },
  });

  it("does not run out, neither for room nor for the thread", async () => {
    const ids = await Promise.all([datasetOf(LARGE), datasetOf(LARGE), datasetOf(LARGE)]);
    const datasets = { d0: ids[0], d1: ids[1], d2: ids[2] };
    const names = Object.keys(datasets);
    const page = await pageOf(
      datasets,
      names.flatMap((name) => [slow(name, 0), slow(name, 1), slow(name, 2)]),
    );
    // With room for all three, they wait for the thread; with room for one, for the room. Both
    // deadlines are shorter than what each dataset takes.
    for (const rowsMb of [8, 1]) {
      const seen = await look(page, runnerOf({ rowsMb, waitMs: 5, roomWaitMs: 5 }));
      expect(Object.values(seen).filter((rows) => !Array.isArray(rows))).toEqual([]);
      expect(Object.keys(seen)).toHaveLength(9);
    }
  });

  it("ends if whoever looks leaves, and nothing is left reserved", async () => {
    const page = await largePage(3);
    const runner = runnerOf();
    const leave = new AbortController();
    const reading = (async () => {
      for await (const _ of partsOf(page, runner, leave.signal)) leave.abort();
    })();
    await expect(reading).rejects.toMatchObject({ details: { reason: "cancelled" } });
    await vi.waitFor(() => expect(runner.reservedBytes()).toBe(0));
  });
});
