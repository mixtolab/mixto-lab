/**
 * La ruta de datos en lote (tarea 8 de F2, ADR 0183), del lado del servidor: el proveedor con la
 * puerta de la página, el motor de consultas, su caché de verdad y el grupo de hilos. Lo que se
 * prueba:
 *
 * - una página con diez widgets sobre un dataset es una consulta a la fuente y un pedido en el
 *   grupo de hilos, y con dos instancias a la vez sigue siendo una consulta;
 * - un widget que falla (su dataset o su forma) no tira a los demás;
 * - las partes salen apenas cada junta termina: la rápida no espera a la lenta.
 *
 * Las personas, las tiendas y las ventas son inventadas. Las sumas van calculadas a mano.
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
import { createConnection, updateConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, openDraft, saveDraft, saveVersion } from "./datasets";
import {
  columnAggregations,
  columnFormats,
  dividedColumns,
  pageDataProvider,
  pageDataRequestSchema,
} from "./page-data";
import { openPageData, servePageData } from "./page-viewer";
import { createPage, deletePage, publishPageVersion, restorePage, savePageVersion } from "./pages";
import { runResultSchema } from "./query-api";
import { fingerprintKey, type QueryRunDeps, type QueryRunResponse, runQuery } from "./query-run";
import { runShapedQuery } from "./query-shape";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

/**
 * Un rol a medida que edita páginas y no consultas. Los roles a medida llegan en F4 y hoy ningún
 * rol de fábrica tiene `page.edit` sin `query.edit`; la prueba de la escalada (ADR 0183, punto 3)
 * lo fabrica aquí: quien tenga en la base el rol `maquetador` sale de `findActor` con estos
 * permisos, en las páginas y en el motor. Los demás roles pasan tal cual.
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
/** El techo para la página pesada: sus 100.000 filas tienen que llegar enteras. */
const BIG_CEILING = { ...CEILING, maxRows: 100_000, maxResultBytes: 64 * 1024 * 1024 };

/** Ventas de tres tiendas: norte 120.00 + 15.00 = 135.00, sur 80.50; todo 215.50. */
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
 * 100.000 ventas inventadas en siete tiendas, con su momento y su cliente: sobre ellas, la forma
 * más pesada que el esquema deja nombrar tarda segundos en un hilo.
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
/** Solo regiones, sin montos: la versión nueva de un dataset que pierde su columna `monto`. */
const REGIONS = {
  path: ["tienda", "regiones"],
  kind: "table" as const,
  columns: [{ name: "region", type: "text" as const }],
  rows: [["norte"], ["sur"]],
};
/** Dos filas más en otra tabla, para una junta distinta: 7.00 + 3.00. */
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
  // La segunda instancia tiene su propio grupo de conexiones a la misma base.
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

// Las formas corren en un hilo: aquí arranca ya compilado (ADR 0263).
const LOADER = await compiledWorker(SHAPE_WORKER);
const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: LOADER,
});
afterAll(() => runner.close());

/** Una instancia de la app: su propia base, su propia caché y su propio registro de conectores. */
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
/** Los permisos negados que una prueba no mira. */
const ignore = () => {};

/** Una tarjeta del mock: una medida en la ranura `value`. */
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

