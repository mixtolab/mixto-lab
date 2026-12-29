/**
 * The shape engine with the query engine and its real cache (task 6 of F2, ADR 0160). What is
 * tested:
 *
 * - several shapes of a dataset come from a single result, and the source runs once;
 * - no shape sees data of another workspace or another connection, even if both have the same
 *   query, the same names and the same parameters, and their results are already in the cache;
 * - nor of another person: the row and column policy counts on each request, also over what
 *   another left in the cache;
 * - the zone and language come from the workspace.
 *
 * The people, stores and sales are made up. The sums are calculated by hand.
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
  isAppError,
  OWNER_ROLE,
  type PageShape,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { type Database, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createResultCache,
  type FileStore,
} from "@mixto/platform";
import { createManualClock, type ManualClock } from "@mixto/platform/testing";
import type { ShapeRequest } from "@mixto/query";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setDatasetCachePolicy } from "./cache-settings";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import { fingerprintKey, type QueryRunDeps } from "./query-run";
import { runShapedQuery, SHAPED_RESULTS_MAX, type ShapedQueryRequest } from "./query-shape";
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
const CEILING = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 9,
};
const QUERY = 'select * from "tienda"."ventas"';

const table = (rows: (string | number)[][]) => ({
  path: ["tienda", "ventas"],
  kind: "table" as const,
  columns: [
    { name: "region", type: "text" as const },
    { name: "monto", type: "decimal" as const },
    { name: "costo", type: "decimal" as const },
    { name: "momento", type: "datetime" as const },
  ],
  rows,
});

/** Three sources with the same table and different data. The ports are made up. */
const SOURCES = {
  // north: 120.00 + 45.00 + 15.00 = 180.00; south: 80.50; all: 260.50.
  main: {
    port: SAMPLE_PORT,
    rows: [
      ["norte", "120.00", "60.00", "2026-02-01T02:00:00Z"],
      ["sur", "80.50", "40.00", "2026-02-01T12:00:00Z"],
      ["norte", "45.00", "20.00", "2026-02-02T12:00:00Z"],
      ["norte", "15.00", "10.00", "2026-02-03T12:00:00Z"],
    ],
  },
  // Another connection of the same workspace: everything adds up to 7.00.
  second: { port: SAMPLE_PORT + 1, rows: [["norte", "7.00", "1.00", "2026-02-01T12:00:00Z"]] },
  // Another workspace: everything adds up to 9999.00.
  foreign: { port: SAMPLE_PORT + 2, rows: [["norte", "9999.00", "1.00", "2026-02-01T12:00:00Z"]] },
};
type SourceName = keyof typeof SOURCES;

let t: TestDatabase;
let db: Database;
let dir: string;
let files: FileStore;
let sources: Record<SourceName, MemorySource>;
/** The result cache clock: it does not advance by itself. */
let clock: ManualClock;
let workspaceId: string;
let otherWorkspaceId: string;
let ana: Actor;
let beto: Actor;
let carla: Actor;
let datasets: Record<SourceName, string>;
let connections: Record<SourceName, string>;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-forma-"));
  files = createDiskFileStore(dir);
});
afterAll(async () => {
  await t?.drop();
  await rm(dir, { recursive: true, force: true });
});

