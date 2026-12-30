/**
 * A saved dataset responds the same as live (F4 task 3, ADR 0269), against a real Postgres: the
 * rows, their order and their types, and the counts the store summarizes instead of the source.
 *
 * The data is made up and looks for what gets lost on copying: nulls, `NaN`, infinities, long
 * decimals, integers that do not fit in a machine number, dates outside the years that are written,
 * instants with zone, JSON with its own nulls, binaries and odd column names.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPostgresConnector, POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createReaderAccount, type ReaderAccount } from "@mixto/connector-postgres/testing";
import { createConnectorRegistry } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import {
  type Actor,
  createLogger,
  createSecretBox,
  groupField,
  OWNER_ROLE,
  type PageShape,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { closeDatabase, createDatabase, type Database, queryRun, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createPostgresMaterializationStore,
  createResultCache,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { mockRegistry } from "@mixto/widgets/testing";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WidgetDataPart } from "@/lib/viewer/protocol";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import { pageDataProvider } from "./page-data";
import { openPageData } from "./page-viewer";
import { createPage, publishPageVersion } from "./pages";
import { fingerprintKey, runQuery } from "./query-run";
import { runShapedQuery } from "./query-shape";
import { savedPlaceOf } from "./saved-copy";
import {
  DEFAULT_SAVED,
  getSavedDataset,
  refreshSavedDataset,
  type SavedDatasetDeps,
  setSavedDataset,
} from "./saved-datasets";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);
const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: COMPILED,
});

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const MB = 1024 * 1024;
const ROWS = 4000;
/**
 * The cap that cuts: with it, grouping is done by whoever stores the data and not by the shape
 * engine.
 */
