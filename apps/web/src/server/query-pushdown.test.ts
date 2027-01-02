/**
 * A shape over a result that does not fit in the cap (ADR 0226), against a real Postgres.
 *
 * Each shape is calculated twice over the same dataset: with a cap that cuts it, and then the
 * source filters, groups, orders and cuts; and with a cap that leaves it whole, and then the shape
 * engine does everything. Both have to give the same. Some figures, moreover, are compared with SQL
 * written here against the table.
 *
 * The same dataset also has a saved copy, and each shape is calculated a third time there, without
 * any cap that cuts: it gives the same and its rows do not come (ADR 0315). Whoever queries without
 * a store does not see the copy.
 *
 * The data is made up: nulls, `NaN`, infinities, decimals, upper and lower case and accents,
 * instants near midnight and column names with quotes.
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
import { parseFormula } from "@mixto/core/formula";
import {
  closeDatabase,
  connection,
  createDatabase,
  type Database,
  queryRun,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createPostgresMaterializationStore,
  createResultCache,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { resultMemoryBytes, type ShapeRequest } from "@mixto/query";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runAgentShapes } from "./agent-data";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import { runShapedQuery, type ShapedQueryRequest } from "./query-shape";
import { savedPlaceOf } from "./saved-copy";
import { DEFAULT_SAVED, refreshSavedDataset, setSavedDataset } from "./saved-datasets";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

const ROWS = 6000;
/** The cap that cuts: neither the rows nor the groups by `sku` fit. */
const SMALL = 400;
const CEILING = {
  maxRows: ROWS * 2,
  timeoutMs: 30_000,
  maxResultBytes: 64 * 1024 * 1024,
  maxBytesRead: 10 ** 10,
};
const ZONE = "America/Santiago";
/** A column name that would break any query that does not quote it. */
const ODD = 'raro "x"; --';
const ODD_SQL = '"raro ""x""; --"';

let t: TestDatabase;
let db: Database;
let dir: string;
let workspaceId: string;
let ana: Actor;
let beto: Actor;
let datasetId: string;
let connectionId: string;
let store: PostgresMaterializationStore;
let storeRole: string;

const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: COMPILED,
});

/**
 * How many rows the source delivered to the app in a read. Each read that is counted carries its own: a
 * test cut by its deadline keeps reading, and with one for all it would dirty the next one's.
 */
type Tally = { rows: number };

function countingConnector(tally: Tally): ReturnType<typeof createPostgresConnector> {
  const connector = createPostgresConnector();
  return {
    ...connector,
    open: async (config, context) => {
      const session = await connector.open(config, context);
      return {
        ...session,
        execute: async (request, call) => {
          const cursor = await session.execute(request, call);
          return {
            columns: cursor.columns,
            stats: () => cursor.stats(),
            close: () => cursor.close(),
            next: async () => {
              const batch = await cursor.next();
              tally.rows += batch?.length ?? 0;
              return batch;
            },
          };
        },
      };
    },
  };
}

