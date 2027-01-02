/**
 * The batch data route (task 8 of F2, ADR 0183), on the server side: the provider with the page
 * door, the query engine, its real cache and the thread group. What is tested:
 *
 * - a page with ten widgets over a dataset is one query to the source and one request in the
 *   thread group, and with two instances at once it is still one query;
 * - a widget that fails (its dataset or its shape) does not bring down the others;
 * - the parts come out as soon as each join finishes: the fast one does not wait for the slow one.
 *
 * The people, stores and sales are made up. The sums are calculated by hand.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineError, type ScriptedEngine, scriptedEngine } from "@mixto/agent";
import { engineCatalog } from "@mixto/agent/pi";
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
  AppError,
  createLogger,
  createSecretBox,
  type DatasetParameter,
  isAppError,
  OWNER_ROLE,
  type PageWidget,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import {
  analystSettings,
  analystTurn,
  auditLog,
  closeDatabase,
  connection,
  createDatabase,
  type Database,
  dataset,
  listAudit,
  member,
  queryRun,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createResultCache,
  type FileStore,
} from "@mixto/platform";
import type { ShapeRequest } from "@mixto/query";
import { mockRegistry } from "@mixto/widgets/testing";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { encodePart, parsePart, type WidgetDataPart } from "@/lib/viewer/protocol";
import { askAnalyst } from "./analyst";
import { getAnalystSettings, removeAnalystSettings, saveAnalystSettings } from "./analyst-settings";
import { readBody } from "./api";
import { setDatasetCachePolicy } from "./cache-settings";
import { createComparisonRule, updateComparisonRule } from "./comparison-rules";
import { createConnection, updateConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, openDraft, saveDraft, saveVersion } from "./datasets";
import {
  chosenNames,
  columnAggregations,
  columnFormats,
  dividedColumns,
  pageDataProvider,
  pageDataRequestSchema,
} from "./page-data";
import { loadWrittenPage, openPageData, openWrittenData, servePageData } from "./page-viewer";
import { createPage, deletePage, publishPageVersion, restorePage, savePageVersion } from "./pages";
import { runResultSchema } from "./query-api";
import { fingerprintKey, type QueryRunDeps, type QueryRunResponse, runQuery } from "./query-run";
import { runShapedQuery } from "./query-shape";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

/**
 * A custom role that edits pages and not queries. Custom roles arrive in F4 and today no factory
 * role has `page.edit` without `query.edit`; the escalation test (ADR 0183, point 3) makes it here:
 * whoever has the role `maquetador` in the database comes out of `findActor` with these
 * permissions, in pages and in the engine. The other roles pass as is.
 */
const LAYOUT_ROLE = vi.hoisted(() => ({
  key: "maquetador",
  permissions: ["page.view", "page.edit"] as const,
}));
vi.mock("@mixto/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@mixto/db")>();
  const core = await import("@mixto/core");
  return {
    ...real,
    findActor: async (...args: Parameters<typeof real.findActor>) => {
      const found = await real.findActor(...args);
      return found?.role === LAYOUT_ROLE.key ? core.actorFromMember(found, [LAYOUT_ROLE]) : found;
    },
  };
});

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const CEILING = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 1e9,
};
const KEY = fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456");
const SLOW_PORT = SAMPLE_PORT + 1;
const BIG_PORT = SAMPLE_PORT + 2;
/** The ceiling for the heavy page: its 100,000 rows have to arrive whole. */
const BIG_CEILING = { ...CEILING, maxRows: 100_000, maxResultBytes: 64 * 1024 * 1024 };

/** Sales of three stores: norte 120.00 + 15.00 = 135.00, sur 80.50; total 215.50. */
const SALES = {
  path: ["tienda", "ventas"],
  kind: "table" as const,
  columns: [
    { name: "region", type: "text" as const },
    { name: "monto", type: "decimal" as const },
  ],
  rows: [
    ["norte", "120.00"],
    ["sur", "80.50"],
    ["norte", "15.00"],
  ],
};
const DAY_MS = 86_400_000;
/**
 * 100,000 made-up sales in seven stores, with their moment and customer: over them, the heaviest
 * shape the schema lets one name takes seconds in a thread.
 */
const MANY = {
  path: ["tienda", "muchas"],
  kind: "table" as const,
  columns: [
    { name: "tienda", type: "text" as const },
    { name: "momento", type: "datetime" as const },
    { name: "monto", type: "decimal" as const },
    { name: "cliente", type: "integer" as const },
  ],
  rows: Array.from({ length: 100_000 }, (_, i) => [
    `Tienda ${i % 7}`,
    new Date(Date.UTC(2026, 0, 1) + (i % 90) * DAY_MS + i * 1000).toISOString().replace(".000", ""),
    `${i % 1000}.${String(i % 100).padStart(2, "0")}`,
    i % 211,
  ]),
};
/** Only regions, without amounts: the new version of a dataset that loses its `monto` column. */
const REGIONS = {
  path: ["tienda", "regiones"],
  kind: "table" as const,
  columns: [{ name: "region", type: "text" as const }],
  rows: [["norte"], ["sur"]],
};
/** Two more rows in another table, for a different join: 7.00 + 3.00. */
const OTHER = {
  ...SALES,
  path: ["tienda", "otras"],
  rows: [
    ["este", "7.00"],
    ["oeste", "3.00"],
  ],
};

let t: TestDatabase;
let db: Database;
let second: Database;
let dir: string;
let files: FileStore;
let source: MemorySource;
let slow: MemorySource;
let big: MemorySource;
let workspaceId: string;
let ana: Actor;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  // The second instance has its own group of connections to the same database.
  second = createDatabase(t.url, { poolMax: 8 });
  dir = await mkdtemp(join(tmpdir(), "mixto-lote-"));
  files = createDiskFileStore(dir);
  big = createSampleSource({ tables: [MANY], port: BIG_PORT });
});
afterAll(async () => {
  await closeDatabase(second);
  await t?.drop();
  await rm(dir, { recursive: true, force: true });
});

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const LOADER = await compiledWorker(SHAPE_WORKER);
const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: LOADER,
});
afterAll(() => runner.close());