const SMALL = 300;
const COPIED = 'Nombre "raro" de columna';

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let reader: ReaderAccount;
let dir: string;
let deps: SavedDatasetDeps;
let workspaceId: string;
let ana: Actor;
let beto: Actor;
/** The same text twice: one is queried live and the other saved. */
let live: string;
let saved: string;
let make: (name: string, query: string) => Promise<string>;
let role: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  reader = await createReaderAccount(t.url);
  dir = await mkdtemp(join(tmpdir(), "mixto-fidelidad-"));
  store = createPostgresMaterializationStore({
    pool: db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
    logger: createLogger({ sink: () => {} }),
  });
  await db.$client.query(
    `create schema fuente;
     create table fuente.ventas (
       id bigint, zona text, sku text, monto numeric(38,10), unidades integer,
       tasa double precision, peso real, activo boolean, dia date, momento timestamptz,
       hora timestamp, reloj time, extra jsonb, firma bytea, "Nombre ""raro"" de columna" text
     );
     insert into fuente.ventas
     select case when i % 97 = 0 then 9007199254740993 + i else i end,
       (array['Norte','norte','Sur','Ñuble','Aysén','aysen',null])[1 + i % 7],
       'sku-' || ((i * 7919) % 1499),
       case when i % 13 = 0 then null when i % 997 = 0 then 'NaN'::numeric
            else ((i * 1009) % 100003)::numeric / 100 + 0.0000000001 * (i % 9) end,
       case when i % 17 = 0 then null else i % 23 end,
       case when i % 19 = 0 then null when i % 991 = 0 then 'NaN'::float8
            when i % 983 = 0 then 'Infinity'::float8 when i % 977 = 0 then '-Infinity'::float8
            else (i % 400) * 0.1 end,
       case when i % 23 = 0 then null else ((i % 7) * 0.1)::real end,
       case when i % 29 = 0 then null else i % 2 = 0 end,
       case when i % 31 = 0 then null when i % 211 = 0 then 'infinity'::date
            when i % 193 = 0 then '0044-03-15 BC'::date when i % 191 = 0 then '0001-01-01'::date
            when i % 189 = 0 then '9999-12-31'::date else date '2026-01-01' + (i % 120) end,
       case when i % 37 = 0 then null when i % 181 = 0 then 'infinity'::timestamptz
            else timestamptz '2026-03-01 00:00:00.123+00' + (i % 45) * interval '1 day'
              + (i % 9) * interval '37 minutes' end,
       case when i % 41 = 0 then null
            else timestamp '2026-03-01 00:00:00' + (i % 45) * interval '1 day'
              + (i % 24) * interval '1 hour' end,
       case when i % 43 = 0 then null else time '00:00:00' + (i % 1440) * interval '1 minute' end,
       case when i % 7 = 0 then null when i % 5 = 0 then 'null'::jsonb
            when i % 3 = 0 then '"null"'::jsonb else jsonb_build_object('a', i % 4, 'b', null) end,
       case when i % 11 = 0 then null else decode(lpad(to_hex(i), 8, '0'), 'hex') end,
       -- Vacío no es nulo, y los espacios y saltos se quedan.
       (array['', ' con espacio ', E'dos\\nlíneas', E'tab\\t y barra \\\\', '東京 🧪', null])[1 + i % 6]
     from generate_series(1, ${ROWS}) as i`,
  );
  const registry = createConnectorRegistry();
  registry.register(createPostgresConnector());
  const cache = createPostgresCache(db);
  const maxAgeMs = 24 * 3600_000;
  deps = {
    db,
    box,
    registry,
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    logger: createLogger({ level: "error", sink: () => undefined }),
    store,
    limits: {
      maxRows: ROWS * 2,
      timeoutMs: 30_000,
      maxResultBytes: 64 * MB,
      maxBytesRead: 10 ** 10,
    },
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    queryCache: {
      results: createResultCache({
        cache,
        files: createDiskFileStore(dir),
        inlineMaxBytes: 256 * 1024,
        maxAgeMs,
        now: () => new Date(),
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs,
      now: () => new Date(),
    },
    ceilings: { maxRows: ROWS * 2, maxBytes: 200 * MB, workspaceBytes: 400 * MB },
    refreshTimeoutMs: 60_000,
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XQB");
  await db
    .update(workspace)
    .set({ timezone: "Pacific/Chatham" })
    .where(eq(workspace.id, workspaceId));
  const person = async (name: string, roleName: string) =>
    addMember(
      db,
      workspaceId,
      (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id,
      roleName,
    );
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  role = (await store.placeOf(savedPlaceOf(workspaceId))).role;
  const url = new URL(t.url);
  const connection = await createConnection(roomy(deps), ana, {
    workspaceId,
    name: "Fuente",
    connectorId: POSTGRES_MANIFEST.id,
    config: {
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      user: reader.user,
      password: reader.password,
      sslMode: "disable",
    },
  });
  make = async (name, query) => {
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: connection.id,
      name,
      query,
      // A page is only published over columns the version already knows.
      definition: {
        parameters: [],
        columns: [plainColumn("unidades", "integer")],
        references: [],
        summaryOf: null,
      },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
    return created.id;
  };
  const query = "select * from fuente.ventas order by sku desc, id -- con orden propio";
  live = await make("En vivo", query);
  saved = await make("Guardado", query);
  await setSavedDataset(
    deps,
    ana,
    { workspaceId, datasetId: saved },
    { ...DEFAULT_SAVED, enabled: true, fallback: "unavailable" },
  );
  await refreshSavedDataset(deps, ana, { workspaceId, datasetId: saved });

  // The same policy on both: beto sees two zones and does not see the amounts.
  const region = await createUserAttribute({ db }, ana, { workspaceId, key: "zona", type: "text" });
  const grant = (userId: string, value: { all: true } | { all: false; values: string[] }) =>
    setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: region.id,
      subject: { userId },
      grant: value,
    });
  await grant(ana.userId, { all: true });
  await grant(beto.userId, { all: false, values: ["Norte", "Ñuble"] });
  for (const datasetId of [live, saved]) {
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId,
      rows: [{ column: "zona", attributeId: region.id }],
      columns: [],
    });
  }
}, 60_000);

afterAll(async () => {
  await runner.close();
  await store?.close();
  await t?.drop();
  await reader?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
  await rm(dir, { recursive: true, force: true });
});

const ask = (actor: Actor, datasetId: string) =>
  runQuery(deps, actor, workspaceId, {
    target: { kind: "dataset", datasetId, source: "published" },
    params: {},
    origin: "page",
  });

async function shaped(actor: Actor, datasetId: string, shape: PageShape) {
  const response = await runShapedQuery(deps, actor, workspaceId, {
    datasetId,
    params: {},
    results: new Map([
      [
        "r",
        {
          shape,
          slots: {
            x: [...(shape.groupBy?.map(groupField) ?? [])],
            y: (shape.measures ?? []).map((measure) => measure.name),
          },
        },
      ],
    ]),
    variables: {},
    runner,
  });
  const outcome = response.results.get("r");
  if (outcome === undefined) throw new Error("Sin resultado");
  if (!outcome.ok) throw outcome.error;
  const { runId, saved: from, truncated } = response.run;
  const [noted] = await db.select().from(queryRun).where(eq(queryRun.id, runId));
  return { result: outcome.result, truncated, copied: from !== null, came: noted?.rowCount };
}