function makeDeps(tally: Tally = { rows: 0 }): QueryRunDeps {
  const registry = createConnectorRegistry();
  registry.register(countingConnector(tally));
  const cache = createPostgresCache(db);
  return {
    db,
    box,
    registry,
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    logger: createLogger({ level: "error", sink: () => undefined }),
    limits: CEILING,
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    queryCache: {
      results: createResultCache({
        cache,
        files: createDiskFileStore(dir),
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: 24 * 3600_000,
        now: () => new Date(),
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs: 24 * 3600_000,
      now: () => new Date(),
    },
  };
}

/** The same, seeing the saved copies. */
const withCopies = (): QueryRunDeps => ({ ...makeDeps(), store });

/** Saves a copy of a dataset. Whoever asks for it is told if it does not hold. */
async function saveCopy(id: string): Promise<void> {
  const MB = 1024 * 1024;
  const deps = {
    ...withCopies(),
    store,
    ceilings: { maxRows: ROWS * 2, maxBytes: 200 * MB, workspaceBytes: 400 * MB },
    refreshTimeoutMs: 60_000,
  };
  const target = { workspaceId, datasetId: id };
  const settings = { ...DEFAULT_SAVED, enabled: true, fallback: "unavailable" as const };
  await setSavedDataset(deps, ana, target, settings);
  await refreshSavedDataset(deps, ana, target);
}

/** The account the connector queries with. */
let reader: ReaderAccount;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  reader = await createReaderAccount(t.url);
  store = createPostgresMaterializationStore({
    pool: db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
    logger: createLogger({ sink: () => {} }),
  });
  dir = await mkdtemp(join(tmpdir(), "mixto-fuente-"));
  // The `momento` values fall near the zone's midnight: there the day depends on the zone.
  await db.$client.query(
    `create schema fuente;
     create table fuente.ventas (
       id integer, zona text, sku text, canal text, monto numeric(18,4), unidades integer,
       tasa double precision, activo boolean, dia date, momento timestamptz, hora timestamp,
       costo numeric(12,2), ${ODD_SQL} text, cliente text, extra jsonb, nota json, peso real
     );
     insert into fuente.ventas
     select i,
       (array['Norte','norte','Sur','Ñuble','Aysén','aysen',null])[1 + i % 7],
       'sku-' || ((i * 7919) % 1499),
       case when i % 11 = 0 then null when i % 3 = 0 then 'web' else 'tienda' end,
       case when i % 13 = 0 then null when i % 997 = 0 then 'NaN'::numeric
            else ((i * 1009) % 100003)::numeric / 100 + 0.0001 * (i % 9) end,
       case when i % 17 = 0 then null else i % 23 end,
       case when i % 19 = 0 then null when i % 991 = 0 then 'NaN'::float8
            when i % 983 = 0 then 'Infinity'::float8 else (i % 400) * 0.25 end,
       case when i % 29 = 0 then null else i % 2 = 0 end,
       -- Una fecha que el conector entrega vacía: sin valor, sin fin o fuera de los años que se escriben.
       case when i % 31 = 0 then null when i % 211 = 0 then 'infinity'::date
            when i % 199 = 0 then '-infinity'::date when i % 193 = 0 then '0044-03-15 BC'::date
            when i % 191 = 0 then '12026-01-05'::date else date '2026-01-01' + (i % 120) end,
       case when i % 37 = 0 then null when i % 181 = 0 then 'infinity'::timestamptz
            when i % 179 = 0 then '-infinity'::timestamptz
            when i % 173 = 0 then '12026-03-05 00:00:00+00'::timestamptz
            else timestamptz '2026-03-01 00:00:00+00' + (i % 45) * interval '1 day'
              + (i % 9) * interval '37 minutes' end,
       case when i % 41 = 0 then null when i % 167 = 0 then 'infinity'::timestamp
            when i % 163 = 0 then '0044-03-15 12:00:00 BC'::timestamp
            else timestamp '2026-03-01 00:00:00' + (i % 45) * interval '1 day'
              + (i % 24) * interval '1 hour' end,
       (i % 500)::numeric / 4,
       (array['uno','dos','tres'])[1 + i % 3],
       -- Unos clientes compran más que otros, y varios empatan: los empates no pasan el tope.
       'cliente ' || floor(sqrt(i) * 8)::int,
       -- El null de JSON no es el de SQL, y el tipo json guarda los espacios que lo rodean.
       case when i % 7 = 0 then null when i % 5 = 0 then 'null'::jsonb
            when i % 3 = 0 then '"null"'::jsonb else to_jsonb(i % 4) end,
       case when i % 8 = 0 then null when i % 6 = 0 then E' \\n null\\t'::json else '{"a":null}'::json end,
       -- De precisión corta: vale lo que dice su texto (0.1), no el binario más largo que lo contiene.
       case when i % 23 = 0 then null when i % 977 = 0 then 'NaN'::real else ((i % 7) * 0.1)::real end
     from generate_series(1, ${ROWS}) as i`,
  );

  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  storeRole = (await store.placeOf(savedPlaceOf(workspaceId))).role;
  await db.update(workspace).set({ timezone: ZONE }).where(eq(workspace.id, workspaceId));
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");

  const url = new URL(t.url);
  const connection = await createConnection(roomy(makeDeps()), ana, {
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
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId: connection.id,
    name: "Ventas",
    // With its own order and a comment at the end, as a person writes it.
    query: "select * from fuente.ventas order by id desc -- las últimas primero",
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  datasetId = created.id;
  connectionId = connection.id;
  await saveCopy(datasetId);
  // The first shape opens the connection and starts the thread: it goes outside the deadline of a
  // test.
  await both(ana, grouped({ measures: [{ name: "n", agg: "count_rows" }] }));
}, 60_000);

afterAll(async () => {
  await runner.close();
  await store?.close();
  await t?.drop();
  await reader?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  await admin.execute(sql.raw(`drop role if exists "${storeRole}"`));
  await closeDatabase(admin);
  await rm(dir, { recursive: true, force: true });
});

type Extra = Partial<ShapedQueryRequest>;

async function run(actor: Actor, shape: ShapeRequest, extra: Extra = {}, deps = makeDeps()) {
  const response = await runShapedQuery(deps, actor, workspaceId, {
    datasetId,
    params: {},
    results: new Map([["r", shape]]),
    variables: {},
    runner,
    ...extra,
  });
  const outcome = response.results.get("r");
  if (outcome === undefined) throw new Error("Sin resultado");
  return { outcome, run: response.run };
}

/** The shape calculated at the source and calculated by the engine over all the rows. */
async function both(actor: Actor, shape: ShapeRequest, extra: Extra = {}) {
  const source = await run(actor, shape, { ...extra, limits: { maxRows: SMALL } });
  const engine = await run(actor, shape, extra);
  // If it were not cut, the test would prove nothing.
  expect(source.run.truncated).toBe(true);
  expect(engine.run.truncated).toBe(false);
  if (!engine.outcome.ok) throw engine.outcome.error;
  if (!source.outcome.ok) throw source.outcome.error;
  return { source: source.outcome.result, engine: engine.outcome.result, all: engine.run.runId };
}

/** How many rows a run brought, according to the history. */
async function broughtBy(runId: string): Promise<number> {
  const [noted] = await db.select().from(queryRun).where(eq(queryRun.id, runId));
  return noted?.rowCount ?? Number.NaN;
}

/** The shape calculated in the saved copy, and how many rows came from it. */
async function inCopy(actor: Actor, shape: ShapeRequest, extra: Extra = {}) {
  const { outcome, run: info } = await run(actor, shape, extra, withCopies());
  expect(info.saved).not.toBeNull();
  return { outcome, info, came: await broughtBy(info.runId) };
}

async function same(actor: Actor, shape: ShapeRequest, extra: Extra = {}) {
  const { source, engine, all } = await both(actor, shape, extra);
  expect(source).toEqual(engine);
  const { outcome, info, came } = await inCopy(actor, shape, extra);
  expect(outcome).toEqual({ ok: true, result: engine });
  expect(info.truncated).toBe(false);
  // If all its rows had come, the engine would have done it and this would prove nothing.
  expect(came).toBeLessThan(await broughtBy(all));
  return engine;
}

const causeOf = async (actor: Actor, shape: ShapeRequest, extra: Extra = {}) => {
  const { outcome } = await run(actor, shape, { limits: { maxRows: SMALL }, ...extra });
  return outcome.ok ? "ok" : outcome.error.details.cause;
};

const grouped = (shape: PageShape): ShapeRequest => ({
  shape,
  slots: {
    x: [...(shape.groupBy?.map(groupField) ?? [])],
    y: [
      ...(shape.measures ?? []).map((m) => m.name),
      ...(shape.calculated ?? []).map((c) => c.name),
    ],
  },
});

const EVERY_MEASURE: NonNullable<PageShape["measures"]> = [
  { name: "filas", agg: "count_rows" },
  { name: "con_zona", agg: "count", field: "zona" },
  { name: "zonas", agg: "count_distinct", field: "zona" },
  { name: "venta", agg: "sum", field: "monto" },
  { name: "media", agg: "avg", field: "monto" },
  { name: "menor", agg: "min", field: "monto" },
  { name: "mayor", agg: "max", field: "unidades" },
  { name: "unidades", agg: "sum", field: "unidades" },
  { name: "media_u", agg: "avg", field: "unidades" },
  { name: "tasa", agg: "sum", field: "tasa" },
  { name: "media_t", agg: "avg", field: "tasa" },
  { name: "menos_pesado", agg: "min", field: "peso" },
  { name: "mas_pesado", agg: "max", field: "peso" },
  { name: "primero", agg: "min", field: "momento" },
  { name: "ultimo", agg: "max", field: "dia" },
  { name: "tarde", agg: "max", field: "hora" },
];

const BY_SKU: PageShape = {
  groupBy: ["sku"],
  measures: [{ name: "venta", agg: "sum", field: "monto" }],
  sort: [{ field: "venta", direction: "desc" }],
};

const value = (v: unknown) => ({ kind: "value" as const, value: v as never });

describe("la fuente da lo mismo que el motor sobre todas las filas", () => {
  it("todas las cuentas sin agrupar", async () => {
    await same(ana, grouped({ measures: EVERY_MEASURE }));
  });

  it("una fecha agrupada por nivel, también en la copia guardada (ADR 0332)", async () => {
    const measures: PageShape["measures"] = [
      { name: "filas", agg: "count_rows" },
      { name: "venta", agg: "sum", field: "monto" },
    ];
    // A date, an instant and a time without a zone, with dates the connector delivers empty.
    for (const field of ["dia", "momento", "hora"]) {
      for (const level of ["week", "month"] as const) {
        const result = await same(
          ana,
          grouped({
            groupBy: [{ field, level }],
            measures,
            sort: [{ field, direction: "asc" }],
          }),
        );
        expect(result.rows.length).toBeGreaterThan(2);
      }
    }
    // Only the first groups are asked of the copy.
    await same(
      ana,
      grouped({
        groupBy: ["sku", { field: "dia", level: "month" }],
        measures,
        sort: [{ field: "venta", direction: "desc" }],
        limit: { count: 5, rest: false },
      }),
    );
  }, 120_000);

  it("todas las cuentas por zona, con mayúsculas, tildes y nulos", async () => {
    const result = await same(ana, grouped({ groupBy: ["zona"], measures: EVERY_MEASURE }));
    expect(result.rows).toHaveLength(7);
  });

  describe("distinct values, counted in two steps (ADR 0479)", () => {
    // Without approximate numbers, which are added in the order of their rows.
    const EXACT = EVERY_MEASURE.filter(({ name }) => !["tasa", "media_t"].includes(name));
    const COUNTS = EXACT.filter(({ agg }) => agg !== "sum" && agg !== "avg");
    const nobody = [{ field: "sku", op: "eq" as const, value: value("no existe") }];
    const shapes: Record<string, PageShape> = {
      "by a text with capitals, accents and nulls": { groupBy: ["zona"], measures: EXACT },
      "by two keys": { groupBy: ["zona", "activo"], measures: EXACT },
      "with no groups and only counts": { measures: COUNTS },
      "with no groups and with totals": { measures: EXACT },
      "with no rows": { measures: COUNTS, filters: nobody },
      "with no rows, by a key": { groupBy: ["zona"], measures: EXACT, filters: nobody },
      "the first ones by an average, with the rest": {
        groupBy: ["sku"],
        measures: EXACT,
        sort: [{ field: "media", direction: "desc" }],
        limit: { count: 7, rest: true },
      },
      "the first ones by what is counted": {
        groupBy: ["unidades"],
        measures: COUNTS,
        sort: [{ field: "zonas", direction: "desc" }],
        limit: { count: 7, rest: false },
      },
      "the first ones that appear in the query": {
        groupBy: ["sku"],
        measures: COUNTS,
        limit: { count: 7, rest: false },
      },
    };
    it.each(Object.entries(shapes))("%s", async (_, shape) => {
      await same(ana, grouped(shape));
    });
  });

  it("un número de precisión corta suma lo que dice su texto", async () => {
    const sum = [{ name: "peso", agg: "sum" as const, field: "peso" }];
    const { source, engine } = await both(ana, grouped({ groupBy: [], measures: sum }));
    const [got, wanted] = [source, engine].map((one) => Number(one.rows[0]?.[0]));
    expect(wanted).toBeGreaterThan(1000);
    // The source adds in another order: it deviates in the last digit, not in the seventh.
    expect(Math.abs((got ?? 0) - (wanted ?? 0))).toBeLessThan(1e-8);
  });

  it("agrupado por una columna con un nombre raro y por un booleano", async () => {
    await same(
      ana,
      grouped({ groupBy: [ODD, "activo"], measures: [{ name: "n", agg: "count_rows" }] }),
    );
  });

  // Each comparison is two whole queries: one per test, each with its deadline.
  it.each(["dia", "hora", "momento"])("agrupado por %s", async (field) => {
    await same(
      ana,
      grouped({ groupBy: [field], measures: [{ name: "v", agg: "sum", field: "monto" }] }),
    );
  });

  it("los primeros de más grupos que el tope, con el resto", async () => {
    const result = await same(ana, grouped({ ...BY_SKU, limit: { count: 10, rest: true } }));
    expect(result.rows).toHaveLength(11);
  });

  it("el resto con dos claves, una de ellas con nulos", async () => {
    await same(
      ana,
      grouped({
        groupBy: ["zona", "sku"],
        measures: [{ name: "v", agg: "sum", field: "monto" }],
        sort: [{ field: "v", direction: "desc" }],
        limit: { count: 8, rest: true },
      }),
    );
  });

  it("el resto cuando entre los primeros está el grupo sin valor", async () => {
    const result = await same(
      ana,
      grouped({
        groupBy: ["unidades"],
        measures: [
          { name: "n", agg: "count_rows" },
          { name: "d", agg: "count_distinct", field: "sku" },
        ],
        sort: [{ field: "n", direction: "desc" }],
        limit: { count: 2, rest: true },
      }),
    );
    expect(result.rows[0]?.[0]).toBeNull();
  });

  it("el resto con dos claves y todas las formas de venir vacías", async () => {
    // Nine groups: eight are left out, with none, one or both keys empty.
    await same(
      ana,
      grouped({
        groupBy: ["canal", "activo"],
        measures: [
          { name: "n", agg: "count_rows" },
          { name: "v", agg: "sum", field: "monto" },
        ],
        sort: [{ field: "n", direction: "desc" }],
        limit: { count: 8, rest: true },
      }),
    );
  });

  it("un `null` de JSON cuenta como vacío, como en el motor", async () => {
    await same(
      ana,
      grouped({
        measures: [
          { name: "e", agg: "count", field: "extra" },
          { name: "t", agg: "count", field: "nota" },
        ],
      }),
    );
  });

  it.each([
    ["extra", "is_null"],
    ["extra", "not_null"],
    ["nota", "is_null"],
    ["nota", "not_null"],
  ] as const)("un `null` de JSON cuenta como vacío al filtrar: %s %s", async (field, op) => {
    await same(
      ana,
      grouped({ measures: [{ name: "n", agg: "count_rows" }], filters: [{ field, op }] }),
    );
  });

  it("los primeros por promedio, ascendente", async () => {
    await same(
      ana,
      grouped({
        groupBy: ["sku"],
        measures: [
          { name: "media", agg: "avg", field: "monto" },
          { name: "n", agg: "count_rows" },
        ],
        sort: [{ field: "media", direction: "asc" }],
        limit: { count: 15, rest: true },
      }),
    );
  });

  it("con empates y una clave de texto, el desempate lo pone el motor", async () => {
    await same(
      ana,
      grouped({
        groupBy: ["cliente"],
        measures: [{ name: "n", agg: "count_rows" }],
        sort: [{ field: "n", direction: "desc" }],
        limit: { count: 7, rest: true },
      }),
    );
  });

  it("con empates y claves que la fuente ordena, pide solo los primeros", async () => {
    await same(
      ana,
      grouped({
        groupBy: ["id"],
        measures: [{ name: "n", agg: "count_rows" }],
        sort: [{ field: "n", direction: "desc" }],
        limit: { count: 7, rest: true },
      }),
    );
  });

  it("filas sueltas con empates: quedan en el orden de la consulta", async () => {
    await same(ana, {
      shape: { sort: [{ field: "unidades", direction: "desc" }], limit: { count: 9, rest: false } },
      slots: { columns: ["id", "unidades"] },
    });
  });

  it("sin orden pedido, los primeros que aparecen en la consulta", async () => {
    await same(
      ana,
      grouped({
        groupBy: ["sku"],
        measures: [{ name: "v", agg: "sum", field: "monto" }],
        limit: { count: 12, rest: true },
      }),
    );
  });

  it("un orden que sigue por texto lo termina el motor", async () => {
    await same(
      ana,
      grouped({
        groupBy: ["sku"],
        measures: [{ name: "v", agg: "sum", field: "monto" }],
        sort: [
          { field: "v", direction: "desc" },
          { field: "sku", direction: "asc" },
        ],
        limit: { count: 9, rest: false },
      }),
    );
  });

  it("la parte de cada uno sobre el total de todos", async () => {
    await same(ana, {
      shape: {
        ...BY_SKU,
        calculated: [{ name: "parte", op: "share", field: "venta" }],
        limit: { count: 5, rest: true },
      },
      slots: { x: ["sku"], y: ["venta", "parte"] },
    });
  });

  const FILTERS: NonNullable<PageShape["filters"]>[] = [
    [{ field: "zona", op: "eq", value: value("Norte") }],
    [{ field: "zona", op: "ne", value: value("Norte") }],
    [{ field: "zona", op: "in", value: value(["Aysén", "Ñuble"]) }],
    [{ field: "zona", op: "not_in", value: value(["Aysén", "Ñuble"]) }],
    [{ field: "zona", op: "is_null" }],
    [{ field: "monto", op: "between", value: value([100, 500.5]) }],
    [{ field: "unidades", op: "gt", value: value(10) }],
    [{ field: "tasa", op: "lt", value: value(20.25) }],
    // `-0` is `0`, written as text or as number.
    [{ field: "tasa", op: "gte", value: value("-0") }],
    [{ field: "tasa", op: "gt", value: value(-0) }],
    [{ field: "monto", op: "gte", value: value("-0") }],
    [{ field: "unidades", op: "eq", value: value(-0) }],
    [{ field: "activo", op: "eq", value: value(true) }],
    [{ field: "dia", op: "in", value: value(["2026-01-05", "2026-02-01"]) }],
    [{ field: "momento", op: "eq", value: value("2026-03-03") }],
    [{ field: "momento", op: "ne", value: value("2026-03-03") }],
    [{ field: "momento", op: "between", value: value(["2026-03-02", "2026-04-05"]) }],
    [{ field: "momento", op: "gt", value: value("2026-03-31") }],
    [{ field: "momento", op: "lte", value: value("2026-04-05") }],
    [{ field: "hora", op: "gte", value: value("2026-03-10T05:00:00") }],
    // With a single side, a date without end or from before the years that are written does not get
    // in either.
    [{ field: "dia", op: "gt", value: value("2026-04-01") }],
    [{ field: "dia", op: "lte", value: value("2026-01-20") }],
    [{ field: "dia", op: "ne", value: value("2026-01-05") }],
    [{ field: "dia", op: "not_in", value: value(["2026-01-05", "2026-02-01"]) }],
    [{ field: "dia", op: "is_null" }],
    [{ field: "momento", op: "lt", value: value("2026-03-05") }],
    [{ field: "momento", op: "gte", value: value("2026-04-10") }],
    [{ field: "momento", op: "in", value: value(["2026-03-03", "2026-03-20"]) }],
    [{ field: "momento", op: "not_in", value: value(["2026-03-03", "2026-03-20"]) }],
    [{ field: "momento", op: "gt", value: value("2026-04-02T03:05:00Z") }],
    [{ field: "momento", op: "lt", value: value("2026-03-04T01:51:00Z") }],
    [{ field: "momento", op: "gt", value: value("9999-12-31") }],
    [{ field: "momento", op: "lte", value: value("9999-12-31") }],
    [{ field: "momento", op: "gte", value: value("0001-01-01") }],
    [{ field: "momento", op: "lt", value: value("0001-01-01") }],
    [{ field: "hora", op: "gt", value: value("2026-04-01T10:00:00") }],
    [{ field: "hora", op: "lt", value: value("2026-03-10") }],
    [{ field: "hora", op: "ne", value: value("2026-03-10") }],
    [
      { field: "canal", op: "not_null" },
      { field: "dia", op: "lt", value: value("2026-03-01") },
    ],
  ];

  it.each(FILTERS.map((one) => [one.map((f) => `${f.field} ${f.op}`).join(" y "), one] as const))(
    "el filtro %s, con la zona del espacio en las fechas",
    async (_name, filters) => {
      await same(
        ana,
        grouped({
          groupBy: ["canal"],
          measures: [
            { name: "n", agg: "count_rows" },
            { name: "v", agg: "sum", field: "monto" },
          ],
          filters,
        }),
      );
    },
  );

  it("filas sueltas: las primeras en un orden", async () => {
    await same(ana, {
      shape: { sort: [{ field: "monto", direction: "desc" }], limit: { count: 20, rest: false } },
      slots: { columns: ["id", "zona", "monto", "momento"] },
    });
  });

  it("filas sueltas: las que pasan un filtro y caben", async () => {
    await same(ana, {
      shape: {
        filters: [{ field: "unidades", op: "eq", value: value(3) }],
        sort: [{ field: "zona", direction: "asc" }],
      },
      slots: { columns: ["id", "zona", "monto"] },
    });
  });

  it("filas sueltas que no caben: las primeras del orden, marcadas como cortadas", async () => {
    const { source, engine } = await both(ana, {
      shape: { sort: [{ field: "monto", direction: "asc" }] },
      slots: { columns: ["id", "monto"] },
    });
    expect(source.truncated).toBe(true);
    expect(source.rows).toEqual(engine.rows.slice(0, SMALL));
  });
});

describe("when the result does not fit in memory with the others (ADR 0309)", () => {
  it("what comes cut and what the source calculates wait their turn, and give the same", async () => {
    const every = grouped({ groupBy: ["zona"], measures: EVERY_MEASURE });
    const rowsAsTheyCome = grouped({ groupBy: undefined });
    const results = new Map([
      ["rows", rowsAsTheyCome],
      ["zones", every],
      ["skus", grouped({ ...BY_SKU, limit: { count: 5, rest: true } })],
    ]);
    const request = { datasetId, params: {}, results, variables: {}, limits: { maxRows: SMALL } };
    const ask = async (actor: Actor, threads: ShapeRunner) =>
      (await runShapedQuery(makeDeps(), actor, workspaceId, { ...request, runner: threads }))
        .results;
    const calm = await ask(ana, runner);
    expect([...calm.values()].map(({ ok }) => ok)).toEqual([true, true, true]);
    // Room for the cut rows of one request and nothing else, with four at once from two people:
    // what the source calculates does not fit either while those rows are in progress.
    const { rows } = await runQuery(makeDeps(), ana, workspaceId, {
      target: { kind: "dataset", datasetId, source: "published" },
      params: {},
      origin: "page",
      limits: { maxRows: SMALL },
    });
    const rowsMb = (resultMemoryBytes({ rows }) + 1024) / (1024 * 1024);
    const tight = new ShapeRunner({
      ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
      rowsMb,
      workerOptions: COMPILED,
    });
    try {
      const all = await Promise.all([ana, ana, beto, beto].map((actor) => ask(actor, tight)));
      for (const [at, seen] of all.entries()) {
        if (at < 2) expect(seen).toEqual(calm);
        expect([...seen.values()].map(({ ok }) => ok)).toEqual([true, true, true]);
      }
      expect(tight.reservedBytes()).toBe(0);
    } finally {
      await tight.close();
    }
  });
});

describe("contra SQL escrito aparte", () => {
  const raw = async (text: string): Promise<unknown[][]> =>
    (await db.$client.query({ text, rowMode: "array" })).rows as unknown[][];

  it("la suma, la cuenta y el promedio por zona", async () => {
    const { source } = await both(
      ana,
      grouped({
        groupBy: ["zona"],
        measures: [
          { name: "v", agg: "sum", field: "monto" },
          { name: "n", agg: "count_rows" },
        ],
      }),
    );
    const expected = await raw(
      `select zona, sum(monto) filter (where monto <> 'NaN')::text, count(*)::int
       from fuente.ventas group by zona`,
    );
    const byZone = (rows: readonly (readonly unknown[])[]) =>
      new Map(rows.map((row) => [row[0], [Number(row[1]), row[2]]]));
    expect(byZone(source.rows)).toEqual(byZone(expected));
  });

  it("un día en la zona del espacio", async () => {
    const { source } = await both(
      ana,
      grouped({
        measures: [{ name: "n", agg: "sum", field: "id" }],
        filters: [{ field: "momento", op: "eq", value: value("2026-03-03") }],
      }),
    );
    const [inZone] = await raw(
      `select sum(id)::int from fuente.ventas
       where (momento at time zone '${ZONE}')::date = date '2026-03-03'`,
    );
    const [inUtc] = await raw(
      `select sum(id)::int from fuente.ventas
       where (momento at time zone 'UTC')::date = date '2026-03-03'`,
    );
    expect(source.rows).toEqual([inZone]);
    // The data tells one zone from the other.
    expect(inZone).not.toEqual(inUtc);
  });
});

describe("las fórmulas de un widget (ADR 0274)", () => {
  const formula = (name: string, text: string) => {
    const parsed = parseFormula(text, {
      kind: "dataset",
      isMeasure: (one) => ["v", "u", "media"].includes(one),
    });
    if (!parsed.ok) throw new Error(`${text}: ${parsed.problem.reason}`);
    return { name, op: "formula", formula: parsed.formula } as const;
  };
  const MARGIN = "(SUM([monto]) - SUM([costo])) / SUM([monto])";
  const bySku = (...calculated: ReturnType<typeof formula>[]): PageShape => ({
    groupBy: ["sku"],
    measures: [
      { name: "v", agg: "sum", field: "monto" },
      { name: "u", agg: "sum", field: "unidades" },
    ],
    calculated,
    sort: [{ field: "v", direction: "desc" }],
    limit: { count: 4, rest: true },
  });
  let own = "";
  beforeAll(async () => {
    const seen = await runQuery(makeDeps(), ana, workspaceId, {
      target: { kind: "dataset", datasetId, source: "published" },
      params: {},
      origin: "page",
    });
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId,
      name: "Ventas con sus columnas",
      query: "select * from fuente.ventas order by id desc",
      definition: {
        parameters: [],
        columns: seen.columns.map(({ name, type }) => ({
          ...plainColumn(name, type),
          ...(name === "costo" ? { format: "currency" as const, currency: "XQB" } : {}),
        })),
        references: [],
        summaryOf: null,
      },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
    own = created.id;
    await saveCopy(own);
  });

  const SHAPES: Record<string, PageShape> = {
    "por fila, con el resto": bySku(
      formula("margen", MARGIN),
      formula("parte", "[v] / TOTAL([v])"),
      formula("por_canal", 'SUM(IF([canal] = "web", [monto], 0)) / [u]'),
      formula("de_su_zona", "COUNTUNIQUE([zona]) + COUNTROWS()"),
    ),
    "sin agrupar": {
      calculated: [formula("margen", MARGIN), formula("media", "AVERAGE([monto] * [unidades])")],
      measures: [{ name: "v", agg: "sum", field: "monto" }],
    },
    "sobre otros grupos": {
      groupBy: ["zona", "canal"],
      measures: [{ name: "v", agg: "sum", field: "monto" }],
      calculated: [
        formula("de_la_zona", "[v] / TOTAL([v], [zona])"),
        formula("va", "RUNNING([v])"),
      ],
    },
  };
  it.each(Object.entries(SHAPES))(
    "%s, dan lo mismo con todas las filas en el motor y resumiendo en la fuente",
    async (_, shape) => {
      const result = await same(ana, grouped(shape), { datasetId: own });
      expect(result.rows.length).toBeGreaterThan(0);
    },
  );

  it("la cifra es la del SQL escrito a mano, con la moneda de sus columnas", async () => {
    const result = await same(
      ana,
      grouped({
        groupBy: ["canal"],
        calculated: [formula("costo_alto", "SUM(IF([unidades] > 10, [costo], 0))")],
        sort: [{ field: "costo_alto", direction: "desc" }],
      }),
      { datasetId: own },
    );
    const { rows } = await db.$client.query({
      text: `select canal, sum(case when unidades > 10 then costo when unidades is not null then 0 end)
             from fuente.ventas group by canal order by 2 desc`,
      rowMode: "array",
    });
    expect(result.rows.map(([name, value]) => [name, Number(value)])).toEqual(
      rows.map(([name, value]: unknown[]) => [name, Number(value)]),
    );
    expect(result.columns[1]).toMatchObject({ magnitude: { kind: "currency", name: "XQB" } });
  });

  const overGoal = grouped({
    groupBy: ["canal"],
    calculated: [formula("sobre_meta", "SUM([unidades]) / @meta")],
  });
  const withGoal = (value: unknown): Extra => ({
    datasetId: own,
    variables: { meta: value },
    variableTypes: { meta: "number" },
  });

  it("una variable de la página entra con su tipo", async () => {
    const hundred = await same(ana, overGoal, withGoal(100));
    const ten = await same(ana, overGoal, withGoal(10));
    expect(ten.rows.map(([, value]) => Number(value))).toEqual(
      hundred.rows.map(([, value]) => expect.closeTo(Number(value) * 10, 9)),
    );
  });

  it("una variable sin elegir se avisa", async () => {
    const empty = await same(ana, overGoal, withGoal(null));
    expect(empty.rows.every(([, value]) => value === null)).toBe(true);
    expect(empty.notices).toContainEqual({
      code: "empty_variable",
      field: "sobre_meta",
      variable: "meta",
    });
  });

  describe("con permisos", () => {
    let attributeId = "";
    const classed = (columns: { column: string; class: "sensitive" | "hidden" }[]) =>
      setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: own,
        rows: [{ column: "zona", attributeId }],
        columns,
      });
    beforeAll(async () => {
      const sector = await createUserAttribute({ db }, ana, {
        workspaceId,
        key: "sector",
        type: "text",
      });
      attributeId = sector.id;
      for (const [actor, grant] of [
        [ana, { all: true }],
        [beto, { all: false, values: ["Norte", "Aysén"] }],
      ] as const) {
        await setAttributeGrant({ db }, ana, {
          workspaceId,
          attributeId,
          subject: { userId: actor.userId },
          grant: grant.all ? grant : { all: false, values: [...grant.values] },
        });
      }
    });

    it("cuentan solo sus filas, y la que lee una columna sensible llega vacía y marcada", async () => {
      await classed([{ column: "costo", class: "sensitive" }]);
      const shape = grouped(bySku(formula("margen", MARGIN), formula("parte", "[v] / TOTAL([v])")));
      const result = await same(beto, shape, { datasetId: own });
      const at = result.columns.findIndex(({ name }) => name === "margen");
      expect(result.columns[at]).toMatchObject({ masked: true });
      expect(result.rows.every((row) => row[at] === null)).toBe(true);
      const { rows } = await db.$client.query(
        "select sum(nullif(monto, 'NaN')) as v from fuente.ventas where zona in ('Norte', 'Aysén')",
      );
      const shown = result.rows.reduce((all, row) => all + Number(row[1]), 0);
      expect(shown).toBeCloseTo(Number(rows[0].v), 6);
      // Whoever sees everything does not receive what was saved for whoever does not.
      const all = await same(ana, shape, { datasetId: own });
      expect(all.columns[at]).not.toHaveProperty("masked");
      expect(all.rows.some((row) => row[at] !== null)).toBe(true);
    });

    it("a total whose formulas all read a column that arrives empty is one empty row (issue 15)", async () => {
      await classed([{ column: "costo", class: "sensitive" }]);
      const shape = grouped({
        measures: [{ name: "v", agg: "sum", field: "costo" }],
        calculated: [formula("web", 'SUM(IF([canal] = "web", [costo], 0))')],
      });
      const result = await same(beto, shape, { datasetId: own });
      expect(result.rows).toEqual([[null, null]]);
    });

    it("con la columna de la política oculta siguen filtradas, y nombrarla falla como si no estuviera", async () => {
      await classed([{ column: "zona", class: "hidden" }]);
      const shape = grouped(bySku(formula("parte", "[v] / TOTAL([v])")));
      await same(beto, shape, { datasetId: own });
      for (const limits of [undefined, { maxRows: SMALL }]) {
        const why = async (text: string) => {
          const { outcome } = await run(beto, grouped(bySku(formula("x", text))), {
            datasetId: own,
            ...(limits === undefined ? {} : { limits }),
          });
          if (outcome.ok) return "ok";
          const { field: _field, ...rest } = outcome.error.details;
          return rest;
        };
        expect(await why("COUNTUNIQUE([zona])")).toEqual(await why("COUNTUNIQUE([no_existe])"));
        expect(await why("COUNTUNIQUE([zona])")).not.toBe("ok");
      }
    });
  });
});