/** An instance of the app: its own database, its own cache and its own connector registry. */
function instance(database: Database, limits = CEILING): QueryRunDeps {
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([source, slow, big]));
  const cache = createPostgresCache(database);
  return {
    db: database,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    limits,
    concurrency: { maxConcurrent: 4, maxWaiting: 16, maxWaitMs: 5000 },
    fingerprintKey: KEY,
    queryCache: {
      results: createResultCache({
        cache,
        files,
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: 24 * 3600_000,
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs: 24 * 3600_000,
      now: () => new Date(),
    },
  };
}

beforeEach(async () => {
  await db.execute(sql`truncate query_slot, cache_entry`);
  source = createSampleSource({ tables: [SALES, OTHER, REGIONS] });
  slow = createSampleSource({ tables: [SALES, OTHER], port: SLOW_PORT, batchDelayMs: 300 });
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  ana = await addMember(
    db,
    workspaceId,
    (await insertUser(db, `ana-${uuidv7()}@ejemplo.test`)).id,
    OWNER_ROLE,
  );
});

const SALES_COLUMNS = [plainColumn("region", "text"), plainColumn("monto", "decimal")];

async function newDataset(
  port: number,
  query: string,
  cached: boolean,
  columns = SALES_COLUMNS,
  parameters: DatasetParameter[] = [],
): Promise<string> {
  const deps = instance(db);
  const connection = await createConnection(roomy(deps), ana, {
    workspaceId,
    name: `Tienda ${uuidv7().slice(-6)}`,
    connectorId: "memory-sql",
    config: { host: SAMPLE_HOST, port, user: "lectora", password: SAMPLE_PASSWORD },
  });
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId: connection.id,
    name: `Ventas ${uuidv7().slice(-6)}`,
    query,
    definition: {
      parameters,
      columns,
      references: [],
      summaryOf: null,
    },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  if (cached) {
    await setDatasetCachePolicy(
      { db, installation: { kind: "none" } },
      ana,
      { workspaceId, datasetId: created.id },
      { kind: "duration", seconds: 3600 },
    );
  }
  return created.id;
}

const box3 = (y: number) => ({ x: 0, y, w: 3, h: 2 });
const layoutAt = (y: number) => ({ phone: box3(y), tablet: box3(y), desktop: box3(y) });
/** The denied permissions a test does not look at. */
const ignore = () => {};

/** A card of the mock: a measure in the `value` slot. */
function card(id: string, dataset: string, measure: PageWidget["data"]): Record<string, unknown> {
  return {
    id,
    type: "kpi-card",
    typeVersion: 1,
    layout: { phone: box3(0), tablet: box3(0), desktop: box3(0) },
    options: {},
    data: measure ?? { dataset, params: {}, slots: {} },
  };
}

const sum = (dataset: string, filter?: string): NonNullable<PageWidget["data"]> => ({
  dataset,
  params: {},
  shape: {
    ...(filter
      ? { filters: [{ field: "region", op: "eq", value: { kind: "value", value: filter } }] }
      : {}),
    measures: [{ name: "venta", agg: "sum", field: "monto" }],
  },
  slots: { value: ["venta"] },
});

/** Publishes a page with those widgets (each in its row) and opens its data as the route does. */
async function openPage(
  datasets: Record<string, string>,
  widgets: Record<string, unknown>[],
  as: Actor = ana,
) {
  const deps = { db, widgets: mockRegistry(), reviewer: runner };
  const placed = widgets.map((w, i) => ({
    ...w,
    layout: layoutAt(i * 2),
  }));
  const made = await createPage(deps, ana, {
    workspaceId,
    name: `Tablero ${uuidv7().slice(-6)}`,
    slug: `tablero-${uuidv7().slice(-12)}`,
    document: {
      schemaVersion: 1,
      title: "Ventas del mes",
      datasets: Object.fromEntries(Object.entries(datasets).map(([k, id]) => [k, { id }])),
      variables: {},
      widgets: placed,
    },
  });
  const target = { workspaceId, pageId: made.page.id };
  await publishPageVersion(deps, ana, { ...target, versionId: made.version.id });
  return openPageData(deps, as, target, {
    versionId: made.version.id,
    widgets: widgets.map((w) => String(w.id)),
  });
}

async function collect(parts: AsyncIterable<WidgetDataPart>): Promise<WidgetDataPart[]> {
  const out: WidgetDataPart[] = [];
  for await (const part of parts) out.push(part);
  return out;
}

/**
 * Everything the parts say, without the time they were read: an amount like `15.00` also shows up in
 * a time (`18:23:15.007`), and then a test that looks for it fails with nothing leaked.
 */
const textOf = (parts: Map<string, WidgetDataPart>) =>
  JSON.stringify([...parts.values()], (key, value) => (key === "asOf" ? undefined : value));

const rowsOf = (part: WidgetDataPart | undefined) =>
  part?.status === "ok" ? part.data.main.rows : part?.status;

describe("una página con diez widgets sobre un dataset produce una consulta", () => {
  it("en la fuente: una consulta y un pedido en el grupo de hilos, con las diez respuestas", async () => {
    // Without cache: what joins is the route, not the cache.
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const regions = ["norte", "sur", undefined, "norte", "sur", undefined, "norte", "sur", "norte"];
    const widgets = [
      ...regions.map((r, i) => card(`w${i}`, "ventas", sum("ventas", r))),
      card("w9", "ventas", {
        ...sum("ventas"),
        shape: { groupBy: ["region"], measures: [{ name: "venta", agg: "sum", field: "monto" }] },
        slots: { value: ["venta"] },
      }),
    ];
    const open = await openPage({ ventas }, widgets);
    const run = vi.spyOn(runner, "run");
    try {
      const parts = await collect(
        pageDataProvider(instance(db), ana, workspaceId, {
          parallel: 6,
          registerDenied: ignore,
          runner,
        })(open),
      );
      expect(source.activity.queries).toBe(1);
      expect(run).toHaveBeenCalledTimes(1);
      // Four different shapes among the ten widgets: each is calculated once.
      expect(run.mock.calls[0]?.[0].shapes).toHaveLength(4);
      expect(run.mock.calls[0]?.[1]).toBe(ana.userId);
      const byWidget = new Map(parts.map((p) => [p.widget, p]));
      expect(byWidget.size).toBe(10);
      expect(rowsOf(byWidget.get("w0"))).toEqual([["135.00"]]);
      expect(rowsOf(byWidget.get("w1"))).toEqual([["80.50"]]);
      expect(rowsOf(byWidget.get("w2"))).toEqual([["215.50"]]);
      expect(rowsOf(byWidget.get("w8"))).toEqual([["135.00"]]);
      expect(rowsOf(byWidget.get("w9"))).toEqual(expect.arrayContaining([["135.00"], ["80.50"]]));
    } finally {
      run.mockRestore();
    }
  });

  it("con dos instancias a la vez: la caché de resultados deja una sola consulta", async () => {
    const ventas = await newDataset(SLOW_PORT, 'select * from "tienda"."ventas"', true);
    const widgets = Array.from({ length: 10 }, (_, i) =>
      card(`w${i}`, "ventas", sum("ventas", i % 2 === 0 ? "norte" : undefined)),
    );
    const open = await openPage({ ventas }, widgets);
    const both = await Promise.all(
      [instance(db), instance(second)].map((deps) =>
        collect(
          pageDataProvider(deps, ana, workspaceId, { parallel: 6, registerDenied: ignore, runner })(
            open,
          ),
        ),
      ),
    );
    expect(slow.activity.queries).toBe(1);
    expect(both).toHaveLength(2);
    for (const parts of both) {
      expect(parts).toHaveLength(10);
      const byWidget = new Map(parts.map((p) => [p.widget, p]));
      expect(rowsOf(byWidget.get("w0"))).toEqual([["135.00"]]);
      expect(rowsOf(byWidget.get("w1"))).toEqual([["215.50"]]);
    }
  });
});

describe("what the editor proposes and nobody asked for (ADR 0369)", () => {
  it("brings what is kept and does not read a source that charges for it, compared or not", async () => {
    const sales = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', true);
    const { shape } = sum("sales");
    const two = [
      card("plain", "sales", sum("sales")),
      card("compared", "sales", {
        ...sum("sales"),
        shape: {
          measures: [...(shape?.measures ?? []), { name: "cuenta", agg: "count", field: "monto" }],
        },
        compare: { against: { kind: "measure", field: "cuenta" } },
      }),
    ];
    const open = await openPage({ sales }, two);
    const ask = async (unasked: boolean) => {
      const provide = pageDataProvider(instance(db), ana, workspaceId, {
        parallel: 6,
        registerDenied: ignore,
        runner,
        unasked,
      });
      return new Map((await collect(provide(open))).map((part) => [part.widget, part]));
    };
    const waiting = await ask(true);
    for (const { id } of two) {
      expect(waiting.get(String(id))).toMatchObject({ status: "error", cause: "nothing_kept" });
    }
    expect(source.activity.queries).toBe(0);

    // Somebody chooses one: from there on the proposals have something to draw, without reading more.
    expect([...(await ask(false)).values()].map((part) => part.status)).toEqual(["ok", "ok"]);
    expect(source.activity.queries).toBe(1);
    expect(rowsOf((await ask(true)).get("plain"))).toEqual([["215.50"]]);
    expect(source.activity.queries).toBe(1);
  });
});

describe("un widget que falla no tira a los demás", () => {
  it("ni su dataset ni su forma", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const roto = await newDataset(SAMPLE_PORT, "select * from nada", false);
    const cambia = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const open = await openPage({ ventas, roto, cambia }, [
      card("bien", "ventas", sum("ventas")),
      card("fuente", "roto", sum("roto")),
      card("forma", "cambia", sum("cambia")),
    ]);
    // Publishing checks the shape against the columns of that moment (ADR 0159, note). A new
    // version of the dataset without \`monto\` leaves the shape of that widget broken only on
    // running.
    const draft = await openDraft({ db }, ana, { workspaceId, datasetId: cambia });
    await saveDraft({ db }, ana, {
      workspaceId,
      datasetId: cambia,
      query: 'select * from "tienda"."regiones"',
      definition: {
        parameters: [],
        columns: [plainColumn("region", "text")],
        references: [],
        summaryOf: null,
      },
      expectedRevision: draft.revision,
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: cambia, publish: true });
    const read = async (naming: boolean) => {
      const options = { parallel: 6, registerDenied: ignore, runner, naming };
      const parts = await collect(pageDataProvider(instance(db), ana, workspaceId, options)(open));
      return new Map(parts.map((p) => [p.widget, p]));
    };
    const byWidget = await read(false);
    expect(rowsOf(byWidget.get("bien"))).toEqual([["215.50"]]);
    expect(byWidget.get("fuente")).toMatchObject({ status: "error", code: "source_error" });
    // Whoever looks at the page is told it cannot be drawn; whoever edits it, for lack of what.
    const missing = {
      widget: "forma",
      status: "error",
      code: "validation_failed",
      cause: "missing_field",
    };
    expect(byWidget.get("forma")).toEqual(missing);
    expect((await read(true)).get("forma")).toEqual({ ...missing, field: "monto" });
  });
});

describe("más datos de los que se pueden calcular", () => {
  it("la parte dice la causa, y los widgets sin datos cortados no cambian", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const otras = await newDataset(SAMPLE_PORT, 'select * from "tienda"."otras"', false);
    const open = await openPage({ ventas, otras }, [
      card("cortado", "ventas", sum("ventas")),
      card("entero", "otras", sum("otras")),
    ]);
    // With a cap of two rows, the three sales arrive cut and the two others, whole.
    const parts = await collect(
      pageDataProvider(instance(db, { ...CEILING, maxRows: 2 }), ana, workspaceId, {
        parallel: 6,
        registerDenied: ignore,
        runner,
      })(open),
    );
    const byWidget = new Map(parts.map((p) => [p.widget, p]));
    expect(byWidget.get("cortado")).toMatchObject({ status: "error", cause: "too_much_data" });
    expect(rowsOf(byWidget.get("entero"))).toEqual([["10.00"]]);
  });
});

describe("por partes", () => {
  it("la junta que termina primero sale primero, sin esperar a la que sigue en curso", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const otras = await newDataset(SAMPLE_PORT, 'select * from "tienda"."otras"', false);
    // The join of `otras` (two rows) waits for us to release it, already inside the thread group.
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    class Gated extends ShapeRunner {
      override async run(...args: Parameters<ShapeRunner["run"]>) {
        if (args[0].input.rows.length === 2) await gate;
        return super.run(...args);
      }
    }
    const gated = new Gated({
      ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
      workerOptions: LOADER,
    });
    try {
      const open = await openPage({ ventas, otras }, [
        card("lenta", "otras", sum("otras")),
        card("rapida", "ventas", sum("ventas")),
      ]);
      const parts = pageDataProvider(instance(db), ana, workspaceId, {
        parallel: 6,
        registerDenied: ignore,
        runner: gated,
      })(open)[Symbol.asyncIterator]();
      const first = await parts.next();
      expect(first.done).toBe(false);
      expect(first.value).toMatchObject({ widget: "rapida", status: "ok" });
      release();
      const next = await parts.next();
      expect(rowsOf(next.value)).toEqual([["10.00"]]);
      expect((await parts.next()).done).toBe(true);
    } finally {
      release();
      await gated.close();
    }
  });
});