/** Publica una página con esos widgets (cada uno en su fila) y abre sus datos como lo hace la ruta. */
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
    // Sin caché: lo que junta es la ruta, no la caché.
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
      // Cuatro formas distintas entre los diez widgets: cada una se calcula una vez.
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
    // Publicar revisa la forma contra las columnas de ese momento (ADR 0159, nota). Una
    // versión nueva del dataset sin \`monto\` deja la forma de ese widget rota recién al correr.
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
    const parts = await collect(
      pageDataProvider(instance(db), ana, workspaceId, {
        parallel: 6,
        registerDenied: ignore,
        runner,
      })(open),
    );
    const byWidget = new Map(parts.map((p) => [p.widget, p]));
    expect(rowsOf(byWidget.get("bien"))).toEqual([["215.50"]]);
    expect(byWidget.get("fuente")).toMatchObject({ status: "error", code: "source_error" });
    expect(byWidget.get("forma")).toMatchObject({ status: "error", code: "validation_failed" });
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
    // Con un tope de dos filas, las tres ventas llegan cortadas y las dos otras, enteras.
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
    // La junta de `otras` (dos filas) espera a que la soltemos, ya dentro del grupo de hilos.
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
  /** La forma más pesada que el esquema deja nombrar, ordenada por la medida `m<orden>`. */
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
    // Dos datasets sobre las 100.000 filas: dos juntas, dos pedidos de Ana, de doce formas
    // pesadas distintas cada uno (la misma forma se calcularía una vez).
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

    // Un grupo con los valores de fábrica de la talla chica: un solo hilo.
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
      // Ana ya ocupa todos los hilos con sus formas pesadas.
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
      // Beto tuvo sus datos antes de que terminara la página de Ana.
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
    // Sin la página, quien solo ve no ejecuta consultas.
    expect(await shaped(beto, ventas, undefined)).toBe("forbidden");
    // La página no declara `otras`: nombrarla no abre ese dataset.
    expect(await shaped(beto, otras, pageId)).toBe("forbidden");
    // Una página que no existe, o un texto que no es un id.
    expect(await shaped(beto, ventas, uuidv7())).toBe("forbidden");
    expect(await shaped(beto, ventas, "no-es-un-id")).toBe("forbidden");
    // La versión de borrador del dataset no corre por la página.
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
    // Beto también es de otro espacio: la página de este no le abre el dataset allá.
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
          // Nombra al que viene después.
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
    // Una columna con rótulo y sin formato también lo lleva (ADR 0193).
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
 * Las claves de dos tipos, iguales. `/queries/run` responde lo que devuelve `runQuery` con su
 * esquema estricto: un campo nuevo en `QueryRunResponse` que el esquema no conoce rompe la ruta en
 * cada respuesta que lo traiga (revisión de la tarea 8). Con claves distintas, esto no compila.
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
    // Lo quitan del espacio después de abrir la petición: el motor lo vuelve a leer.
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
    // Crear una página que declara un dataset que no puede leer: no.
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
    // Una página sin datasets sí: edita páginas.
    const made = await createPage(pages(), maqui, {
      workspaceId,
      name: "Tablero propio",
      slug: `propio-${uuidv7().slice(-12)}`,
      document: documentWith({}, []),
    });
    const target = { workspaceId, pageId: made.page.id };
    // Guardar una versión que lo declara: no.
    expect(
      await codeOf(
        savePageVersion(pages(), maqui, {
          ...target,
          baseNumber: 1,
          document: documentWith({ ventas }, widgets),
        }),
      ),
    ).toBe("forbidden");
    // La versión que lo declara la guarda Ana, que lo puede leer; publicarla, Maqui no.
    const byAna = await savePageVersion(pages(), ana, {
      ...target,
      baseNumber: 1,
      document: documentWith({ ventas }, widgets),
    });
    expect(
      await codeOf(publishPageVersion(pages(), maqui, { ...target, versionId: byAna.version.id })),
    ).toBe("forbidden");
    // Nada quedó publicado, y por la página no corre nada.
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
    // Volver a una versión que ya no publica nada, en cambio, sí puede: no abre ningún dataset.
    await publishPageVersion(pages(), ana, { ...target, versionId: byAna.version.id });
    expect(
      await codeOf(publishPageVersion(pages(), maqui, { ...target, versionId: made.version.id })),
    ).toBe("ok");
    // Y volver a la que declara el dataset tampoco: publicar es abrirlo de nuevo.
    expect(
      await codeOf(publishPageVersion(pages(), maqui, { ...target, versionId: byAna.version.id })),
    ).toBe("forbidden");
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
    // Sin publicar no abre ningún dato: quien edita páginas la puede traer de vuelta.
    expect(await codeOf(restorePage(pages(), maqui, target))).toBe("ok");
    await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
    await deletePage(pages(), ana, target);
    expect(await codeOf(restorePage(pages(), maqui, target))).toBe("forbidden");
    expect(await codeOf(restorePage(pages(), ana, target))).toBe("ok");
  });

  it("si a quien publicó le quitan el permiso después, la página sigue entregando lo que publicó", async () => {
    // Decisión del ADR 0183 (punto 3): la publicación es de la página, no de quien la hizo. Quien
    // administra cierra el acceso despublicando o cambiando la página, o con el acceso por fila.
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
    // Un mega: la fuente estima varios por leer la tabla entera.
    await updateConnection(roomy(instance(db)), ana, {
      workspaceId,
      connectionId,
      queryLimits: { confirmReadMb: 1 },
    });
    // Por fuera de la página, quien ejecuta sigue teniendo que confirmar (ADR 0090, sin cambios).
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
    // Marcada en el historial y en la auditoría, a nombre de Beto y con la página que la pidió.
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

    // Sensible: Ana (con `sensitive_data.view`) la ve; Beto la recibe vacía y marcada.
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

    // Oculta: a Beto no le llega. Lo que la nombra sale con error y sin ningún valor suyo; lo que
    // no la nombra sale entero, sin ella.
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

  /** Publica una página con un widget y devuelve lo que recibe cada quien. */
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
    // norte 135.00 y sur 80.50 de 215.50.
    expect(part.data.main.rows.map((row) => row.map(Number))).toEqual([
      [expect.closeTo(135 / 215.5, 9), 270, 136],
      [expect.closeTo(80.5 / 215.5, 9), 161, 81.5],
    ]);
    const [share, double] = part.data.main.columns;
    expect(share).toMatchObject({ name: "parte", divided: true });
    expect(share).not.toHaveProperty("currency");
    expect(double).toMatchObject({ name: "doble", format: "currency", currency: "XQB" });
    expect(double).not.toHaveProperty("divided");
    // Lo que es del motor no viaja, y la fórmula que apagó quien armó la página tampoco.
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
  /** El parámetro `region` del dataset: sin valor, el bloque no entra y salen todas. */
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
  /** La suma de `monto` del dataset `ventas`, con su parámetro `region` tomado de esa variable. */
  const totalBy = (variable: string): NonNullable<PageWidget["data"]> => ({
    ...sum("ventas"),
    params: { region: { kind: "variable", name: variable } },
  });
  const pages = () => ({ db, widgets: mockRegistry(), reviewer: runner });

  /** Publica una página con esas variables y esos widgets; devuelve cómo pedir sus datos. */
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
    /** Lo que hace la ruta: la puerta estricta con las variables que mandó el visor. */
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
    // Con el valor de la página, el norte: 120.00 + 15.00.
    expect(await ask(ana, {})).toEqual(new Map([["total", [["135.00"]]]]));
    // Con el de la vista (la dirección o la preferencia, ADR 0178), el sur.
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
    // Dos valores distintos del parámetro: dos consultas.
    expect(source.activity.queries).toBe(before + 2);
    // Dos variables con el mismo valor: los dos widgets piden lo mismo, una consulta.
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
    // Nada llegó a la fuente.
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
        // Este fija su parámetro en la página: ninguna variable lo cambia.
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
    // El parámetro fijo no es una variable de la página: nombrarlo se rechaza.
    expect(await rejection(ask(beto, { region: "sur" }))).toMatchObject({
      reason: "unknown_variable",
      name: "region",
    });
    // Un campo que no está entre los candidatos de la variable.
    expect(await rejection(ask(beto, { medida: "region" }))).toMatchObject({
      reason: "invalid_variable_value",
      name: "medida",
    });
    // Una regla de comparación que la página no nombra (no suma reglas ni sus calendarios).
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
    // Mientras Beto la mira con la zona sur, Ana publica otra versión que ya no tiene la variable.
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
    // El visor recarga la página con el 409 («la página cambió»); con un 400 se queda en error.
    expect(await rejection(asked.then(collect))).toMatchObject({
      code: "conflict",
      reason: "stale_page_version",
    });
  });
});

describe("lo que quien pide manda no vuelve entero en el rechazo (K10, revisión)", () => {
  /** El tope de lo que un rechazo puede traer: holgado para un nombre de 64 y su motivo. */
  const REJECTION_MAX_CHARS = 4096;
  const body = (variables: unknown) => ({
    protocol: 1,
    versionId: uuidv7(),
    variables,
    widgets: ["total"],
  });
  /** La ruta lee el cuerpo así: `readBody` con su esquema, y el rechazo sale tal cual. */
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
  /** Entradas generadas: nombres largos, muchas variables, valores enormes o muy anidados. */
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