function makeDeps(): QueryRunDeps {
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector(Object.values(sources)));
  const cache = createPostgresCache(db);
  return {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    limits: CEILING,
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    queryCache: {
      results: createResultCache({
        cache,
        files,
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: 24 * 3600_000,
        now: clock.now,
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs: 24 * 3600_000,
      now: clock.now,
    },
  };
}

async function setUp(actor: Actor, space: string, source: SourceName): Promise<void> {
  const connection = await createConnection(roomy(makeDeps()), actor, {
    workspaceId: space,
    name: `Tienda ${source}`,
    connectorId: "memory-sql",
    config: {
      host: SAMPLE_HOST,
      port: SOURCES[source].port,
      user: "lectora",
      password: SAMPLE_PASSWORD,
    },
  });
  const created = await createDataset({ db }, actor, {
    workspaceId: space,
    connectionId: connection.id,
    name: `Ventas ${source}`,
    query: QUERY,
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
  });
  await saveVersion({ db }, actor, { workspaceId: space, datasetId: created.id, publish: true });
  await setDatasetCachePolicy(
    { db, installation: { kind: "none" } },
    actor,
    { workspaceId: space, datasetId: created.id },
    { kind: "duration", seconds: 3600 },
  );
  connections[source] = connection.id;
  datasets[source] = created.id;
}

beforeEach(async () => {
  await db.execute(sql`truncate query_job, query_slot, cache_entry`);
  clock = createManualClock(new Date("2030-01-01T00:00:00.000Z"));
  sources = {
    main: createSampleSource({ port: SOURCES.main.port, tables: [table(SOURCES.main.rows)] }),
    second: createSampleSource({ port: SOURCES.second.port, tables: [table(SOURCES.second.rows)] }),
    foreign: createSampleSource({
      port: SOURCES.foreign.port,
      tables: [table(SOURCES.foreign.rows)],
    }),
  };
  datasets = { main: "", second: "", foreign: "" };
  connections = { main: "", second: "", foreign: "" };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  otherWorkspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (space: string, name: string, role: string) =>
    addMember(db, space, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person(workspaceId, "ana", OWNER_ROLE);
  beto = await person(workspaceId, "beto", "editor");
  carla = await person(otherWorkspaceId, "carla", OWNER_ROLE);
  await setUp(ana, workspaceId, "main");
  await setUp(ana, workspaceId, "second");
  await setUp(carla, otherWorkspaceId, "foreign");
});

const TOTAL: PageShape = {
  measures: [
    { name: "venta", agg: "sum", field: "monto" },
    { name: "filas", agg: "count_rows" },
  ],
};
const total: ShapeRequest = { shape: TOTAL, slots: { value: ["venta", "filas"] } };
const byRegion: ShapeRequest = {
  shape: {
    groupBy: ["region"],
    measures: [{ name: "venta", agg: "sum", field: "monto" }],
    sort: [{ field: "venta", direction: "desc" }],
  },
  slots: { x: ["region"], y: ["venta"] },
};

const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: COMPILED,
});
afterAll(() => runner.close());

const request = (
  source: SourceName,
  results: Record<string, ShapeRequest>,
  extra: Partial<ShapedQueryRequest> = {},
): ShapedQueryRequest => ({
  datasetId: datasets[source],
  params: {},
  results: new Map(Object.entries(results)),
  variables: {},
  runner,
  ...extra,
});

/** The rows of each shape, or the problem of the one that could not be done. */
async function shaped(
  actor: Actor,
  space: string,
  source: SourceName,
  results: Record<string, ShapeRequest>,
  extra?: Partial<ShapedQueryRequest>,
) {
  const response = await runShapedQuery(makeDeps(), actor, space, request(source, results, extra));
  const out = Object.fromEntries(
    [...response.results].map(([name, outcome]) => [
      name,
      outcome.ok ? outcome.result.rows : outcome.error.details.problem,
    ]),
  );
  return { rows: out, origin: response.run.origin, response };
}

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  return "no error";
};

const queries = () => [
  sources.main.activity.queries,
  sources.second.activity.queries,
  sources.foreign.activity.queries,
];