describe("una persona con una página pesada no deja sin datos a otra", () => {
  /** The heaviest shape the schema lets one name, ordered by the measure `m<orden>`. */
  const heaviest = (dataset: string, order: number): NonNullable<PageWidget["data"]> => ({
    dataset,
    params: {},
    shape: {
      groupBy: ["momento", "tienda"],
      measures: Array.from({ length: 50 }, (_, i) => ({
        name: `m${i}`,
        agg: "count_distinct" as const,
        field: "cliente",
      })),
      calculated: Array.from({ length: 50 }, (_, i) => ({
        name: `s${i}`,
        op: "share" as const,
        field: `m${i}`,
      })),
      sort: [{ field: `m${order}`, direction: "desc" as const }],
    },
    slots: { value: ["m0"] },
  });

  it("por el grupo de hilos: la página chica de Beto sale mientras la de Ana ocupa los hilos", async () => {
    const columns = [
      plainColumn("tienda", "text"),
      plainColumn("momento", "datetime"),
      plainColumn("monto", "decimal"),
      plainColumn("cliente", "integer"),
    ];
    const query = 'select * from "tienda"."muchas"';
    // Two datasets over the 100,000 rows: two joins, two requests of Ana, of twelve different heavy
    // shapes each (the same shape would be calculated once).
    const pesada1 = await newDataset(BIG_PORT, query, false, columns);
    const pesada2 = await newDataset(BIG_PORT, query, false, columns);
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const heavyPage = await openPage({ pesada1, pesada2 }, [
      ...Array.from({ length: 12 }, (_, i) => card(`a${i}`, "pesada1", heaviest("pesada1", i))),
      ...Array.from({ length: 12 }, (_, i) => card(`b${i}`, "pesada2", heaviest("pesada2", i))),
    ]);
    const beto = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `beto-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
    const lightPage = await openPage(
      { ventas },
      [card("total", "ventas", sum("ventas")), card("norte", "ventas", sum("ventas", "norte"))],
      beto,
    );

    // A group with the factory values of the small size: a single thread.
    const pool = shapePoolOf({ INSTALLATION_SIZE: "small" });
    const shared = new ShapeRunner({ ...pool, workerOptions: LOADER });
    const stop = new AbortController();
    const finished: string[] = [];
    try {
      const heavy = collect(
        pageDataProvider(instance(db, BIG_CEILING), ana, workspaceId, {
          parallel: 6,
          registerDenied: ignore,
          runner: shared,
          signal: stop.signal,
        })(heavyPage),
      ).then(
        () => finished.push("ana"),
        () => finished.push("ana cortada"),
      );
      // Ana already occupies all the threads with their heavy shapes.
      await vi.waitFor(() => expect(shared.stats().busy).toBe(pool.size), { timeout: 30_000 });
      const light = await collect(
        pageDataProvider(instance(db), beto, workspaceId, {
          parallel: 6,
          registerDenied: ignore,
          runner: shared,
        })(lightPage),
      );
      finished.push("beto");
      const byWidget = new Map(light.map((p) => [p.widget, p]));
      expect(rowsOf(byWidget.get("total"))).toEqual([["215.50"]]);
      expect(rowsOf(byWidget.get("norte"))).toEqual([["135.00"]]);
      // Beto had their data before Ana's page finished.
      expect(finished).toEqual(["beto"]);
      stop.abort();
      await heavy;
      expect(finished).toEqual(["beto", "ana cortada"]);
    } finally {
      stop.abort();
      await shared.close();
    }
  }, 90_000);
});

describe("quien solo ve la página corre sus datasets por ella (ADR 0183)", () => {
  const total: ShapeRequest = {
    shape: { measures: [{ name: "venta", agg: "sum", field: "monto" }] },
    slots: { value: ["venta"] },
  };
  const viewer = async (name: string) =>
    addMember(
      db,
      workspaceId,
      (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
  const shaped = (actor: Actor, datasetId: string, pageId: string | undefined, ws = workspaceId) =>
    runShapedQuery(instance(db), actor, ws, {
      datasetId,
      params: {},
      results: new Map([["total", total]]),
      variables: {},
      runner,
      ...(pageId === undefined ? {} : { page: { pageId } }),
    }).then(
      ({ results }) => {
        const got = results.get("total");
        return got?.ok ? got.result.rows : got?.error.code;
      },
      (error: unknown) => (isAppError(error) ? error.code : error),
    );

  it("con la página publicada que declara el dataset, sí; sin ella o con otra que no lo declara, no", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const otras = await newDataset(SAMPLE_PORT, 'select * from "tienda"."otras"', false);
    const beto = await viewer("beto");
    const open = await openPage({ ventas }, [card("total", "ventas", sum("ventas"))], beto);
    const pageId = open.page.view.id;
    expect(await shaped(beto, ventas, pageId)).toEqual([["215.50"]]);
    // Without the page, whoever only views does not run queries.
    expect(await shaped(beto, ventas, undefined)).toBe("forbidden");
    // The page does not declare `otras`: naming it does not open that dataset.
    expect(await shaped(beto, otras, pageId)).toBe("forbidden");
    // A page that does not exist, or a text that is not an id.
    expect(await shaped(beto, ventas, uuidv7())).toBe("forbidden");
    expect(await shaped(beto, ventas, "no-es-un-id")).toBe("forbidden");
    // The dataset's draft version does not run through the page.
    expect(
      await runQuery(instance(db), beto, workspaceId, {
        target: { kind: "dataset", datasetId: ventas, source: "draft" },
        params: {},
        origin: "page",
        page: { pageId },
      }).then(
        () => "ok",
        (error: unknown) => (isAppError(error) ? error.code : error),
      ),
    ).toBe("forbidden");
  });

  it("borrada, la página ya no abre sus datasets (ADR 0252)", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const beto = await viewer("beto");
    const open = await openPage({ ventas }, [card("total", "ventas", sum("ventas"))], beto);
    const pageId = open.page.view.id;
    expect(await shaped(beto, ventas, pageId)).toEqual([["215.50"]]);
    await deletePage({ db }, ana, { workspaceId, pageId });
    expect(await shaped(beto, ventas, pageId)).toBe("forbidden");
  });

  it("lo que declara un borrador de la página no cuenta: solo la versión publicada", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const otras = await newDataset(SAMPLE_PORT, 'select * from "tienda"."otras"', false);
    const beto = await viewer("beto");
    const open = await openPage({ ventas }, [card("total", "ventas", sum("ventas"))], beto);
    const pageId = open.page.view.id;
    await savePageVersion({ db, widgets: mockRegistry(), reviewer: runner }, ana, {
      workspaceId,
      pageId,
      baseNumber: 1,
      document: {
        schemaVersion: 1,
        title: "Ventas del mes",
        datasets: { ventas: { id: ventas }, otras: { id: otras } },
        variables: {},
        widgets: [
          { ...card("total", "ventas", sum("ventas")), layout: layoutAt(0) },
          { ...card("otro", "otras", sum("otras")), layout: layoutAt(2) },
        ],
      },
    });
    expect(await shaped(beto, otras, pageId)).toBe("forbidden");
    expect(await shaped(beto, ventas, pageId)).toEqual([["215.50"]]);
  });

  it("una página de otro espacio no abre nada en este, ni este en aquel", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const beto = await viewer("beto");
    const open = await openPage({ ventas }, [card("total", "ventas", sum("ventas"))], beto);
    const otherId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const carla = await addMember(db, otherId, beto.userId, "viewer");
    // Beto is also from another workspace: this one's page does not open the dataset there for
    // them.
    expect(await shaped(carla, ventas, open.page.view.id, otherId)).toBe("forbidden");
    expect(source.activity.queries).toBe(0);
  });

  it("el acceso por fila de la persona vale igual: Beto ve solo el norte", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const beto = await viewer("beto");
    const region = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "region",
      type: "text",
    });
    for (const [who, values] of [
      [ana, "all"],
      [beto, ["norte"]],
    ] as const) {
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: region.id,
        subject: { userId: who.userId },
        grant: values === "all" ? { all: true } : { all: false, values: [...values] },
      });
    }
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: ventas,
      rows: [{ column: "region", attributeId: region.id }],
      columns: [],
    });
    const widgets = [
      card("total", "ventas", sum("ventas")),
      card("sur", "ventas", sum("ventas", "sur")),
    ];
    const forAna = await openPage({ ventas }, widgets);
    const forBeto = await openPage({ ventas }, widgets, beto);
    const read = async (actor: Actor, open: typeof forAna) =>
      new Map(
        (
          await collect(
            pageDataProvider(instance(db), actor, workspaceId, {
              parallel: 6,
              registerDenied: ignore,
              runner,
            })(open),
          )
        ).map((p) => [p.widget, rowsOf(p)]),
      );
    expect(await read(ana, forAna)).toEqual(
      new Map([
        ["total", [["215.50"]]],
        ["sur", [["80.50"]]],
      ]),
    );
    expect(await read(beto, forBeto)).toEqual(
      new Map([
        ["total", [["135.00"]]],
        ["sur", [[null]]],
      ]),
    );
  });
});

describe("chosenNames (ADR 0423)", () => {
  const variables = {
    figure: {
      type: "field",
      label: "Figure",
      default: "loans",
      choices: [
        { field: "loans", label: "Loans" },
        { field: "late", label: "Out of time" },
        { field: "rate" },
      ],
    },
    zone: { type: "text", label: "Zone", default: "north" },
  } as const;
  const slots = [{ axis: ["month"], values: [{ kind: "variable", name: "figure" }] }] as const;
  const names = (value: unknown, of: unknown = slots) =>
    Object.fromEntries(chosenNames(of as never, variables as never, { figure: value }));

  it("calls the chosen field what its choice says", () => {
    expect(names("late")).toEqual({ late: "Out of time" });
    // Without a value of the view, the one the page starts with.
    expect(names(null)).toEqual({ loans: "Loans" });
  });

  it("says nothing of a choice without a name, of one that is not there nor of a fixed field", () => {
    expect(names("rate")).toEqual({});
    expect(names("other")).toEqual({});
    expect(names("late", [{ values: ["late"] }])).toEqual({});
    expect(names("late", [{ values: [{ kind: "variable", name: "zone" }] }])).toEqual({});
  });
});

describe("qué cifras salen de una división (ADR 0261)", () => {
  it("un promedio, una razón, una participación y sus acumulados; una suma o un conteo, no", () => {
    const names = dividedColumns({
      shape: {
        groupBy: ["region"],
        measures: [
          { name: "venta", agg: "sum", field: "monto" },
          { name: "ticket", agg: "avg", field: "monto" },
          { name: "filas", agg: "count_rows" },
        ],
        calculated: [
          // Names the one that comes after.
          { op: "cumulative", name: "acumulado_dos", field: "acumulado" },
          { op: "cumulative", name: "acumulado", field: "por_fila" },
          { op: "ratio", name: "por_fila", numerator: "venta", denominator: "filas" },
          { op: "share", name: "parte", field: "venta" },
          { op: "cumulative", name: "venta_acumulada", field: "venta" },
        ],
      },
      slots: {},
    });
    expect([...names].sort()).toEqual([
      "acumulado",
      "acumulado_dos",
      "parte",
      "por_fila",
      "ticket",
    ]);
    expect(dividedColumns({ slots: {} }).size).toBe(0);
    // A formula of the widget over a calculated column that already divides.
    const twice = {
      kind: "call" as const,
      fn: "multiply" as const,
      args: [
        {
          kind: "call" as const,
          fn: "sum" as const,
          args: [{ kind: "column" as const, name: "ratio" }],
        },
        { kind: "value" as const, type: "integer" as const, value: "2" },
      ],
    };
    const request = {
      shape: {
        groupBy: ["region"],
        calculated: [{ op: "formula", name: "doble", formula: twice }],
      },
      slots: {},
    } as Parameters<typeof dividedColumns>[0];
    const plain = { label: null, format: null, decimals: null, currency: null, unit: null };
    expect([...dividedColumns(request)]).toEqual([]);
    expect([...dividedColumns(request, [{ name: "ratio", ...plain, divided: true }])]).toEqual([
      "doble",
    ]);
  });

  it("una fórmula, si divide o usa algo que divide y nadie fijó sus decimales", () => {
    const parsed = (name: string, text: string) => {
      const found = parseFormula(text, {
        kind: "dataset",
        isMeasure: (one) => ["venta", "ticket", "cruda", "parte"].includes(one),
      });
      if (!found.ok) throw new Error(found.problem.reason);
      return { name, op: "formula", formula: found.formula } as const;
    };
    const names = dividedColumns({
      shape: {
        measures: [
          { name: "venta", agg: "sum", field: "monto" },
          { name: "ticket", agg: "avg", field: "monto" },
        ],
        calculated: [
          parsed("cruda", "[venta] / 3"),
          parsed("de_otra", "[cruda] + 1"),
          parsed("de_ticket", "[ticket] * 2"),
          parsed("redonda", "ROUND([cruda], 2)"),
          parsed("suma", "[venta] * 2"),
          { op: "cumulative", name: "va", field: "de_otra" },
        ],
      },
      slots: {},
    });
    expect([...names].sort()).toEqual(["cruda", "de_otra", "de_ticket", "ticket", "va"]);
  });
});

describe("cada columna dice de dónde sale (ADR 0243)", () => {
  it("con un tope de filas sin la fila del resto, ninguna columna dice de dónde sale", () => {
    const top = (rest: boolean) =>
      columnAggregations(
        {
          shape: {
            groupBy: ["region"],
            measures: [{ name: "venta", agg: "sum", field: "monto" }],
            limit: { count: 5, rest },
          },
          slots: {},
        },
        ["region", "venta"],
      );
    expect(Object.fromEntries(top(false))).toEqual({});
    expect(Object.fromEntries(top(true))).toEqual({ venta: "sum" });
  });

  it("sin agrupar, los valores del dataset; con medidas, su agregación; un calculado, nada", () => {
    expect(
      Object.fromEntries(
        columnAggregations(
          { shape: { calculated: [{ name: "parte", op: "share", field: "monto" }] }, slots: {} },
          ["region", "monto", "parte"],
        ),
      ),
    ).toEqual({ region: "value", monto: "value" });
    expect(
      Object.fromEntries(
        columnAggregations(
          {
            shape: {
              groupBy: ["region"],
              measures: [
                { name: "venta", agg: "sum", field: "monto" },
                { name: "ticket", agg: "avg", field: "monto" },
              ],
            },
            slots: {},
            keep: ["monto"],
          },
          ["region", "monto", "venta", "ticket"],
        ),
      ),
    ).toEqual({ venta: "sum", ticket: "avg" });
  });
});

describe("cada columna lleva el formato de la columna del dataset si conserva su significado", () => {
  const settings = [
    {
      name: "monto",
      label: "Monto",
      format: "currency" as const,
      decimals: 2,
      currency: "USD",
      unit: null,
    },
  ];

  it("una suma, un mínimo y su acumulado sí; un conteo, una participación y una razón no", () => {
    const formats = columnFormats(
      {
        shape: {
          groupBy: ["region"],
          measures: [
            { name: "venta", agg: "sum", field: "monto" },
            { name: "menor", agg: "min", field: "monto" },
            { name: "veces", agg: "count", field: "monto" },
            { name: "distintos", agg: "count_distinct", field: "monto" },
            { name: "filas", agg: "count_rows" },
          ],
          calculated: [
            { name: "parte", op: "share", field: "venta" },
            { name: "acumulado", op: "cumulative", field: "venta" },
            { name: "razon", op: "ratio", numerator: "venta", denominator: "menor" },
          ],
        },
        slots: {},
      },
      settings,
    );
    expect(Object.fromEntries(formats)).toEqual({
      venta: {
        name: "venta",
        label: "Monto",
        format: "currency",
        decimals: 2,
        currency: "USD",
        unit: null,
      },
      menor: {
        name: "menor",
        label: "Monto",
        format: "currency",
        decimals: 2,
        currency: "USD",
        unit: null,
      },
      acumulado: {
        name: "acumulado",
        label: "Monto",
        format: "currency",
        decimals: 2,
        currency: "USD",
        unit: null,
      },
    });
  });

  it("una columna agrupada por un nivel conserva su rótulo y no su formato (ADR 0332)", () => {
    const formats = columnFormats(
      {
        shape: {
          groupBy: [{ field: "monto", level: "month" }],
          measures: [{ name: "filas", agg: "count_rows" }],
        },
        slots: {},
      },
      settings,
    );
    expect(Object.fromEntries(formats)).toEqual({
      monto: {
        name: "monto",
        label: "Monto",
        format: null,
        decimals: null,
        currency: null,
        unit: null,
      },
    });
  });

  it("sin agrupar, cada columna es la del dataset; con `keep`, la que viaja también", () => {
    expect(Object.fromEntries(columnFormats({ slots: {} }, settings))).toEqual({
      monto: settings[0],
    });
    const kept = columnFormats(
      {
        shape: { measures: [{ name: "filas", agg: "count_rows" }] },
        slots: {},
        keep: ["monto"],
      },
      settings,
    );
    expect(Object.fromEntries(kept)).toEqual({ monto: settings[0] });
  });

  it("la parte de la página lo trae en su columna, y la del conteo no", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false, [
      plainColumn("region", "text"),
      { ...plainColumn("monto", "decimal"), label: "Monto", format: "currency", decimals: 2 },
    ]);
    // A column with a label and without format also carries it (ADR 0193).
    const rotulo = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false, [
      plainColumn("region", "text"),
      { ...plainColumn("monto", "decimal"), label: "Monto" },
    ]);
    const open = await openPage({ ventas, rotulo }, [
      card("solo", "rotulo", sum("rotulo")),
      card("total", "ventas", sum("ventas")),

      card("cuantas", "ventas", {
        dataset: "ventas",
        params: {},
        shape: { measures: [{ name: "n", agg: "count_rows" }] },
        slots: { value: ["n"] },
      }),
    ]);
    const parts = await collect(
      pageDataProvider(instance(db), ana, workspaceId, {
        parallel: 6,
        registerDenied: ignore,
        runner,
      })(open),
    );
    const columns = (id: string) => {
      const part = parts.find((p) => p.widget === id);
      return part?.status === "ok" ? part.data.main.columns : part?.status;
    };
    expect(columns("total")).toEqual([
      {
        name: "venta",
        type: "decimal",
        role: "measure",
        label: "Monto",
        format: "currency",
        decimals: 2,
        agg: "sum",
      },
    ]);
    expect(columns("cuantas")).toEqual([
      { name: "n", type: "integer", role: "measure", agg: "count_rows" },
    ]);
    expect(columns("solo")).toEqual([
      { name: "venta", type: "decimal", role: "measure", label: "Monto", agg: "sum" },
    ]);
  });
});

/**
 * The keys of two types, equal. `/queries/run` responds what `runQuery` returns with its strict
 * schema: a new field in `QueryRunResponse` that the schema does not know breaks the route on each
 * response that brings it (review of task 8). With different keys, this does not compile.
 */
type SameKeys<A, B> = [Exclude<keyof A, keyof B>, Exclude<keyof B, keyof A>] extends [never, never]
  ? true
  : false;
const runKeysMatch: SameKeys<QueryRunResponse, z.input<typeof runResultSchema>> = true;

describe("el formato de las columnas no cambia la respuesta de runQuery (revisión)", () => {
  it("con un dataset que tiene formato, la respuesta pasa por el esquema de `/queries/run`", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false, [
      plainColumn("region", "text"),
      { ...plainColumn("monto", "decimal"), format: "currency", decimals: 2 },
    ]);
    const result = await runQuery(instance(db), ana, workspaceId, {
      target: { kind: "dataset", datasetId: ventas, source: "published" },
      params: {},
      origin: "editor",
    });
    expect(runResultSchema.safeParse(result).error?.issues ?? []).toEqual([]);
    expect(Object.keys(result)).not.toContain("columnSettings");
    expect(runKeysMatch).toBe(true);
  });
});

describe("un permiso negado a mitad de camino", () => {
  it("sale como parte `forbidden` y queda anotado una vez por junta", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const beto = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `beto-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
    const open = await openPage(
      { ventas },
      [card("total", "ventas", sum("ventas")), card("norte", "ventas", sum("ventas", "norte"))],
      beto,
    );
    // They are removed from the workspace after opening the request: the engine reads it again.
    await db.execute(sql`delete from member where user_id = ${beto.userId}`);
    const denied: string[] = [];
    const parts = await collect(
      pageDataProvider(instance(db), beto, workspaceId, {
        parallel: 6,
        runner,
        registerDenied: (error) => denied.push(error.code),
      })(open),
    );
    expect(parts).toEqual([
      { widget: "total", status: "forbidden" },
      { widget: "norte", status: "forbidden" },
    ]);
    expect(denied).toEqual(["forbidden"]);
    expect(source.activity.queries).toBe(0);
  });
});