const SHAPES: readonly [string, PageShape][] = [
  [
    "por zona, con todas las cuentas",
    {
      groupBy: ["zona"],
      measures: [
        { name: "filas", agg: "count_rows" },
        { name: "con_peso", agg: "count", field: "peso" },
        { name: "venta", agg: "sum", field: "monto" },
        { name: "unidades", agg: "sum", field: "unidades" },
        { name: "media", agg: "avg", field: "unidades" },
        { name: "skus", agg: "count_distinct", field: "sku" },
        { name: "primero", agg: "min", field: "momento" },
        { name: "ultimo", agg: "max", field: "dia" },
      ],
    },
  ],
  ["por un nombre raro", { groupBy: [COPIED], measures: [{ name: "filas", agg: "count_rows" }] }],
  [
    "los que más venden",
    {
      groupBy: ["sku"],
      measures: [{ name: "venta", agg: "sum", field: "monto" }],
      sort: [
        { field: "venta", direction: "desc" },
        { field: "sku", direction: "asc" },
      ],
      limit: { count: 20, rest: false },
    },
  ],
];

describe("la copia responde lo mismo que la fuente", () => {
  it.each(["ana", "beto"] as const)("las filas, su orden y sus tipos, para %s", async (who) => {
    const actor = who === "ana" ? ana : beto;
    const [inLive, inCopy] = [await ask(actor, live), await ask(actor, saved)];
    expect(inLive.saved).toBeNull();
    expect(inCopy.saved).not.toBeNull();
    expect(inLive.rows).toHaveLength(who === "ana" ? ROWS : inLive.rows.length);
    expect(inLive.rows.length).toBeGreaterThan(SMALL);
    expect(inCopy.columns).toEqual(inLive.columns);
    expect(inCopy.rows).toEqual(inLive.rows);
    expect(inCopy.truncated).toBe(false);
  });

  it.each(SHAPES)("%s: resume el almacén y da la misma cifra", async (_name, shape) => {
    for (const actor of [ana, beto]) {
      const whole = await shaped(actor, live, shape);
      const pushed = await shaped(actor, saved, shape);
      expect([whole.truncated, pushed.truncated]).toEqual([false, false]);
      expect([whole.copied, pushed.copied]).toEqual([false, true]);
      expect(pushed.result).toEqual(whole.result);
      // If all the rows had come, the count would have been done by the shape engine and this would
      // prove nothing.
      expect(whole.came).toBeGreaterThan(SMALL);
      expect(pushed.came).toBeLessThan(SMALL);
    }
  });
});