describe("formas sobre un resultado de la caché", () => {
  it("varias formas salen de un resultado, y pedirlas otra vez no vuelve a la fuente", async () => {
    const first = await shaped(ana, workspaceId, "main", { total, byRegion });
    expect(first.origin).toBe("source");
    expect(first.rows).toEqual({
      total: [["260.50", 4]],
      byRegion: [
        ["norte", "180.00"],
        ["sur", "80.50"],
      ],
    });
    const second = await shaped(
      ana,
      workspaceId,
      "main",
      {
        soloNorte: {
          shape: {
            ...TOTAL,
            filters: [{ field: "region", op: "eq", value: { kind: "variable", name: "r" } }],
          },
          slots: { value: ["venta"] },
        },
      },
      { variables: { r: "norte" } },
    );
    expect(second.origin).toBe("cache");
    expect(second.rows).toEqual({ soloNorte: [["180.00"]] });
    expect(queries()).toEqual([1, 0, 0]);
  });

  it("una forma que no se puede aplicar no deja sin datos a las demás", async () => {
    const { rows } = await shaped(ana, workspaceId, "main", {
      rota: { slots: { value: ["no_existe"] } },
      total,
    });
    expect(rows).toEqual({ rota: "unknown_field", total: [["260.50", 4]] });
    expect(queries()).toEqual([1, 0, 0]);
  });

  it("sobre un resultado cortado, el total no se calcula", async () => {
    const { rows, response } = await shaped(
      ana,
      workspaceId,
      "main",
      { total, filas: { slots: { value: ["monto"] } } },
      { limits: { maxRows: 2 } },
    );
    expect(response.run.truncated).toBe(true);
    expect(rows).toEqual({ total: "truncated_input", filas: [["120.00"], ["80.50"]] });
  });

  it("un resultado cortado que sale de la caché sigue sin total", async () => {
    const twice = async () =>
      shaped(ana, workspaceId, "main", { total }, { limits: { maxRows: 2 } });
    await twice();
    const { rows, origin, response } = await twice();
    expect(origin).toBe("cache");
    expect(response.run.truncated).toBe(true);
    expect(rows).toEqual({ total: "truncated_input" });
    expect(queries()).toEqual([1, 0, 0]);
  });

  it("dos pedidos a la vez sobre el mismo dataset van una sola vez a la fuente", async () => {
    const [first, second] = await Promise.all([
      shaped(ana, workspaceId, "main", { total }),
      shaped(ana, workspaceId, "main", { byRegion }),
    ]);
    expect(first.rows).toEqual({ total: [["260.50", 4]] });
    expect(second.rows).toEqual({
      byRegion: [
        ["norte", "180.00"],
        ["sur", "80.50"],
      ],
    });
    expect(queries()).toEqual([1, 0, 0]);
  });

  it("la zona y el idioma salen del espacio", async () => {
    const day: ShapeRequest = {
      shape: {
        ...TOTAL,
        filters: [{ field: "momento", op: "eq", value: { kind: "value", value: "2026-01-31" } }],
      },
      slots: { value: ["venta"] },
    };
    // The workspace is in UTC: no sale is from 31 January.
    expect((await shaped(ana, workspaceId, "main", { day })).rows).toEqual({ day: [[null]] });
    await db.update(workspace).set({ timezone: "Etc/GMT+3" }).where(eq(workspace.id, workspaceId));
    // Three hours behind, that of 02:00Z on 1 February is from the 31st.
    expect((await shaped(ana, workspaceId, "main", { day })).rows).toEqual({
      day: [["120.00"]],
    });
  });

  it("quien deja de esperar mientras se calculan las formas termina el hilo", async () => {
    await shaped(ana, workspaceId, "main", { total });
    const controller = new AbortController();
    const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}`, total]));
    const pending = runShapedQuery(
      makeDeps(),
      ana,
      workspaceId,
      request("main", many, {
        signal: controller.signal,
        // It is cut on copying the second shape to the thread, with the request already on its way.
        results: new Map(
          Object.entries(many).map(([name, shape], i) => [
            name,
            i !== 1
              ? shape
              : {
                  ...shape,
                  get slots() {
                    controller.abort();
                    return shape.slots;
                  },
                },
          ]),
        ),
      }),
    );
    await expect(pending).rejects.toMatchObject({ details: { reason: "cancelled" } });
    // The thread does not stay calculating for nobody: it leaves the group when it really finishes.
    // What is tested is that it leaves, not how long the system takes to close it: with the machine
    // loaded, a thread that is still loading its file takes more than a second to exit.
    await vi.waitFor(() => expect(runner.stats().live).toBe(0), { timeout: 15_000 });
  }, 20_000);

  it("un pedido tiene tope de formas, y pasarlo no llega a la fuente", async () => {
    const results = new Map(
      Array.from({ length: SHAPED_RESULTS_MAX + 1 }, (_, i) => [`f${i}`, total] as const),
    );
    expect(
      await codeOf(runShapedQuery(makeDeps(), ana, workspaceId, request("main", {}, { results }))),
    ).toBe("validation_failed");
    expect(queries()).toEqual([0, 0, 0]);
  });
});

describe("ninguna forma lee datos de otro espacio ni de otra conexión", () => {
  const venta = async (actor: Actor, space: string, source: SourceName) =>
    (await shaped(actor, space, source, { total })).rows.total;

  it("la misma consulta en tres conexiones da lo de cada una, también desde la caché", async () => {
    for (const origin of ["source", "cache"]) {
      const main = await shaped(ana, workspaceId, "main", { total });
      const second = await shaped(ana, workspaceId, "second", { total });
      const foreign = await shaped(carla, otherWorkspaceId, "foreign", { total });
      expect([main.origin, second.origin, foreign.origin]).toEqual([origin, origin, origin]);
      expect([main.rows.total, second.rows.total, foreign.rows.total]).toEqual([
        [["260.50", 4]],
        [["7.00", 1]],
        [["9999.00", 1]],
      ]);
    }
    expect(queries()).toEqual([1, 1, 1]);
  });

  it("un dataset de otro espacio no existe, aunque su resultado esté en la caché", async () => {
    expect(await venta(carla, otherWorkspaceId, "foreign")).toEqual([["9999.00", 1]]);
    // Ana asks for another's dataset within their workspace.
    expect(await codeOf(venta(ana, workspaceId, "foreign"))).toBe("not_found");
    // And in the other workspace, which they are not part of: with who they are, and impersonating.
    expect(await codeOf(venta(ana, otherWorkspaceId, "foreign"))).toBe("forbidden");
    expect(await codeOf(venta(carla, workspaceId, "main"))).toBe("forbidden");
    expect(queries()).toEqual([0, 0, 1]);
  });

  it("mover un dataset a otra conexión no entrega lo guardado de la anterior", async () => {
    expect(await venta(ana, workspaceId, "main")).toEqual([["260.50", 4]]);
    await db.execute(
      sql`update dataset set connection_id = ${connections.second} where id = ${datasets.main}`,
    );
    expect(await venta(ana, workspaceId, "main")).toEqual([["7.00", 1]]);
    expect(queries()).toEqual([1, 1, 0]);
  });
});

describe("la política de acceso vale para cada forma", () => {
  async function restrict(columns: { column: string; class: "sensitive" | "hidden" }[] = []) {
    const region = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "region",
      type: "text",
    });
    const grant = (actor: Actor, values: readonly string[] | "all") =>
      setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: region.id,
        subject: { userId: actor.userId },
        grant: values === "all" ? { all: true } : { all: false, values },
      });
    await grant(ana, "all");
    await grant(beto, ["norte"]);
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: datasets.main,
      rows: [{ column: "region", attributeId: region.id }],
      columns,
    });
  }

  for (const [name, order] of [
    ["primero quien ve todo", ["ana", "beto"]],
    ["primero quien ve una parte", ["beto", "ana"]],
  ] as const) {
    it(`cada una suma solo sus filas, con la caché llena (${name})`, async () => {
      await restrict();
      const expected = { ana: [["260.50", 4]], beto: [["180.00", 3]] };
      for (const who of [...order, ...order]) {
        const actor = who === "ana" ? ana : beto;
        expect((await shaped(actor, workspaceId, "main", { total })).rows).toEqual({
          total: expected[who],
        });
      }
      expect(queries()).toEqual([2, 0, 0]);
    });
  }

  it("dos personas a la vez, con la caché vacía, reciben cada una lo suyo", async () => {
    await restrict();
    const [deAna, deBeto] = await Promise.all([
      shaped(ana, workspaceId, "main", { total }),
      shaped(beto, workspaceId, "main", { total }),
    ]);
    expect(deAna.rows).toEqual({ total: [["260.50", 4]] });
    expect(deBeto.rows).toEqual({ total: [["180.00", 3]] });
    expect(queries()).toEqual([2, 0, 0]);
  });

  it("quien no tiene ningún valor concedido no recibe filas, con la caché llena", async () => {
    await restrict();
    await shaped(ana, workspaceId, "main", { total, byRegion });
    const dani = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `dani-${uuidv7()}@ejemplo.test`)).id,
      "editor",
    );
    expect((await shaped(dani, workspaceId, "main", { total, byRegion })).rows).toEqual({
      total: [[null, 0]],
      byRegion: [],
    });
  });

  it("una columna oculta no se puede nombrar, igual que una que no existe", async () => {
    await restrict([{ column: "costo", class: "hidden" }]);
    const costo: ShapeRequest = {
      shape: { measures: [{ name: "c", agg: "sum", field: "costo" }] },
      slots: { value: ["c"] },
    };
    // An owner does not receive it either: hidden is hidden (ADR 0032).
    expect((await shaped(beto, workspaceId, "main", { costo, total })).rows).toEqual({
      costo: "unknown_field",
      total: [["180.00", 3]],
    });
  });

  it("una columna sensible llega nula y marcada a quien no la puede ver", async () => {
    await restrict([{ column: "costo", class: "sensitive" }]);
    const costo: ShapeRequest = {
      shape: { measures: [{ name: "c", agg: "sum", field: "costo" }] },
      slots: { value: ["c"] },
    };
    const outcome = (await shaped(beto, workspaceId, "main", { costo })).response.results.get(
      "costo",
    );
    expect(outcome).toMatchObject({
      ok: true,
      result: { rows: [[null]], columns: [{ name: "c", masked: true }] },
    });
  });
});