describe("declarar un dataset en una página pide poder leerlo (ADR 0183, revisión)", () => {
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  const pages = () => ({ db, widgets: mockRegistry(), reviewer: runner });
  const documentWith = (datasets: Record<string, string>, widgets: Record<string, unknown>[]) => ({
    schemaVersion: 1,
    title: "Ventas del mes",
    datasets: Object.fromEntries(Object.entries(datasets).map(([k, id]) => [k, { id }])),
    variables: {},
    widgets: widgets.map((w, i) => ({ ...w, layout: layoutAt(i * 2) })),
  });
  const codeOf = (promise: Promise<unknown>) =>
    promise.then(
      () => "ok",
      (error: unknown) => (isAppError(error) ? error.code : error),
    );

  it("quien edita páginas y no consultas no declara ni publica un dataset: al crear, al guardar y al publicar", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const maqui = await person("maqui", LAYOUT_ROLE.key);
    const widgets = [card("total", "ventas", sum("ventas"))];
    // Creating a page that declares a dataset they cannot read: no.
    expect(
      await codeOf(
        createPage(pages(), maqui, {
          workspaceId,
          name: "Tablero propio",
          slug: `propio-${uuidv7().slice(-12)}`,
          document: documentWith({ ventas }, widgets),
        }),
      ),
    ).toBe("forbidden");
    // A page without datasets yes: they edit pages.
    const made = await createPage(pages(), maqui, {
      workspaceId,
      name: "Tablero propio",
      slug: `propio-${uuidv7().slice(-12)}`,
      document: documentWith({}, []),
    });
    const target = { workspaceId, pageId: made.page.id };
    // Saving a version that declares it: no.
    expect(
      await codeOf(
        savePageVersion(pages(), maqui, {
          ...target,
          baseNumber: 1,
          document: documentWith({ ventas }, widgets),
        }),
      ),
    ).toBe("forbidden");
    // The version that declares it is saved by Ana, who can read it; publishing it, Maqui cannot.
    const byAna = await savePageVersion(pages(), ana, {
      ...target,
      baseNumber: 1,
      document: documentWith({ ventas }, widgets),
    });
    expect(
      await codeOf(publishPageVersion(pages(), maqui, { ...target, versionId: byAna.version.id })),
    ).toBe("forbidden");
    // Nothing was published, and through the page nothing runs.
    const shaped = await codeOf(
      runShapedQuery(instance(db), maqui, workspaceId, {
        datasetId: ventas,
        params: {},
        results: new Map([["total", { slots: {} }]]),
        variables: {},
        runner,
        page: { pageId: made.page.id },
      }),
    );
    expect(shaped).toBe("forbidden");
    expect(source.activity.queries).toBe(0);
    // Going back to a version that no longer publishes anything, on the other hand, they can: it
    // opens no dataset.
    await publishPageVersion(pages(), ana, { ...target, versionId: byAna.version.id });
    expect(
      await codeOf(publishPageVersion(pages(), maqui, { ...target, versionId: made.version.id })),
    ).toBe("ok");
    // And going back to the one that declares the dataset neither: publishing is opening it again.
    expect(
      await codeOf(publishPageVersion(pages(), maqui, { ...target, versionId: byAna.version.id })),
    ).toBe("forbidden");
  });

  it("does not let who edits pages and not queries read a dataset with what is not saved (ADR 0329)", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const maqui = await person("maqui", LAYOUT_ROLE.key);
    const widgets = [card("total", "ventas", sum("ventas"))];
    // The published page gives its total to whoever sees it, and nothing else of that dataset.
    const made = await createPage(pages(), ana, {
      workspaceId,
      name: "Board",
      slug: `board-${uuidv7().slice(-12)}`,
      document: documentWith({ ventas }, widgets),
    });
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
    const written = { ...target, document: documentWith({ ventas }, widgets) };
    const ask = { widgets: ["total"], variables: {}, strict: true };
    expect(await codeOf(loadWrittenPage(pages(), maqui, written))).toBe("forbidden");
    expect(await codeOf(openWrittenData(pages(), maqui, written, ask))).toBe("forbidden");
    expect(await codeOf(openWrittenData(pages(), ana, written, ask))).toBe("ok");
    expect(source.activity.queries).toBe(0);
  });

  it("el calendario de una regla pide lo mismo: ni la regla ni la página que la nombra lo abren sin poder leerlo", async () => {
    const calendar = await newDataset(
      SAMPLE_PORT,
      "select date '2031-03-01' as dia, date '2030-03-02' as contra",
      false,
      [plainColumn("dia", "date"), plainColumn("contra", "date")],
    );
    const maqui = await person("maqui", LAYOUT_ROLE.key);
    const byCalendar = {
      kind: "calendar",
      datasetId: calendar,
      dateColumn: "dia",
      compareColumn: "contra",
    } as const;
    const byYear = { kind: "shift", amount: 1, unit: "year" } as const;
    // Whoever only edits pages keeps the rules that shift dates, and does not point one at a dataset.
    expect(
      await codeOf(
        createComparisonRule({ db }, maqui, {
          workspaceId,
          name: "propia",
          alignment: byCalendar,
        }),
      ),
    ).toBe("forbidden");
    const own = await createComparisonRule({ db }, maqui, {
      workspaceId,
      name: "propia",
      alignment: byYear,
    });
    const change = { workspaceId, ruleId: own.id, baseRevision: own.revision };
    expect(
      await codeOf(updateComparisonRule({ db }, maqui, { ...change, alignment: byCalendar })),
    ).toBe("forbidden");

    await createComparisonRule({ db }, ana, {
      workspaceId,
      name: "feriados",
      alignment: byCalendar,
    });
    const naming = (name: string) => ({
      ...documentWith({}, []),
      variables: { contra: { type: "comparison", default: { kind: "rule", name } } },
    });
    const create = (who: Actor, name: string) =>
      createPage(pages(), who, {
        workspaceId,
        name: "Tablero propio",
        slug: `propio-${uuidv7().slice(-12)}`,
        document: naming(name),
      });
    expect(await codeOf(create(maqui, "feriados"))).toBe("forbidden");
    const made = await create(maqui, "propia");
    const target = { workspaceId, pageId: made.page.id };
    const next = { ...target, baseNumber: 1, document: naming("feriados") };
    expect(await codeOf(savePageVersion(pages(), maqui, next))).toBe("forbidden");
    const byAna = await savePageVersion(pages(), ana, next);
    const publish = { ...target, versionId: byAna.version.id };
    expect(await codeOf(publishPageVersion(pages(), maqui, publish))).toBe("forbidden");
    expect(await codeOf(publishPageVersion(pages(), ana, publish))).toBe("ok");
    // Bringing it back once deleted is publishing it again.
    await deletePage(pages(), ana, target);
    expect(await codeOf(restorePage(pages(), maqui, target))).toBe("forbidden");
    expect(await codeOf(restorePage(pages(), ana, target))).toBe("ok");
  });

  it("restaurar una página publicada pide leer sus datasets; una sin publicar, no", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const maqui = await person("maqui", LAYOUT_ROLE.key);
    const made = await createPage(pages(), ana, {
      workspaceId,
      name: "Tablero de Ana",
      slug: `ana-${uuidv7().slice(-12)}`,
      document: documentWith({ ventas }, [card("total", "ventas", sum("ventas"))]),
    });
    const target = { workspaceId, pageId: made.page.id };
    await deletePage(pages(), ana, target);
    // Without publishing it opens no data: whoever edits pages can bring it back.
    expect(await codeOf(restorePage(pages(), maqui, target))).toBe("ok");
    await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
    await deletePage(pages(), ana, target);
    expect(await codeOf(restorePage(pages(), maqui, target))).toBe("forbidden");
    expect(await codeOf(restorePage(pages(), ana, target))).toBe("ok");
  });

  it("si a quien publicó le quitan el permiso después, la página sigue entregando lo que publicó", async () => {
    // Decision of ADR 0183 (point 3): the publication belongs to the page, not to whoever made it.
    // Whoever administers closes access by unpublishing or changing the page, or with row access.
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const elsa = await person("elsa", "editor");
    const beto = await person("beto", "viewer");
    const made = await createPage(pages(), elsa, {
      workspaceId,
      name: "Tablero de Elsa",
      slug: `elsa-${uuidv7().slice(-12)}`,
      document: documentWith({ ventas }, [card("total", "ventas", sum("ventas"))]),
    });
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages(), elsa, { ...target, versionId: made.version.id });
    await db
      .update(member)
      .set({ role: "viewer" })
      .where(and(eq(member.userId, elsa.userId), eq(member.workspaceId, workspaceId)));
    const open = await openPageData(pages(), beto, target, {
      versionId: made.version.id,
      widgets: ["total"],
    });
    const parts = await collect(
      pageDataProvider(instance(db), beto, workspaceId, {
        parallel: 6,
        registerDenied: ignore,
        runner,
      })(open),
    );
    expect(parts.map(rowsOf)).toEqual([[["215.50"]]]);
  });
});