describe("en una página", () => {
  const box3 = { x: 0, y: 0, w: 4, h: 2 };
  /**
   * What a widget that adds up the amounts of the saved dataset receives, with the clock where told.
   */
  async function part(now?: Date, extra: object = {}): Promise<WidgetDataPart | undefined> {
    const clock = now === undefined ? {} : { now: () => now };
    return (await parts(saved, { total: extra }, { ...deps, ...clock }))[0];
  }

  /** The same for several widgets, by their id. */
  async function parts(
    datasetId: string,
    widgets: Readonly<Record<string, object>>,
    from: SavedDatasetDeps,
  ): Promise<WidgetDataPart[]> {
    const pages = { db, widgets: mockRegistry(), reviewer: runner };
    const made = await createPage(pages, ana, {
      workspaceId,
      name: `Tablero ${uuidv7().slice(-6)}`,
      slug: `tablero-${uuidv7().slice(-12)}`,
      document: {
        schemaVersion: 1,
        title: "Ventas",
        datasets: { ventas: { id: datasetId } },
        variables: {},
        widgets: Object.entries(widgets).map(([id, extra], at) => {
          const box = { ...box3, y: at * box3.h };
          return {
            id,
            type: "kpi-card",
            typeVersion: 1,
            layout: { phone: box, tablet: box, desktop: box },
            options: {},
            data: {
              dataset: "ventas",
              params: {},
              shape: { measures: [{ name: "venta", agg: "sum", field: "unidades" }] },
              slots: { value: ["venta"] },
              ...extra,
            },
          };
        }),
      },
    });
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages, ana, { ...target, versionId: made.version.id });
    const open = await openPageData(pages, ana, target, {
      versionId: made.version.id,
      widgets: Object.keys(widgets),
    });
    const provider = pageDataProvider(from, ana, workspaceId, {
      parallel: 2,
      registerDenied: () => {},
      runner,
    });
    const found: WidgetDataPart[] = [];
    for await (const one of provider(open)) found.push(one);
    return found;
  }

  it("una copia al día va sin marca, y una atrasada se entrega marcada", async () => {
    const target = { workspaceId, datasetId: saved };
    const settings = { ...DEFAULT_SAVED, enabled: true, fallback: "unavailable" as const };
    // Without declared freshness it is never marked, however old it is.
    const { copy } = await getSavedDataset(deps, ana, target);
    if (copy === null) throw new Error("no copy");
    const after = (minutes: number) => new Date(copy.readAt.getTime() + minutes * 60_000);
    const later = after(120);
    expect((await part(later)) ?? {}).not.toHaveProperty("stale");
    await setSavedDataset(deps, ana, target, { ...settings, expectedSeconds: 3600 });
    const fresh = await part(after(1));
    expect(fresh).toMatchObject({ status: "ok" });
    expect(fresh ?? {}).not.toHaveProperty("stale");
    const late = await part(later);
    expect(late).toEqual({ ...fresh, stale: true });
  });

  it("una cifra comparada se lee por otro camino, y se marca igual", async () => {
    const target = { workspaceId, datasetId: saved };
    const settings = { ...DEFAULT_SAVED, enabled: true, fallback: "unavailable" as const };
    const { copy } = await getSavedDataset(deps, ana, target);
    if (copy === null) throw new Error("no copy");
    const after = (minutes: number) => new Date(copy.readAt.getTime() + minutes * 60_000);
    await setSavedDataset(deps, ana, target, { ...settings, expectedSeconds: 3600 });
    const compare = {
      shape: {
        measures: [
          { name: "venta", agg: "sum", field: "unidades" },
          { name: "meta", agg: "max", field: "unidades" },
        ],
      },
      compare: { against: { kind: "measure", field: "meta" } },
    };
    const compared = await part(after(1), compare);
    expect(compared).toMatchObject({
      status: "ok",
      data: { main: { comparison: expect.anything() } },
    });
    expect(compared ?? {}).not.toHaveProperty("stale");
    expect(await part(after(120), compare)).toMatchObject({ status: "ok", stale: true });
  });

  it("a refresh halfway: the figures and the compared ones are of the same copy (ADR 0315)", async () => {
    await db.$client.query(
      "create table fuente.corta (unidades integer); insert into fuente.corta values (1), (2)",
    );
    const datasetId = await make("Corta", "select unidades from fuente.corta");
    const target = { workspaceId, datasetId };
    await setSavedDataset(deps, ana, target, { ...DEFAULT_SAVED, enabled: true });
    await refreshSavedDataset(deps, ana, target);
    const compared = {
      shape: {
        measures: [
          { name: "venta", agg: "sum", field: "unidades" },
          { name: "meta", agg: "max", field: "unidades" },
        ],
      },
      compare: { against: { kind: "measure", field: "meta" } },
    };
    const smallest = {
      shape: { measures: [{ name: "venta", agg: "min", field: "unidades" }] },
    };
    // Between the first statement and the second, the dataset changes and is refreshed.
    let opened = 0;
    const halfway: SavedDatasetDeps = {
      ...deps,
      store: {
        ...store,
        dialect: store.dialect,
        capabilities: store.capabilities,
        dropTable: store.dropTable.bind(store),
        replaceTable: store.replaceTable.bind(store),
        openSession: async (...call) => {
          opened += 1;
          if (opened === 2) {
            await db.$client.query("update fuente.corta set unidades = unidades * 100");
            await refreshSavedDataset(deps, ana, target);
          }
          return store.openSession(...call);
        },
      },
    };
    const found = await parts(datasetId, { total: {}, smallest, compared }, halfway);
    const rows = Object.fromEntries(
      found.map((one) => [one.widget, one.status === "ok" ? one.data.main.rows : one]),
    );
    expect(rows).toEqual({ total: [[300]], smallest: [[100]], compared: [[300, 200]] });
    expect(new Set(found.map((one) => (one.status === "ok" ? one.asOf : one))).size).toBe(1);
    const noted = await db
      .select()
      .from(queryRun)
      .where(and(eq(queryRun.datasetId, datasetId), eq(queryRun.origin, "page")));
    expect(noted).toMatchObject([{ status: "succeeded", rowCount: 3 }]);
  });

  it("sin copia que valga, y con «no mostrar datos», dice por qué", async () => {
    const target = { workspaceId, datasetId: saved };
    const settings = { ...DEFAULT_SAVED, fallback: "unavailable" as const };
    await setSavedDataset(deps, ana, target, { ...settings, enabled: false });
    await setSavedDataset(deps, ana, target, { ...settings, enabled: true });
    expect(await part()).toEqual({
      widget: "total",
      status: "error",
      code: "conflict",
      cause: "saved_copy_missing",
    });
  });
});