describe("los permisos van antes de agrupar", () => {
  let attributeId = "";
  beforeAll(async () => {
    const zona = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "zona",
      type: "text",
    });
    attributeId = zona.id;
    const grant = (actor: Actor, values: readonly string[] | "all") =>
      setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: zona.id,
        subject: { userId: actor.userId },
        grant: values === "all" ? { all: true } : { all: false, values },
      });
    await grant(ana, "all");
    await grant(beto, ["Norte", "Aysén"]);
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId,
      rows: [{ column: "zona", attributeId: zona.id }],
      columns: [
        { column: "costo", class: "sensitive" },
        { column: ODD, class: "hidden" },
      ],
    });
  });

  it("cada cuenta usa solo las filas de quien pide, y la columna sensible llega vacía", async () => {
    const result = await same(
      beto,
      grouped({
        groupBy: ["zona"],
        measures: [
          { name: "n", agg: "count_rows" },
          { name: "v", agg: "sum", field: "monto" },
          { name: "c", agg: "sum", field: "costo" },
        ],
      }),
    );
    expect(result.rows.map((row) => row[0]).sort()).toEqual(["Aysén", "Norte"]);
    expect(result.rows.every((row) => row[3] === null)).toBe(true);
  });

  describe("a total whose measures all read columns that arrive empty (issue 15)", () => {
    const EMPTY = (["count", "count_distinct", "sum", "avg", "min", "max"] as const).map((agg) => ({
      name: agg,
      agg,
      field: "costo",
    }));
    const onlyEmptyRow = (result: { rows: readonly (readonly unknown[])[] }, width: number) =>
      expect(result.rows).toEqual([Array.from({ length: width }, () => null)]);

    it.each(EMPTY)("is one empty row: $agg", async (measure) => {
      onlyEmptyRow(await same(beto, grouped({ measures: [measure] })), 1);
    });

    it("is one empty row with every aggregate at once", async () => {
      onlyEmptyRow(await same(beto, grouped({ measures: EMPTY })), EMPTY.length);
    });

    it("is one empty row under a cap of one row", async () => {
      const { outcome } = await run(beto, grouped({ measures: EMPTY }), { limits: { maxRows: 1 } });
      if (!outcome.ok) throw outcome.error;
      onlyEmptyRow(outcome.result, EMPTY.length);
    });

    it("is what the engine gives when a filter leaves no row", async () => {
      await same(
        beto,
        grouped({ measures: EMPTY, filters: [{ field: "unidades", op: "eq", value: value(-1) }] }),
      );
    });
  });

  /** The first read of `actor`: the one the page does before any shape. */
  const firstRead = async (actor: Actor) => {
    const tally = { rows: 0 };
    const result = await runQuery(makeDeps(tally), actor, workspaceId, {
      target: { kind: "dataset", datasetId, source: "published" },
      params: {},
      origin: "page",
    });
    return { ids: result.rows.map((row) => row[0]), delivered: tally.rows };
  };
  const allowedIds = async (condition: string) => {
    const { rows } = await db.$client.query(
      `select id from fuente.ventas where ${condition} order by id desc`,
    );
    return rows.map((row: { id: number }) => row.id);
  };

  it("a quien tiene permiso por fila, la fuente solo le entrega sus filas", async () => {
    const expected = await allowedIds("zona in ('Norte', 'Aysén')");
    expect(await firstRead(beto)).toEqual({ ids: expected, delivered: expected.length });
  });

  it("con un atributo de número, igual", async () => {
    const number = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "unidad",
      type: "number",
    });
    for (const [actor, grant] of [
      [ana, { all: true }],
      [beto, { all: false, values: ["7", "3"] }],
    ] as const) {
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: number.id,
        subject: { userId: actor.userId },
        grant,
      });
    }
    const access = (rows: { column: string; attributeId: string }[]) =>
      setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId,
        rows,
        columns: [
          { column: "costo", class: "sensitive" },
          { column: ODD, class: "hidden" },
        ],
      });
    await access([{ column: "unidades", attributeId: number.id }]);
    try {
      const expected = await allowedIds("unidades in (7, 3)");
      expect(await firstRead(beto)).toEqual({ ids: expected, delivered: expected.length });
    } finally {
      await access([{ column: "zona", attributeId }]);
    }
  });

  it("los primeros, el resto y la parte salen solo de sus filas", async () => {
    await same(beto, {
      shape: {
        ...BY_SKU,
        calculated: [{ name: "parte", op: "share", field: "venta" }],
        limit: { count: 3, rest: true },
      },
      slots: { x: ["sku"], y: ["venta", "parte"] },
    });
  });

  it("agrupar por una columna sensible no la separa", async () => {
    const result = await same(
      beto,
      grouped({ groupBy: ["costo"], measures: [{ name: "n", agg: "count_rows" }] }),
    );
    expect(result.rows).toHaveLength(1);
  });

  it("ordenar solo por una columna sensible deja el orden a las claves", async () => {
    // With a text key, that tiebreak belongs to the engine: the source does not know which are the
    // first.
    expect(
      await causeOf(
        beto,
        grouped({
          groupBy: ["sku"],
          measures: [{ name: "c", agg: "sum", field: "costo" }],
          sort: [{ field: "c", direction: "desc" }],
          limit: { count: 5, rest: false },
        }),
      ),
    ).toBe("order_not_in_source");
  });

  it.each(["sensitive", "hidden"] as const)(
    "la política de fila vale sobre una columna que para quien pide es %s",
    async (columnClass) => {
      const classed = (columns: { column: string; class: "sensitive" | "hidden" }[]) =>
        setDatasetAccess({ db }, ana, {
          workspaceId,
          datasetId,
          rows: [{ column: "zona", attributeId }],
          columns,
        });
      await classed([{ column: "zona", class: columnClass }]);
      try {
        await same(
          beto,
          grouped({
            groupBy: ["unidades"],
            measures: [{ name: "n", agg: "count_rows" }],
            sort: [{ field: "n", direction: "desc" }],
            limit: { count: 3, rest: true },
          }),
        );
      } finally {
        await classed([
          { column: "costo", class: "sensitive" },
          { column: ODD, class: "hidden" },
        ]);
      }
    },
  );

  it("un agente recibe lo mismo si resume la fuente: sin lo sensible ni los grupos de una fila", async () => {
    await db
      .update(connection)
      .set({ agentOutput: "aggregates" })
      .where(eq(connection.id, connectionId));
    // The first customers bought once: ordered by how many times, they go before the others.
    const ask = async (maxRows: number, calculated?: PageShape["calculated"]) => {
      const deps = { ...makeDeps(), limits: { ...CEILING, maxRows } };
      const { results, run } = await runAgentShapes(deps, ana, workspaceId, {
        datasetId,
        params: {},
        answer: "aggregates",
        results: new Map([
          [
            "r",
            grouped({
              groupBy: ["cliente"],
              measures: [
                { name: "n", agg: "count_rows" },
                { name: "v", agg: "sum", field: "monto" },
                { name: "c", agg: "sum", field: "costo" },
              ],
              calculated,
              sort: [{ field: "n", direction: "asc" }],
              limit: { count: 100, rest: false },
            }),
          ],
        ]),
        variables: {},
        runner,
      });
      return { outcome: results.get("r"), truncated: run.truncated };
    };
    const [source, engine] = [await ask(SMALL), await ask(CEILING.maxRows)];
    expect([source.truncated, engine.truncated]).toEqual([true, false]);
    expect(source.outcome).toEqual(engine.outcome);
    if (!source.outcome?.ok) throw new Error("El resumen no salió");
    const { result, withheld } = source.outcome;
    const alone = await db.$client.query(
      "select cliente from fuente.ventas group by cliente having count(*) = 1",
    );
    expect(withheld).toBe(alone.rows.length);
    // What does not come out takes no place: they are still the first hundred of those that do.
    expect(result.rows).toHaveLength(100);
    expect(result.rows.every(([, n, , c]) => Number(n) >= 2 && c === null)).toBe(true);
    // The share of the total lets one solve for whoever is missing: it does not come out, wherever
    // it is calculated.
    for (const maxRows of [SMALL, CEILING.maxRows]) {
      const { outcome } = await ask(maxRows, [{ name: "p", op: "share", field: "v" }]);
      expect(outcome?.ok === false && outcome.error.details.reason).toBe(
        "agent_output_small_groups",
      );
    }
  });

  describe("con un mínimo, ni el orden ni el límite ni el resto dicen nada de lo que falta", () => {
    // Groups equal except for two values that are not delivered: that of the one-row group («solo»)
    // and the only one of a three-row group («a»). Ordered by the value also in the dataset query.
    const twin = async (hidden: number) => {
      const created = await createDataset({ db }, ana, {
        workspaceId,
        connectionId,
        name: `Gemelo ${hidden}`,
        query: `select * from (values
          (1, 'a', ${hidden}::numeric), (1, 'a', null), (1, 'a', null), (2, 'solo', ${hidden + 1}),
          (3, 'b', 3), (3, 'b', 5), (4, 'c', 15), (4, 'c', 25), (5, 'd', 250), (5, 'd', 350),
          (6, 'e', null), (6, 'e', null)
        ) as t (orden, grupo, monto) order by monto desc nulls last`,
        definition: { parameters: [], columns: [], references: [], summaryOf: null },
      });
      await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
      return created.id;
    };
    let twins: string[] = [];
    beforeAll(async () => {
      await db
        .update(connection)
        .set({ agentOutput: "aggregates" })
        .where(eq(connection.id, connectionId));
      twins = [await twin(1), await twin(30), await twin(900)];
    });
    const figures: NonNullable<PageShape["measures"]> = [
      { name: "n", agg: "count_rows" },
      { name: "total", agg: "sum", field: "monto" },
      { name: "media", agg: "avg", field: "monto" },
      { name: "mayor", agg: "max", field: "monto" },
    ];
    const calculated: PageShape["calculated"][] = [
      [{ name: "calculo", op: "ratio", numerator: "total", denominator: "n" }],
      [{ name: "calculo", op: "share", field: "total" }],
      [{ name: "calculo", op: "cumulative", field: "total" }],
    ];
    const sorts: PageShape["sort"][] = [
      undefined,
      ...["orden", "total", "media", "mayor"].flatMap((field) =>
        (["asc", "desc"] as const).map((direction) => [{ field, direction }]),
      ),
    ];
    const LIMITS: [string, PageShape["limit"]][] = [
      ["sin límite", undefined],
      ["los dos primeros", { count: 2, rest: false }],
      ["los dos primeros y el resto", { count: 2, rest: true }],
      ["los cuatro primeros y el resto", { count: 4, rest: true }],
    ];
    // Without the one-row group there is a rest, and the figure missing in «a» is the only thing to
    // hide.
    const all: PageShape["filters"][] = [
      undefined,
      [{ field: "grupo", op: "ne", value: value("solo") }],
    ];
    const byTotal: PageShape["sort"] = [{ field: "total", direction: "desc" }];
    const shapesOf = (limit: PageShape["limit"]) =>
      all.flatMap((filters) => [
        ...sorts.map((sort) => ({ sort, limit, filters })),
        ...calculated.map((calculated) => ({ calculated, sort: byTotal, limit, filters })),
      ]);
    const answers = async (twinId: string, maxRows: number, limit: PageShape["limit"]) => {
      const deps = { ...makeDeps(), limits: { ...CEILING, maxRows } };
      const { results } = await runAgentShapes(deps, ana, workspaceId, {
        datasetId: twinId,
        params: {},
        answer: "aggregates",
        results: new Map(
          shapesOf(limit).map((shape) => [
            JSON.stringify(shape),
            grouped({ groupBy: ["orden", "grupo"], measures: figures, ...shape }),
          ]),
        ),
        variables: {},
        runner,
      });
      return new Map(
        [...results].map(([name, outcome]) => [
          name,
          outcome.ok ? outcome : (outcome.error.details.cause ?? outcome.error.details.reason),
        ]),
      );
    };
    // All in the engine; the rows do not fit and the groups do; the groups do not fit either.
    const CAPS = [CEILING.maxRows, 8, 4];
    it.each(CAPS.flatMap((maxRows) => LIMITS.map((limit) => [maxRows, ...limit] as const)))(
      "con un tope de %i filas, %s",
      async (maxRows, _, limit) => {
        const [first, ...others] = await Promise.all(
          twins.map((id) => answers(id, maxRows, limit)),
        );
        if (first === undefined) throw new Error("Sin respuesta");
        expect(first.size).toBe(all.length * (sorts.length + calculated.length));
        expect(others).toHaveLength(2);
        for (const other of others) expect(other).toEqual(first);
        // And it gives the same wherever it is calculated, except what the source says it cannot.
        const inEngine = await answers(twins[0] ?? "", CEILING.maxRows, limit);
        for (const [name, answer] of first) {
          if (typeof answer === "string" && answer !== "agent_output_small_groups") {
            expect([answer, maxRows]).toEqual(["too_many_groups", 4]);
          } else expect(answer, name).toEqual(inEngine.get(name));
        }
      },
      60_000,
    );

    describe("with no requested order and no value figures, groups go by their keys", () => {
      // The dataset query sorts by the value that is withheld. In arrival order, "a" and "solo" would
      // swap places from one twin to another; by their keys, they do not.
      const GROUPINGS = [["orden", "grupo"], ["grupo"], ["grupo", "orden"]];
      const answersOf = async (twinId: string, maxRows: number, groupBy: string[]) => {
        const deps = { ...makeDeps(), limits: { ...CEILING, maxRows } };
        const { results } = await runAgentShapes(deps, ana, workspaceId, {
          datasetId: twinId,
          params: {},
          answer: "aggregates",
          results: new Map(
            LIMITS.map(([name, limit]) => [
              name,
              grouped({ groupBy, measures: [{ name: "n", agg: "count_rows" }], limit }),
            ]),
          ),
          variables: {},
          runner,
        });
        return new Map(
          [...results].map(([name, outcome]) => [
            name,
            outcome.ok ? outcome : (outcome.error.details.cause ?? outcome.error.details.reason),
          ]),
        );
      };

      it("the engine sorts by the first key and leaves the single-row group out", async () => {
        const [twinId = ""] = twins;
        const byNumber = await answersOf(twinId, CEILING.maxRows, ["orden", "grupo"]);
        expect(byNumber.get("sin límite")).toMatchObject({
          result: {
            rows: [
              [1, "a", 3],
              [3, "b", 2],
              [4, "c", 2],
              [5, "d", 2],
              [6, "e", 2],
            ],
          },
        });
        const byText = await answersOf(twinId, CEILING.maxRows, ["grupo"]);
        expect(byText.get("los dos primeros")).toMatchObject({
          result: {
            rows: [
              ["a", 3],
              ["b", 2],
            ],
          },
        });
      });

      // What the source cannot answer when not even the groups fit: all of them without a limit, and
      // the first ones by a text key, because it does not know which come first.
      const refusalOf = (maxRows: number, groupBy: string[], limit: PageShape["limit"]) => {
        if (maxRows !== 4) return null;
        if (limit === undefined) return "too_many_groups";
        return groupBy[0] === "orden" ? null : "order_not_in_source";
      };
      it.each(
        CAPS.flatMap((maxRows) =>
          GROUPINGS.map((groupBy) => [maxRows, groupBy.join(" and "), groupBy] as const),
        ),
      )("with a cap of %i rows, by %s", async (maxRows, _, groupBy) => {
        const [first, ...others] = await Promise.all(
          twins.map((id) => answersOf(id, maxRows, groupBy)),
        );
        if (first === undefined) throw new Error("No answer");
        expect(first.size).toBe(LIMITS.length);
        expect(others).toHaveLength(2);
        for (const other of others) expect(other).toEqual(first);
        // The result is the same wherever it is computed, except for what the source says it cannot do.
        const inEngine = await answersOf(twins[0] ?? "", CEILING.maxRows, groupBy);
        for (const [name, limit] of LIMITS) {
          expect(first.get(name), name).toEqual(
            refusalOf(maxRows, groupBy, limit) ?? inEngine.get(name),
          );
        }
      });
    });

    it("salen los primeros de los que sí, y la cifra que falta va al final", async () => {
      const top = async (more: Pick<PageShape, "limit" | "filters">) => {
        const inEngine = await answers(twins[0] ?? "", CEILING.maxRows, more.limit);
        return inEngine.get(JSON.stringify({ sort: byTotal, ...more }));
      };
      // The first of those that do come out, and the missing figure at the end even if it is the
      // largest.
      expect(await top({ limit: { count: 2, rest: true } })).toMatchObject({
        withheld: 1,
        restWithheld: true,
        result: {
          restRow: null,
          rows: [
            [5, "d", 2, "600", expect.anything(), "350"],
            [4, "c", 2, "40", expect.anything(), "25"],
          ],
        },
      });
      expect(await top({ limit: { count: 2, rest: true }, filters: all[1] })).toMatchObject({
        withheld: 0,
        withheldValues: 3,
        restWithheld: false,
        result: { restRow: 2, rows: [{}, {}, [null, null, 7, null, null, null]] },
      });
      expect(await top({})).toMatchObject({
        withheldValues: 3,
        result: {
          rows: [
            [5, "d", 2, "600", expect.anything(), "350"],
            [4, "c", 2, "40", expect.anything(), "25"],
            [3, "b", 2, "8", expect.anything(), "5"],
            [1, "a", 3, null, null, null],
            [6, "e", 2, null, null, null],
          ],
        },
      });
    });
  });

  it("una columna oculta no se puede nombrar", async () => {
    const { outcome } = await run(
      beto,
      grouped({ groupBy: [ODD], measures: [{ name: "n", agg: "count_rows" }] }),
      { limits: { maxRows: SMALL } },
    );
    expect(outcome.ok ? "ok" : outcome.error.details.problem).toBe("unknown_field");
  });

  describe("nadie ve ni deduce filas que no le tocan", () => {
    const VISIBLE = "zona in ('Norte', 'Aysén')";
    const sql = async (text: string): Promise<unknown[][]> =>
      (await db.$client.query({ text, rowMode: "array" })).rows;
    const give = (values: readonly string[]) =>
      setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId,
        subject: { userId: beto.userId },
        grant: { all: false, values },
      });
    const summed: PageShape = {
      groupBy: ["cliente"],
      measures: [{ name: "v", agg: "sum", field: "monto" }],
      calculated: [{ name: "parte", op: "share", field: "v" }],
      sort: [{ field: "v", direction: "desc" }],
      limit: { count: 3, rest: true },
    };

    it.each([
      ["resumiendo en la fuente", { limits: { maxRows: SMALL } }],
      ["con todas las filas en el motor", {}],
    ] as const)(
      "totales, primeros, resto y parte salen solo de sus filas, %s",
      async (_name, extra) => {
        const { outcome } = await run(beto, grouped(summed), extra);
        if (!outcome.ok) throw outcome.error;
        const sum = "sum(nullif(monto, 'NaN'))";
        const [[total, clients] = []] = await sql(
          `select ${sum}, count(distinct cliente)::int from fuente.ventas where ${VISIBLE}`,
        );
        const top = await sql(
          `select cliente, ${sum} from fuente.ventas where ${VISIBLE}
           group by cliente order by 2 desc nulls last limit 3`,
        );
        const rows = outcome.result.rows;
        expect(rows.map((row) => row[0])).toEqual([...top.map((row) => row[0]), null]);
        expect(rows.slice(0, 3).map((row) => Number(row[1]))).toEqual(
          top.map((row) => Number(row[1])),
        );
        const shown = rows.reduce((all, row) => all + Number(row[1]), 0);
        expect(shown).toBeCloseTo(Number(total), 6);
        expect(rows.reduce((all, row) => all + Number(row[2]), 0)).toBeCloseTo(1, 9);
        // How many groups there were before cutting: it does not count those they do not see
        // either.
        expect(outcome.result.rowsBeforeLimit).toBe(clients);
      },
    );

    it("una fila sin valor en la columna de la política no le llega", async () => {
      const [[empty] = []] = await sql(
        "select count(*)::int from fuente.ventas where zona is null",
      );
      expect(empty).toBeGreaterThan(0);
      const ids = new Set((await firstRead(beto)).ids);
      const unzoned = await allowedIds("zona is null");
      expect(unzoned.filter((id) => ids.has(id))).toEqual([]);
      const result = await same(
        beto,
        grouped({
          measures: [{ name: "n", agg: "count_rows" }],
          filters: [{ field: "zona", op: "is_null" }],
        }),
      );
      expect(result.rows).toEqual([[0]]);
    });

    it.each([
      {
        name: "un tipo compuesto con todos sus campos vacíos",
        key: "par",
        type: "text" as const,
        column: "case id % 3 when 0 then null else row(null, null)::fuente.par end",
        values: ["(,)"],
        visible: "id % 3 <> 0",
      },
      {
        name: "un `oid`, que no se resta ni se compara con un número",
        key: "objeto",
        type: "number" as const,
        column: "(id % 3)::oid",
        values: ["1"],
        visible: "id % 3 = 1",
      },
    ])(
      "una columna de la política que es $name deja las mismas filas que la puerta",
      async (one) => {
        const attribute = await createUserAttribute({ db }, ana, {
          workspaceId,
          key: one.key,
          type: one.type,
        });
        for (const [actor, grant] of [
          [ana, { all: true }],
          [beto, { all: false, values: one.values }],
        ] as const) {
          await setAttributeGrant({ db }, ana, {
            workspaceId,
            attributeId: attribute.id,
            subject: { userId: actor.userId },
            grant,
          });
        }
        await db.$client.query(
          "drop type if exists fuente.par cascade; create type fuente.par as (a int, b text)",
        );
        const odd = await createDataset({ db }, ana, {
          workspaceId,
          connectionId,
          name: one.key,
          query: `select id, ${one.column} as clave from fuente.ventas order by id desc`,
          definition: { parameters: [], columns: [], references: [], summaryOf: null },
        });
        await saveVersion({ db }, ana, { workspaceId, datasetId: odd.id, publish: true });
        await setDatasetAccess({ db }, ana, {
          workspaceId,
          datasetId: odd.id,
          rows: [{ column: "clave", attributeId: attribute.id }],
          columns: [],
        });
        await saveCopy(odd.id);
        const expected = await allowedIds(one.visible);
        const tally = { rows: 0 };
        const first = await runQuery(makeDeps(tally), beto, workspaceId, {
          target: { kind: "dataset", datasetId: odd.id, source: "published" },
          params: {},
          origin: "page",
        });
        expect(first.rows.map((row) => row[0])).toEqual(expected);
        expect(tally.rows).toBe(expected.length);
        // And grouped at the source, with the same permission written the same way.
        const shaped = await same(beto, grouped({ measures: [{ name: "n", agg: "count_rows" }] }), {
          datasetId: odd.id,
        });
        expect(shaped.rows).toEqual([[expected.length]]);
      },
    );

    it("sin ningún valor no recibe ni lee ninguna", async () => {
      await give([]);
      try {
        expect(await firstRead(beto)).toEqual({ ids: [], delivered: 0 });
      } finally {
        await give(["Norte", "Aysén"]);
      }
    });

    it("el `limit` del autor se cuenta antes del permiso: no aparecen filas de más allá", async () => {
      const short = await createDataset({ db }, ana, {
        workspaceId,
        connectionId,
        name: "Las últimas",
        query: "select * from fuente.ventas order by id desc limit 100",
        definition: { parameters: [], columns: [], references: [], summaryOf: null },
      });
      await saveVersion({ db }, ana, { workspaceId, datasetId: short.id, publish: true });
      await setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: short.id,
        rows: [{ column: "zona", attributeId }],
        columns: [],
      });
      const tally = { rows: 0 };
      const result = await runQuery(makeDeps(tally), beto, workspaceId, {
        target: { kind: "dataset", datasetId: short.id, source: "published" },
        params: {},
        origin: "page",
      });
      const last = await allowedIds(`id > ${ROWS - 100} and ${VISIBLE}`);
      expect(result.rows.map((row) => row[0])).toEqual(last);
      expect(tally.rows).toBe(last.length);
    });

    describe("lo guardado en la caché no se le entrega", () => {
      let kept: QueryRunDeps;
      beforeEach(async () => {
        const deps = makeDeps();
        const { queryCache } = deps;
        if (queryCache === undefined) throw new Error("Sin caché");
        // Each case starts with nothing saved: what another left does not decide where its read
        // comes from.
        await db.$client.query("truncate cache_entry");
        kept = {
          ...deps,
          queryCache: { ...queryCache, installation: { kind: "duration", seconds: 600 } },
        };
      });
      const read = async (actor: Actor) => {
        const result = await runQuery(kept, actor, workspaceId, {
          target: { kind: "dataset", datasetId, source: "published" },
          params: {},
          origin: "page",
        });
        return { origin: result.origin, ids: result.rows.map((row) => row[0]) };
      };
      const grouping = async (actor: Actor) => {
        const response = await runShapedQuery(kept, actor, workspaceId, {
          datasetId,
          params: {},
          results: new Map([
            ["r", grouped({ groupBy: ["zona"], measures: [{ name: "n", agg: "count_rows" }] })],
          ]),
          variables: {},
          runner,
          limits: { maxRows: SMALL },
        });
        const outcome = response.results.get("r");
        if (!outcome?.ok) throw new Error("La forma falló");
        return outcome.result.rows.map((row) => row[0]).sort();
      };

      it("si es de otra persona", async () => {
        const mine = await allowedIds(VISIBLE);
        // First whoever sees everything: their result is saved.
        expect((await read(ana)).ids).toHaveLength(ROWS);
        expect((await read(ana)).origin).toBe("cache");
        expect((await grouping(ana)).length).toBeGreaterThan(2);
        expect(await read(beto)).toEqual({ origin: "source", ids: mine });
        expect(await grouping(beto)).toEqual(["Aysén", "Norte"]);
      });

      it("si es de un permiso anterior", async () => {
        const mine = await allowedIds(VISIBLE);
        expect(await read(beto)).toEqual({ origin: "source", ids: mine });
        expect(await read(beto)).toEqual({ origin: "cache", ids: mine });
        expect(await grouping(beto)).toEqual(["Aysén", "Norte"]);
        await give(["Sur"]);
        try {
          expect(await read(beto)).toEqual({
            origin: "source",
            ids: await allowedIds("zona = 'Sur'"),
          });
          expect(await grouping(beto)).toEqual(["Sur"]);
        } finally {
          await give(["Norte", "Aysén"]);
        }
      });
    });
  });
});