describe("una conexión con umbral de aviso (ADR 0090): publicar la página es la confirmación", () => {
  const columns = [
    plainColumn("tienda", "text"),
    plainColumn("momento", "datetime"),
    plainColumn("monto", "decimal"),
    plainColumn("cliente", "integer"),
  ];
  const total: NonNullable<PageWidget["data"]> = {
    dataset: "muchas",
    params: {},
    shape: { measures: [{ name: "filas", agg: "count_rows" }] },
    slots: { value: ["filas"] },
  };

  it("quien solo ve recibe sus datos sin confirmar, y la lectura queda marcada con la página", async () => {
    const muchas = await newDataset(BIG_PORT, 'select * from "tienda"."muchas"', false, columns);
    const [row] = await db
      .select({ connectionId: dataset.connectionId })
      .from(dataset)
      .where(eq(dataset.id, muchas));
    const connectionId = row?.connectionId ?? "";
    // One mega: the source estimates several for reading the whole table.
    await updateConnection(roomy(instance(db)), ana, {
      workspaceId,
      connectionId,
      queryLimits: { confirmReadMb: 1 },
    });
    // Outside the page, whoever runs still has to confirm (ADR 0090, unchanged).
    const direct = await runQuery(instance(db, BIG_CEILING), ana, workspaceId, {
      target: { kind: "dataset", datasetId: muchas, source: "published" },
      params: {},
      origin: "editor",
    }).then(
      () => "ok",
      (error: unknown) => (isAppError(error) ? error.details.reason : error),
    );
    expect(direct).toBe("read_confirmation_required");

    const beto = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `beto-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
    const open = await openPage({ muchas }, [card("total", "muchas", total)], beto);
    const parts = await collect(
      pageDataProvider(instance(db, BIG_CEILING), beto, workspaceId, {
        parallel: 6,
        registerDenied: ignore,
        runner,
      })(open),
    );
    expect(parts.map(rowsOf)).toEqual([[[100_000]]]);
    // Marked in the history and in the audit, in Beto's name and with the page that asked for it.
    const runs = await db
      .select()
      .from(queryRun)
      .where(and(eq(queryRun.workspaceId, workspaceId), eq(queryRun.userId, beto.userId)));
    expect(runs).toEqual([expect.objectContaining({ readUnconfirmed: true, status: "succeeded" })]);
    const audit = (
      await listAudit(db, { workspaceId, action: "query_run.read_unconfirmed" }, { limit: 10 })
    ).rows;
    expect(audit).toEqual([
      expect.objectContaining({
        actorId: beto.userId,
        entityId: muchas,
        after: expect.objectContaining({
          origin: "page",
          pageId: open.page.view.id,
          confirmReadBytes: 1024 * 1024,
        }),
      }),
    ]);
  }, 60_000);

  it("una página que no declara el dataset no hace de confirmación, ni para quien edita consultas", async () => {
    const muchas = await newDataset(BIG_PORT, 'select * from "tienda"."muchas"', false, columns);
    const [row] = await db
      .select({ connectionId: dataset.connectionId })
      .from(dataset)
      .where(eq(dataset.id, muchas));
    await updateConnection(roomy(instance(db)), ana, {
      workspaceId,
      connectionId: row?.connectionId ?? "",
      queryLimits: { confirmReadMb: 1 },
    });
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const open = await openPage({ ventas }, [card("total", "ventas", sum("ventas"))]);
    const reason = await runQuery(instance(db, BIG_CEILING), ana, workspaceId, {
      target: { kind: "dataset", datasetId: muchas, source: "published" },
      params: {},
      origin: "page",
      page: { pageId: open.page.view.id },
    }).then(
      () => "ok",
      (error: unknown) => (isAppError(error) ? error.details.reason : error),
    );
    expect(reason).toBe("read_confirmation_required");
  }, 60_000);
});

describe("el acceso por columna vale por la ruta (connection-boundary, SHAPED_CALLERS)", () => {
  it("una columna oculta no llega a quien no la ve, y una sensible le llega vacía", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const beto = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `beto-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
    const rowsWidget = (id: string) => ({
      id,
      type: "text",
      typeVersion: 1,
      layout: layoutAt(0),
      options: { text: "Las ventas" },
      data: { dataset: "ventas", params: {}, slots: { values: ["region", "monto"] } },
    });
    const widgets = [rowsWidget("filas"), card("total", "ventas", sum("ventas"))];
    const read = async (actor: Actor) => {
      const open = await openPage({ ventas }, widgets, actor);
      const parts = await collect(
        pageDataProvider(instance(db), actor, workspaceId, {
          parallel: 6,
          registerDenied: ignore,
          runner,
        })(open),
      );
      return new Map(parts.map((p) => [p.widget, p]));
    };
    const main = (part: WidgetDataPart | undefined) =>
      part?.status === "ok" ? part.data.main : part?.status;

    // Sensitive: Ana (with `sensitive_data.view`) sees it; Beto receives it empty and marked.
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: ventas,
      rows: [],
      columns: [{ column: "monto", class: "sensitive" }],
    });
    const forAna = await read(ana);
    expect(main(forAna.get("total"))).toMatchObject({ rows: [["215.50"]] });
    const forBeto = await read(beto);
    expect(main(forBeto.get("filas"))).toMatchObject({
      columns: [
        expect.objectContaining({ name: "region" }),
        expect.objectContaining({ name: "monto", masked: true }),
      ],
      rows: [
        ["norte", null],
        ["sur", null],
        ["norte", null],
      ],
    });
    expect(main(forBeto.get("total"))).toMatchObject({ rows: [[null]] });

    // Hidden: it does not reach Beto. What names it comes out with an error and without any value
    // of it; what does not name it comes out whole, without it.
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: ventas,
      rows: [],
      columns: [{ column: "monto", class: "hidden" }],
    });
    const regionsWidget = {
      ...rowsWidget("regiones"),
      data: { dataset: "ventas", params: {}, slots: { values: ["region"] } },
    };
    const open = await openPage({ ventas }, [...widgets, regionsWidget], beto);
    const hidden = new Map(
      (
        await collect(
          pageDataProvider(instance(db), beto, workspaceId, {
            parallel: 6,
            registerDenied: ignore,
            runner,
          })(open),
        )
      ).map((p) => [p.widget, p]),
    );
    expect(hidden.get("filas")?.status).toBe("error");
    expect(hidden.get("total")?.status).toBe("error");
    expect(main(hidden.get("regiones"))).toMatchObject({
      columns: [expect.objectContaining({ name: "region" })],
      rows: [["norte"], ["sur"], ["norte"]],
    });
    const everything = textOf(hidden);
    for (const amount of ["120.00", "80.50", "15.00", "215.50", "monto"]) {
      expect(everything).not.toContain(amount);
    }
  });
});

describe("what the analyst reads of a page (ADR 0300)", () => {
  const rows = (id: string) => ({
    id,
    type: "text",
    typeVersion: 1,
    layout: layoutAt(0),
    options: { text: "Sales" },
    data: { dataset: "ventas", params: {}, slots: { values: ["region", "monto"] } },
  });
  const main = (part: WidgetDataPart | undefined) =>
    part?.status === "ok" ? part.data.main : part?.status;

  async function scene(level: "rows" | "aggregates" | "structure" | null) {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    await db
      .update(connection)
      .set({ agentOutput: level })
      .where(eq(connection.workspaceId, workspaceId));
    const beto = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `beto-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
    const byRegion = {
      dataset: "ventas",
      params: {},
      shape: { groupBy: ["region"], measures: [{ name: "venta", agg: "sum", field: "monto" }] },
      slots: { values: ["region", "venta"] },
    };
    const widgets = [
      rows("rows"),
      card("total", "ventas", sum("ventas")),
      { ...rows("groups"), data: byRegion },
    ];
    const read = async (actor: Actor, reader?: "agent") => {
      const open = await openPage({ ventas }, widgets, actor);
      const parts = await collect(
        pageDataProvider({ ...instance(db), agentOutput: "rows" }, actor, workspaceId, {
          parallel: 6,
          registerDenied: ignore,
          runner,
          reader,
        })(open),
      );
      return new Map(parts.map((p) => [p.widget, p]));
    };
    return { ventas, beto, read };
  }

  it("is empty where a column is sensitive, also for who sees it on screen", async () => {
    const { ventas, read } = await scene("rows");
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: ventas,
      rows: [],
      columns: [{ column: "monto", class: "sensitive" }],
    });
    expect(main((await read(ana)).get("total"))).toMatchObject({ rows: [["215.50"]] });
    const asAgent = await read(ana, "agent");
    expect(main(asAgent.get("total"))).toMatchObject({ rows: [[null]] });
    const everything = textOf(asAgent);
    for (const amount of ["120.00", "80.50", "15.00", "215.50"]) {
      expect(everything).not.toContain(amount);
    }
  });

  it("gets totals and no rows from a connection that only gives summaries", async () => {
    const { read } = await scene("aggregates");
    const parts = await read(ana, "agent");
    expect(main(parts.get("rows"))).not.toMatchObject({ rows: expect.anything() });
    expect(main(parts.get("total"))).toMatchObject({ rows: [["215.50"]] });
    expect(JSON.stringify(parts.get("rows"))).not.toContain("norte");
  });

  it("is told how many groups a connection keeps back, and the person's page is not", async () => {
    const { read } = await scene("aggregates");
    await db
      .update(connection)
      .set({ agentMinRows: 2 })
      .where(eq(connection.workspaceId, workspaceId));
    // The north has two rows behind it and the south, one.
    const asAgent = (await read(ana, "agent")).get("groups");
    expect(main(asAgent)).toMatchObject({ rows: [["norte", expect.anything()]] });
    expect(asAgent).toMatchObject({ withheld: { main: { groups: 1 } } });
    const seen = (await read(ana)).get("groups");
    expect(main(seen)).toMatchObject({ rows: [expect.anything(), expect.anything()] });
    expect(seen).not.toHaveProperty("withheld");
  });

  it("gets nothing from a connection that gives agents no data", async () => {
    const { read } = await scene("structure");
    const parts = await read(ana, "agent");
    const everything = JSON.stringify([...parts.values()]);
    for (const value of ["norte", "sur", "120.00", "215.50"]) {
      expect(everything).not.toContain(value);
    }
    expect([...parts.values()].every((p) => p.status !== "ok")).toBe(true);
  });

  it("keeps the rows of whoever asks", async () => {
    const { ventas, beto, read } = await scene("rows");
    const region = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "region",
      type: "text",
    });
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: region.id,
      subject: { userId: beto.userId },
      grant: { all: false, values: ["norte"] },
    });
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: ventas,
      rows: [{ column: "region", attributeId: region.id }],
      columns: [],
    });
    const asAgent = await read(beto, "agent");
    expect(main(asAgent.get("total"))).toMatchObject({ rows: [["135.00"]] });
    const everything = textOf(asAgent);
    expect(everything).toContain('"norte"');
    expect(everything).not.toContain('"sur"');
    expect(everything).not.toContain("80.50");
    expect(main(asAgent.get("rows"))).toEqual(main((await read(beto)).get("rows")));
  });
});

describe("what the analyst answers (ADR 0300)", () => {
  const model = engineCatalog()[0]?.models[0]?.id ?? "";
  const KEY_TEXT = "sk-test-the-key-of-this-workspace";

  async function setUp(
    level: "rows" | "aggregates" | "structure" = "rows",
    questionsPerDay: number | null = null,
  ) {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    await db
      .update(connection)
      .set({ agentOutput: level })
      .where(eq(connection.workspaceId, workspaceId));
    const pageDeps = { db, widgets: mockRegistry(), reviewer: runner };
    const made = await createPage(pageDeps, ana, {
      workspaceId,
      name: "Sales",
      slug: `sales-${uuidv7().slice(-12)}`,
      document: {
        schemaVersion: 1,
        title: "Sales",
        datasets: { ventas: { id: ventas } },
        variables: {},
        widgets: [card("total", "ventas", sum("ventas"))],
      },
    });
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pageDeps, ana, { ...target, versionId: made.version.id });
    await saveAnalystSettings({ db, box }, ana, workspaceId, {
      provider: "anthropic",
      model,
      apiKey: KEY_TEXT,
      questionsPerDay,
    });
    const ask = (engine: ScriptedEngine, question?: string) =>
      askAnalyst(
        {
          page: pageDeps,
          query: { ...instance(db), agentOutput: "rows" },
          box,
          engineFor: (choice) => {
            expect(choice.apiKey).toBe(KEY_TEXT);
            return engine;
          },
          parallel: 6,
          registerDenied: ignore,
          environment: { locale: "en-US", timeZone: "UTC" },
          screen: async () => ({ language: "en", reasonText: (reason) => reason }),
          runner,
        },
        ana,
        target,
        { data: { versionId: made.version.id, widgets: ["total"] }, question },
      );
    return { ventas, ask };
  }

  const turns = () => db.select().from(analystTurn).where(eq(analystTurn.workspaceId, workspaceId));

  it("keeps the sentences whose figures were sent and leaves the others out, after one retry", async () => {
    const { ask } = await setUp();
    const engine = scriptedEngine("- Total sales were 215.50 so far.\n- That is 12 % more.");
    const answer = await ask(engine);
    expect(engine.requests[0]?.message).toContain("215.50");
    expect(engine.requests).toHaveLength(2);
    expect(engine.requests[1]?.message).toContain("not in the data (12)");
    expect(answer).toMatchObject({ lines: ["Total sales were 215.50 so far."], removed: 1 });
    expect(await turns()).toMatchObject([{ outcome: "ok" }]);
  });

  it("sends nothing of a sensitive column", async () => {
    const { ventas, ask } = await setUp();
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: ventas,
      rows: [],
      columns: [{ column: "monto", class: "sensitive" }],
    });
    const engine = scriptedEngine("The data do not say.");
    await ask(engine, "How much was sold?");
    expect(engine.requests[0]?.message).toContain("How much was sold?");
    expect(engine.requests[0]?.message).not.toContain("215");
  });

  it("calls no model when a connection gives agents no data", async () => {
    const { ask } = await setUp("structure");
    const engine = scriptedEngine("Anything.");
    expect(await ask(engine)).toMatchObject({ lines: [], unread: 1 });
    expect(engine.requests).toEqual([]);
    expect(await turns()).toEqual([]);
  });

  it("stops at the person's daily limit, before anything is sent", async () => {
    const { ask } = await setUp("rows", 1);
    await ask(scriptedEngine("Fine."));
    const second = scriptedEngine("Fine.");
    await expect(ask(second)).rejects.toMatchObject({
      code: "rate_limited",
      details: { reason: "analyst_daily_limit" },
    });
    expect(second.requests).toEqual([]);
  });

  it("lets only one of two questions asked at once take the last turn", async () => {
    const { ask } = await setUp("rows", 1);
    const both = await Promise.allSettled([
      ask(scriptedEngine("Fine.")),
      ask(scriptedEngine("Fine.")),
    ]);
    expect(both.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await turns()).toHaveLength(1);
  });

  it("says why there is no answer without repeating what the provider said", async () => {
    const { ask } = await setUp();
    const broken: ScriptedEngine = {
      requests: [],
      complete: async () => {
        throw new EngineError("key_rejected");
      },
    };
    await expect(ask(broken)).rejects.toMatchObject({
      code: "source_error",
      details: { reason: "analyst_key_rejected" },
    });
    expect(await turns()).toMatchObject([{ outcome: "failed" }]);
  });

  it("stores the key sealed, audits without it and never sends it to another provider", async () => {
    await setUp();
    const stored = JSON.stringify([
      await db.select().from(analystSettings).where(eq(analystSettings.workspaceId, workspaceId)),
      await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId)),
    ]);
    expect(stored).toContain("analyst_settings.changed");
    expect(stored).not.toContain(KEY_TEXT);
    const view = await getAnalystSettings(db, workspaceId);
    expect(view).toEqual({ provider: "anthropic", model, questionsPerDay: null });
    await expect(
      saveAnalystSettings({ db, box }, ana, workspaceId, {
        provider: "openai",
        model: engineCatalog()[1]?.models[0]?.id,
        apiKey: "",
        questionsPerDay: null,
      }),
    ).rejects.toMatchObject({ details: { field: "apiKey" } });
    const viewer = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `vera-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
    await expect(removeAnalystSettings({ db }, viewer, workspaceId)).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});

describe("un widget con fórmulas (ADR 0274)", () => {
  const COLUMNS = [
    plainColumn("region", "text"),
    { ...plainColumn("monto", "decimal"), format: "currency" as const, currency: "XQB" },
  ];
  const formula = (name: string, text: string, more: { showFormula?: boolean } = {}) => {
    const parsed = parseFormula(text, { kind: "dataset", isMeasure: (one) => one === "venta" });
    if (!parsed.ok) throw new Error(`${text}: ${parsed.problem.reason}`);
    return { name, op: "formula", formula: parsed.formula, ...more } as const;
  };
  const SHARE = "[venta] / TOTAL([venta])";
  const byRegion = (...calculated: ReturnType<typeof formula>[]) => ({
    dataset: "ventas",
    params: {},
    shape: {
      groupBy: ["region"],
      measures: [{ name: "venta", agg: "sum", field: "monto" }],
      calculated,
      sort: [{ field: "region", direction: "asc" }],
    },
    slots: { values: calculated.map(({ name }) => name) },
  });
  const pages = () => ({ db, widgets: mockRegistry(), reviewer: runner });

  /** Publishes a page with a widget and returns what each one receives. */
  async function publish(
    data: Record<string, unknown>,
    variables: Record<string, unknown> = {},
  ): Promise<{
    datasetId: string;
    read: (
      as: Actor,
      given?: Record<string, unknown>,
      limits?: typeof CEILING,
    ) => Promise<WidgetDataPart>;
  }> {
    const datasetId = await newDataset(
      SAMPLE_PORT,
      'select * from "tienda"."ventas"',
      false,
      COLUMNS,
    );
    const made = await createPage(pages(), ana, {
      workspaceId,
      name: `Tablero ${uuidv7().slice(-6)}`,
      slug: `tablero-${uuidv7().slice(-12)}`,
      document: {
        schemaVersion: 3,
        title: "Ventas",
        datasets: { ventas: { id: datasetId } },
        models: {},
        variables,
        widgets: [
          { ...card("w", "ventas", undefined), type: "text", options: { text: "Ventas" }, data },
        ],
      },
    });
    expect(made.check.problems).toEqual([]);
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
    return {
      datasetId,
      read: async (as, given = {}, limits = CEILING) => {
        const parts = await servePageData(
          pages(),
          as,
          target,
          { versionId: made.version.id, widgets: ["w"], variables: given, strict: true },
          pageDataProvider(instance(db, limits), as, workspaceId, {
            parallel: 6,
            registerDenied: ignore,
            runner,
          }),
        );
        const [part] = await collect(parts);
        if (part === undefined) throw new Error("El widget no llegó");
        return part;
      },
    };
  }

  it("llega calculado, con su moneda y con la fórmula que usa", async () => {
    const { read } = await publish(
      byRegion(
        formula("parte", SHARE),
        formula("doble", "SUM([monto]) * 2"),
        formula("reservada", "SUM([monto]) + 1", { showFormula: false }),
      ),
    );
    const part = await read(ana);
    if (part.status !== "ok") throw new Error(JSON.stringify(part));
    // norte 135.00 and sur 80.50 of 215.50.
    expect(part.data.main.rows.map((row) => row.map(Number))).toEqual([
      [expect.closeTo(135 / 215.5, 9), 270, 136],
      [expect.closeTo(80.5 / 215.5, 9), 161, 81.5],
    ]);
    const [share, double] = part.data.main.columns;
    expect(share).toMatchObject({ name: "parte", divided: true });
    expect(share).not.toHaveProperty("currency");
    expect(double).toMatchObject({ name: "doble", format: "currency", currency: "XQB" });
    expect(double).not.toHaveProperty("divided");
    // What belongs to the engine does not travel, and neither does the formula that whoever built
    // the page turned off.
    expect(double).not.toHaveProperty("magnitude");
    expect(part.formulas).toEqual([
      { field: "parte", text: SHARE },
      { field: "doble", text: "SUM([monto]) * 2" },
    ]);
    expect(parsePart(encodePart(part))).toMatchObject({ formulas: part.formulas });
  });

  it("una variable sin elegir deja la cuenta vacía y se dice cuál falta", async () => {
    const { read } = await publish(byRegion(formula("avance", "SUM([monto]) / @meta")), {
      meta: { type: "number", default: null },
    });
    const empty = await read(ana);
    expect(empty).toMatchObject({ status: "ok", emptyVariables: ["meta"] });
    expect(rowsOf(empty)).toEqual([[null], [null]]);
    const chosen = await read(ana, { meta: 10 });
    expect(chosen).not.toHaveProperty("emptyVariables");
    const rows = rowsOf(chosen) as unknown[][];
    expect(rows.map(([value]) => Number(value))).toEqual([13.5, 8.05]);
  });

  it("a quien no ve una columna no le llega ni la cifra ni el texto que la nombra", async () => {
    const beto = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `beto-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
    const { datasetId, read } = await publish(byRegion(formula("doble", "SUM([monto]) * 2")));
    const classed = (columnClass: "sensitive" | "hidden") =>
      setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId,
        rows: [],
        columns: [{ column: "monto", class: columnClass }],
      });
    await classed("sensitive");
    const masked = await read(beto);
    expect(rowsOf(masked)).toEqual([[null], [null]]);
    expect(masked).toMatchObject({ data: { main: { columns: [{ masked: true }] } } });
    expect(rowsOf(await read(ana))).not.toEqual([[null], [null]]);

    await classed("hidden");
    const hidden = await read(beto);
    expect(hidden.status).toBe("error");
    expect(JSON.stringify(hidden)).not.toContain("monto");
  });

  it("si la tabla no cabe y la fuente no resume, dice que son muchos datos y no da una parte", async () => {
    const { read } = await publish(byRegion(formula("parte", SHARE)));
    const part = await read(ana, {}, { ...CEILING, maxRows: 2 });
    expect(part).toMatchObject({ status: "error", cause: "too_much_data" });
  });
});

describe("las variables de la vista (tarea 10 en main, ronda 3)", () => {
  /**
   * The `region` parameter of the dataset: without a value, the block does not get in and all come
   * out.
   */
  const REGION: DatasetParameter = {
    name: "region",
    label: null,
    required: false,
    type: "text",
    default: null,
    validation: { minLength: null, maxLength: null },
  };
  const BY_REGION = 'select * from "tienda"."ventas" [[ where "region" = {{region}} ]]';
  const choice = (value: string) => ({ type: "choice", default: value });
  /**
   * The sum of `monto` of the `ventas` dataset, with its `region` parameter taken from that
   * variable.
   */
  const totalBy = (variable: string): NonNullable<PageWidget["data"]> => ({
    ...sum("ventas"),
    params: { region: { kind: "variable", name: variable } },
  });
  const pages = () => ({ db, widgets: mockRegistry(), reviewer: runner });

  /** Publishes a page with those variables and widgets; returns how to ask for its data. */
  async function publish(
    datasets: Record<string, string>,
    variables: Record<string, unknown>,
    widgets: Record<string, unknown>[],
  ) {
    const made = await createPage(pages(), ana, {
      workspaceId,
      name: `Tablero ${uuidv7().slice(-6)}`,
      slug: `tablero-${uuidv7().slice(-12)}`,
      document: {
        schemaVersion: 1,
        title: "Ventas por zona",
        datasets: Object.fromEntries(Object.entries(datasets).map(([k, id]) => [k, { id }])),
        variables,
        widgets: widgets.map((w, i) => ({ ...w, layout: layoutAt(i * 2) })),
      },
    });
    expect(made.check.problems).toEqual([]);
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
    const ids = widgets.map((w) => String(w.id));
    /** What the route does: the strict door with the variables the viewer sent. */
    return async (as: Actor, given: Record<string, unknown>) => {
      const parts = await servePageData(
        pages(),
        as,
        target,
        { versionId: made.version.id, widgets: ids, variables: given, strict: true },
        pageDataProvider(instance(db), as, workspaceId, {
          parallel: 6,
          registerDenied: ignore,
          runner,
        }),
      );
      return new Map((await collect(parts)).map((p) => [p.widget, rowsOf(p)]));
    };
  }
  const rejection = (promise: Promise<unknown>) =>
    promise.then(
      () => "ok",
      (error: unknown) =>
        isAppError(error) ? { code: error.code, ...error.details } : String(error),
    );

  it("cada widget recibe sus datos con las variables de la vista, no con las de la página", async () => {
    const ventas = await newDataset(SAMPLE_PORT, BY_REGION, false, SALES_COLUMNS, [REGION]);
    const ask = await publish({ ventas }, { zona: choice("norte") }, [
      card("total", "ventas", totalBy("zona")),
    ]);
    // With the page value, norte: 120.00 + 15.00.
    expect(await ask(ana, {})).toEqual(new Map([["total", [["135.00"]]]]));
    // With that of the view (the address or the preference, ADR 0178), sur.
    expect(await ask(ana, { zona: "sur" })).toEqual(new Map([["total", [["80.50"]]]]));
  });

  it("dos widgets con variables distintas no comparten consulta; con los mismos valores, sí", async () => {
    const ventas = await newDataset(SAMPLE_PORT, BY_REGION, false, SALES_COLUMNS, [REGION]);
    const ask = await publish({ ventas }, { zona: choice("norte"), otra: choice("norte") }, [
      card("a", "ventas", totalBy("zona")),
      card("b", "ventas", totalBy("otra")),
    ]);
    const before = source.activity.queries;
    expect(await ask(ana, { zona: "norte", otra: "sur" })).toEqual(
      new Map([
        ["a", [["135.00"]]],
        ["b", [["80.50"]]],
      ]),
    );
    // Two different values of the parameter: two queries.
    expect(source.activity.queries).toBe(before + 2);
    // Two variables with the same value: both widgets ask the same, one query.
    expect(await ask(ana, { zona: "sur", otra: "sur" })).toEqual(
      new Map([
        ["a", [["80.50"]]],
        ["b", [["80.50"]]],
      ]),
    );
    expect(source.activity.queries).toBe(before + 3);
  });

  it("una variable que la página no declara, o un valor que no calza, se rechaza diciendo cuál", async () => {
    const ventas = await newDataset(SAMPLE_PORT, BY_REGION, false, SALES_COLUMNS, [REGION]);
    const ask = await publish({ ventas }, { zona: choice("norte") }, [
      card("total", "ventas", totalBy("zona")),
    ]);
    const before = source.activity.queries;
    expect(await rejection(ask(ana, { inventada: "x" }))).toMatchObject({
      code: "validation_failed",
      reason: "unknown_variable",
      name: "inventada",
    });
    expect(await rejection(ask(ana, { zona: 7 }))).toMatchObject({
      code: "validation_failed",
      reason: "invalid_variable_value",
      name: "zona",
    });
    // Nothing reached the source.
    expect(source.activity.queries).toBe(before);
  });

  it("quien solo ve la página no pide con variables otra cosa que la que la página permite", async () => {
    const ventas = await newDataset(SAMPLE_PORT, BY_REGION, false, SALES_COLUMNS, [REGION]);
    const beto = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `beto-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
    const ask = await publish(
      { ventas },
      {
        zona: choice("norte"),
        medida: { type: "field", choices: [{ field: "monto" }], default: "monto" },
        contra: { type: "comparison", default: { kind: "previous_period" } },
      },
      [
        card("total", "ventas", totalBy("zona")),
        // This one fixes its parameter in the page: no variable changes it.
        card("fijo", "ventas", {
          ...sum("ventas"),
          params: { region: { kind: "value", value: "norte" } },
        }),
      ],
    );
    expect(await ask(beto, { zona: "sur" })).toEqual(
      new Map([
        ["total", [["80.50"]]],
        ["fijo", [["135.00"]]],
      ]),
    );
    // The fixed parameter is not a variable of the page: naming it is rejected.
    expect(await rejection(ask(beto, { region: "sur" }))).toMatchObject({
      reason: "unknown_variable",
      name: "region",
    });
    // A field that is not among the variable's candidates.
    expect(await rejection(ask(beto, { medida: "region" }))).toMatchObject({
      reason: "invalid_variable_value",
      name: "medida",
    });
    // A comparison rule the page does not name (it does not add rules or their calendars).
    expect(
      await rejection(ask(beto, { contra: { kind: "rule", name: "inventada" } })),
    ).toMatchObject({ reason: "invalid_variable_value", name: "contra" });
  });

  it("una variable no ensancha el acceso por fila: Beto ve el norte y pidiendo el sur no recibe nada", async () => {
    const ventas = await newDataset(SAMPLE_PORT, BY_REGION, false, SALES_COLUMNS, [REGION]);
    const beto = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `beto-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
    const region = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "region",
      type: "text",
    });
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: region.id,
      subject: { userId: beto.userId },
      grant: { all: false, values: ["norte"] },
    });
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: ventas,
      rows: [{ column: "region", attributeId: region.id }],
      columns: [],
    });
    const ask = await publish({ ventas }, { zona: choice("norte") }, [
      card("total", "ventas", totalBy("zona")),
    ]);
    expect(await ask(beto, { zona: "norte" })).toEqual(new Map([["total", [["135.00"]]]]));
    expect(await ask(beto, { zona: "sur" })).toEqual(new Map([["total", [[null]]]]));
  });

  it("si la página se republicó sin la variable, quien pide con la versión vieja recibe el 409, no un rechazo de la variable (revisión)", async () => {
    const ventas = await newDataset(SAMPLE_PORT, BY_REGION, false, SALES_COLUMNS, [REGION]);
    const document = (variables: Record<string, unknown>, data: PageWidget["data"]) => ({
      schemaVersion: 1,
      title: "Ventas por zona",
      datasets: { ventas: { id: ventas } },
      variables,
      widgets: [{ ...card("total", "ventas", data), layout: layoutAt(0) }],
    });
    const made = await createPage(pages(), ana, {
      workspaceId,
      name: `Tablero ${uuidv7().slice(-6)}`,
      slug: `tablero-${uuidv7().slice(-12)}`,
      document: document({ zona: choice("norte") }, totalBy("zona")),
    });
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
    // While Beto looks at it with the zone sur, Ana publishes another version that no longer has
    // the variable.
    const next = await savePageVersion(pages(), ana, {
      ...target,
      baseNumber: 1,
      document: document({}, sum("ventas")),
    });
    await publishPageVersion(pages(), ana, { ...target, versionId: next.version.id });
    const asked = servePageData(
      pages(),
      ana,
      target,
      { versionId: made.version.id, widgets: ["total"], variables: { zona: "sur" }, strict: true },
      pageDataProvider(instance(db), ana, workspaceId, {
        parallel: 6,
        registerDenied: ignore,
        runner,
      }),
    );
    // The viewer reloads the page with the 409 («la página cambió»); with a 400 it stays in error.
    expect(await rejection(asked.then(collect))).toMatchObject({
      code: "conflict",
      reason: "stale_page_version",
    });
  });
});

describe("lo que quien pide manda no vuelve entero en el rechazo (K10, revisión)", () => {
  /** The cap on what a rejection can bring: roomy for a name of 64 and its reason. */
  const REJECTION_MAX_CHARS = 4096;
  const body = (variables: unknown) => ({
    protocol: 1,
    versionId: uuidv7(),
    variables,
    widgets: ["total"],
  });
  /**
   * The route reads the body like this: `readBody` with its schema, and the rejection comes out as
   * is.
   */
  async function readAsTheRoute(value: unknown): Promise<string> {
    const request = new Request("http://mixto.test/api", {
      method: "POST",
      body: JSON.stringify(value),
    });
    try {
      await readBody(request, pageDataRequestSchema);
    } catch (error) {
      if (!isAppError(error)) throw error;
      return JSON.stringify({ code: error.code, details: error.details });
    }
    return "aceptado";
  }
  /** Generated inputs: long names, many variables, huge or very nested values. */
  const longName = (length: number) => `n${"x".repeat(length - 1)}`;
  const many = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`v${i}`, "Norte"]));
  const nested = (depth: number): unknown => (depth === 0 ? "Norte" : [nested(depth - 1)]);
  const cases: [string, unknown][] = [
    ...[65, 1000, 50_000, 900_000].map((length): [string, unknown] => [
      `un nombre de ${length}`,
      { [longName(length)]: "Norte" },
    ]),
    ["un nombre de 1000 con muchas comillas", { ['"'.repeat(1000)]: "Norte" }],
    ["51 variables", many(51)],
    ["5000 variables", many(5000)],
    ["un valor de 900.000 caracteres", { zona: "x".repeat(900_000) }],
    ["una lista de 100.000 valores", { zona: Array.from({ length: 100_000 }, () => "Norte") }],
    ["un valor anidado mil veces", { zona: nested(1000) }],
  ];

  it.each(cases)("%s: se rechaza, y el rechazo es corto", async (_, variables) => {
    const answer = await readAsTheRoute(body(variables));
    expect(answer).not.toBe("aceptado");
    expect(answer.length).toBeLessThanOrEqual(REJECTION_MAX_CHARS);
    expect(answer).toContain('"code":"validation_failed"');
  });

  it("lo que la página puede declarar sigue entrando: 50 variables, un nombre de 40 y una lista de 100", async () => {
    const fit = {
      ...many(48),
      [longName(40)]: "Norte",
      zona: Array.from({ length: 100 }, () => "x".repeat(200)),
    };
    expect(await readAsTheRoute(body(fit))).toBe("aceptado");
  });

  it("la puerta estricta nombra a lo más un trozo de la variable que no conoce", async () => {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    const pages = { db, widgets: mockRegistry(), reviewer: runner };
    const made = await createPage(pages, ana, {
      workspaceId,
      name: `Tablero ${uuidv7().slice(-6)}`,
      slug: `tablero-${uuidv7().slice(-12)}`,
      document: {
        schemaVersion: 1,
        title: "Ventas",
        datasets: { ventas: { id: ventas } },
        variables: { zona: { type: "choice", default: "norte" } },
        widgets: [{ ...card("total", "ventas", sum("ventas")), layout: layoutAt(0) }],
      },
    });
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages, ana, { ...target, versionId: made.version.id });
    const name = longName(900_000);
    const failure = await openPageData(pages, ana, target, {
      versionId: made.version.id,
      widgets: ["total"],
      variables: { [name]: "Norte" },
      strict: true,
    }).then(
      () => null,
      (error: unknown) => (isAppError(error) ? error : null),
    );
    expect(failure?.details).toMatchObject({ reason: "unknown_variable" });
    expect(JSON.stringify(failure?.details).length).toBeLessThanOrEqual(REJECTION_MAX_CHARS);
  });
});

describe("what the parts of something make together (ADR 0403)", () => {
  const WHOLES = { all: {}, each: { rows: 1 } };
  const pages = { widgets: () => mockRegistry({ table: WHOLES }) };
  type Shape = NonNullable<NonNullable<PageWidget["data"]>["shape"]>;
  const measured = (agg: string, more: Partial<Shape> = {}) => ({
    shape: {
      groupBy: ["region"],
      measures: [{ name: "figure", agg, field: "monto" }],
      sort: [{ field: "region", direction: "asc" }],
      ...more,
    },
    slots: { rows: ["region"], values: ["figure"] },
  });
  /** The part of a table over the sales, as a page gives it to whoever looks at it. */
  async function read(
    asked: { shape: Record<string, unknown>; slots: Record<string, string[]> },
    options: { reader?: "agent"; type?: string } = {},
  ) {
    const ventas = await newDataset(SAMPLE_PORT, 'select * from "tienda"."ventas"', false);
    await db
      .update(connection)
      .set({ agentOutput: "rows" })
      .where(eq(connection.workspaceId, workspaceId));
    const deps = { db, widgets: pages.widgets(), reviewer: runner };
    const made = await createPage(deps, ana, {
      workspaceId,
      name: `Parts ${uuidv7().slice(-6)}`,
      slug: `parts-${uuidv7().slice(-12)}`,
      document: {
        schemaVersion: 3,
        title: "Parts",
        datasets: { ventas: { id: ventas } },
        models: {},
        variables: {},
        widgets: [
          {
            ...card("w", "ventas", undefined),
            type: options.type ?? "table",
            data: { dataset: "ventas", params: {}, ...asked },
          },
        ],
      },
    });
    expect(made.check.problems).toEqual([]);
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(deps, ana, { ...target, versionId: made.version.id });
    const open = await openPageData(deps, ana, target, {
      versionId: made.version.id,
      widgets: ["w"],
    });
    const query = { ...instance(db), agentOutput: "rows" as const };
    const provide = pageDataProvider(query, ana, workspaceId, {
      parallel: 6,
      registerDenied: ignore,
      runner,
      ...(options.reader ? { reader: options.reader } : {}),
    });
    const [part] = await collect(provide(open));
    if (part?.status !== "ok") throw new Error(JSON.stringify(part));
    return part.data;
  }
  const figure = (result: { rows: readonly (readonly unknown[])[] } | null | undefined) =>
    result && Number(Number(result.rows[0]?.at(-1)).toFixed(4));

  it("an average is asked for again without cuts, over the same rows and in the same query", async () => {
    const data = await read(measured("avg"));
    expect(data.main.rows.map(([name, value]) => [name, Number(value)])).toEqual([
      ["norte", 67.5],
      ["sur", 80.5],
    ]);
    // 215.50 over 3 sales: neither what the two averages add up to (148) nor their average (74).
    expect(figure(data.wholes?.all)).toBe(71.8333);
    expect(data.wholes?.all?.columns.map(({ name, agg }) => [name, agg])).toEqual([
      ["figure", "avg"],
    ]);
    // `each` keeps every cut the rows have: it is the rows.
    expect(data.wholes).not.toHaveProperty("each");
    expect(source.activity.queries).toBe(1);

    const north = {
      filters: [{ field: "region", op: "eq", value: { kind: "value", value: "norte" } }],
    };
    const filtered = await read(measured("avg", north as Partial<Shape>));
    expect(figure(filtered.wholes?.all)).toBe(67.5);
  });

  it("what adds up by parts is not asked for again", async () => {
    for (const agg of ["sum", "count"]) {
      expect(await read(measured(agg))).not.toHaveProperty("wholes");
    }
    // Nor for a type that does not say its rows are parts of something.
    const single = { ...measured("avg"), slots: { value: ["figure"] } };
    expect(await read(single, { type: "kpi-card" })).not.toHaveProperty("wholes");
  });

  it("with two cuts, each whole keeps the ones it says", async () => {
    const data = await read({
      shape: {
        groupBy: ["region", "monto"],
        measures: [{ name: "figure", agg: "max", field: "monto" }],
      },
      slots: { rows: ["region", "monto"], values: ["figure"] },
    });
    const each = data.wholes?.each;
    expect(each?.slots).toEqual({ rows: ["region"], values: ["figure"] });
    expect(new Map(each?.rows.map(([name, value]) => [name, Number(value)]))).toEqual(
      new Map([
        ["norte", 120],
        ["sur", 80.5],
      ]),
    );
    expect(figure(data.wholes?.all)).toBe(120);
  });

  it("what a cap of rows gathers is asked of each part, also when it adds up (ADR 0404)", async () => {
    const capped = (limit?: object) => ({
      shape: {
        groupBy: ["region", "monto"],
        measures: [{ name: "figure", agg: "sum", field: "monto" }],
        sort: [{ field: "monto", direction: "desc" }],
        ...(limit ? { limit } : {}),
      },
      slots: { rows: ["region", "monto"], values: ["figure"] },
    });
    const data = await read(capped({ count: 1, rest: true }));
    // Of the 95.50 it gathers, nobody says how much is of each region: the source does.
    expect(data.main.rows).toHaveLength(2);
    expect(new Map(data.wholes?.each?.rows.map(([name, value]) => [name, Number(value)]))).toEqual(
      new Map([
        ["norte", 135],
        ["sur", 80.5],
      ]),
    );
    expect(data.wholes).not.toHaveProperty("all");
    expect(source.activity.queries).toBe(1);
    expect(await read(capped())).not.toHaveProperty("wholes");
  });

  it("a ratio is worked out again", async () => {
    const formula = (text: string) => {
      const parsed = parseFormula(text, { kind: "dataset", isMeasure: (one) => one === "venta" });
      if (!parsed.ok) throw new Error(`${text}: ${parsed.problem.reason}`);
      return {
        shape: {
          groupBy: ["region"],
          measures: [{ name: "venta", agg: "sum", field: "monto" }],
          calculated: [{ name: "figure", op: "formula", formula: parsed.formula }],
          sort: [{ field: "region", direction: "asc" }],
        },
        slots: { rows: ["region"], values: ["figure"] },
      };
    };
    const ratio = await read(formula("[venta] / COUNTROWS()"));
    expect(figure(ratio.wholes?.all)).toBe(71.8333);
  });

  it("one that could not be worked out is said, and the rows still arrive", async () => {
    const real = runner.run.bind(runner);
    const run = vi.spyOn(runner, "run").mockImplementation(async (job, ...rest) => {
      const outcomes = new Map(await real(job, ...rest));
      for (const [key, request] of job.shapes) {
        if (request.shape?.groupBy) continue;
        outcomes.set(key, { ok: false, error: new AppError("validation_failed", "No figure") });
      }
      return outcomes;
    });
    try {
      const data = await read(measured("avg"));
      expect(data.main.rows).toHaveLength(2);
      expect(data.wholes).toEqual({ all: null });
    } finally {
      run.mockRestore();
    }
  });

  it("an agent is not given them", async () => {
    const data = await read(measured("avg"), { reader: "agent" });
    expect(data.main.rows).toHaveLength(2);
    expect(data).not.toHaveProperty("wholes");
  });
});