describe("lo que la fuente no puede hacer igual se dice", () => {
  it("más grupos que el tope sin límite", async () => {
    expect(
      await causeOf(
        ana,
        grouped({ groupBy: ["sku"], measures: [{ name: "n", agg: "count_rows" }] }),
      ),
    ).toBe("too_many_groups");
  });

  it("más empates que el tope", async () => {
    // Almost all the `sku` have the same rows, and the text is broken as a tie only by the engine.
    expect(
      await causeOf(
        ana,
        grouped({
          groupBy: ["sku"],
          measures: [{ name: "n", agg: "count_rows" }],
          sort: [{ field: "n", direction: "desc" }],
          limit: { count: 5, rest: false },
        }),
      ),
    ).toBe("too_many_ties");
  });

  it("ordenar por texto para cortar", async () => {
    expect(
      await causeOf(
        ana,
        grouped({
          groupBy: ["sku"],
          measures: [{ name: "n", agg: "count_rows" }],
          sort: [{ field: "sku", direction: "asc" }],
          limit: { count: 5, rest: false },
        }),
      ),
    ).toBe("order_not_in_source");
  });

  it("el menor de un texto y un filtro de rango sobre texto", async () => {
    expect(
      await causeOf(ana, grouped({ measures: [{ name: "m", agg: "min", field: "zona" }] })),
    ).toBe("measure_not_in_source");
    expect(
      await causeOf(
        ana,
        grouped({
          measures: [{ name: "n", agg: "count_rows" }],
          filters: [{ field: "zona", op: "gt", value: value("N") }],
        }),
      ),
    ).toBe("filter_not_in_source");
  });

  it.each([
    ["whoever sees every row", () => ana],
    ["whoever sees some", () => beto],
  ])(
    "the saved copy gives it anyway to %s, from its rows and in a single run (ADR 0315)",
    async (_, who) => {
      const count = [{ name: "n", agg: "count_rows" as const }];
      const results = new Map([
        ["smallest", grouped({ measures: [{ name: "m", agg: "min", field: "zona" }] })],
        [
          "range",
          grouped({ measures: count, filters: [{ field: "zona", op: "gt", value: value("N") }] }),
        ],
        ["total", grouped({ measures: count })],
      ]);
      // Everything in one request each way: one reading of the rows live, and one of the copy.
      const shaped = (deps: QueryRunDeps) =>
        runShapedQuery(deps, who(), workspaceId, {
          datasetId,
          params: {},
          results,
          variables: {},
          runner,
        });
      const live = await shaped(makeDeps());
      const copied = await shaped(withCopies());
      expect([live.run.saved, copied.run.saved]).toEqual([null, expect.anything()]);
      expect([...live.results.values()].every(({ ok }) => ok)).toBe(true);
      expect([...copied.results]).toEqual([...live.results]);
      // The total is the copy's, a single row. The other two share one reading of all of them.
      const noted = await db.select().from(queryRun).where(eq(queryRun.id, copied.run.runId));
      const all = await broughtBy(live.run.runId);
      expect(noted).toMatchObject([{ status: "succeeded", rowCount: all + 1 }]);
    },
  );

  it("of the first ones by a text only the groups come, which the engine orders", async () => {
    const shape = grouped({
      groupBy: ["sku"],
      measures: [{ name: "n", agg: "count_rows" }],
      sort: [{ field: "sku", direction: "asc" }],
      limit: { count: 5, rest: false },
    });
    const copied = await inCopy(ana, shape);
    expect(copied.outcome).toEqual((await run(ana, shape)).outcome);
    expect(copied.came).toBe(1499);
    // By a figure, only the first ones and the total of groups.
    const best = grouped({ ...BY_SKU, limit: { count: 5, rest: false } });
    expect((await inCopy(ana, best)).came).toBe(5);
  });

  it("over a copy that does not fit under the cap, the reason is the same as over the source", async () => {
    const shape = grouped({ measures: [{ name: "m", agg: "min", field: "zona" }] });
    const copied = await inCopy(ana, shape, { limits: { maxRows: SMALL } });
    expect(copied.outcome.ok).toBe(false);
    if (copied.outcome.ok) return;
    expect(copied.outcome.error.details).toMatchObject({
      problem: "truncated_input",
      cause: "measure_not_in_source",
    });
  });

  it("un valor con comillas es un valor, no SQL", async () => {
    const result = await same(
      ana,
      grouped({
        measures: [{ name: "n", agg: "count_rows" }],
        filters: [{ field: "zona", op: "eq", value: value("'; drop table fuente.ventas; --") }],
      }),
    );
    expect(result.rows).toEqual([[0]]);
    const { rows } = await db.$client.query("select count(*)::int as n from fuente.ventas");
    expect(rows).toEqual([{ n: ROWS }]);
  });
});
