/**
 * Asking a published model (F5a task 6, ADR 0246), against a real Postgres and with the reference
 * data (made up). Here what the service adds is tested: what was published, who can ask, what each
 * person sees and where each statement runs. The engine counts are tested in
 * `model-engine.test.ts`.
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
  type AppConfig,
  AppError,
  createLogger,
  createSecretBox,
  type DatasetColumn,
  type DatasetDefinition,
  loadConfig,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  type DataModel,
  type DataModelAnswer,
  dataModelQuestionSchema,
  emptyDataModel,
} from "@mixto/core/data-model";
import { type Database, dataset, queryRun } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createDiskFileStore, createPostgresCache, createResultCache } from "@mixto/platform";
import { loadIntoPostgres, TABLES, type TableName } from "@mixto/reference-data";
import { SHORT_CONFIG } from "@mixto/reference-data/testing";
import type { WidgetResult } from "@mixto/widgets";
import { mockRegistry } from "@mixto/widgets/testing";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { WidgetDataPart } from "@/lib/viewer/protocol";
import { createComparisonRule } from "./comparison-rules";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import {
  createDataModel,
  deleteDataModel,
  openDataModelDraft,
  saveDataModelDraft,
  saveDataModelVersion,
} from "./data-models";
import { createDataset, saveVersion } from "./datasets";
import { askDataModel } from "./model-query";
import { modelResult, pageDataProvider } from "./page-data";
import { servePageData } from "./page-viewer";
import { createPage, deletePage, publishPageVersion, restorePage } from "./pages";
import { fingerprintKey, pagePublishesModel, type QueryRunDeps } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const route = vi.hoisted(
  (): {
    userId: string | null;
    db: Database | null;
    config: AppConfig | null;
    deps: (() => QueryRunDeps) | null;
  } => ({ userId: null, db: null, config: null, deps: null }),
);

vi.mock("@/server/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/config")>()),
  getConfig: () => {
    if (!route.config) throw new Error("La configuración de la prueba todavía no está");
    return route.config;
  },
  servedOverHttps: () => false,
}));
vi.mock("@/server/db", () => ({
  getDb: () => {
    if (!route.db) throw new Error("La base de la prueba todavía no está");
    return route.db;
  },
}));
vi.mock("@/server/query-run-deps", () => ({
  getQueryRunDeps: () => {
    if (!route.deps) throw new Error("El motor de la prueba todavía no está");
    return route.deps();
  },
}));
vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  getSession: async () =>
    route.userId === null
      ? null
      : {
          user: { id: route.userId, email: "", name: "", locale: null, image: null },
          session: { id: uuidv7(), expiresAt: new Date(8.64e15) },
        },
}));

const queryRoute = await import("@/app/api/w/[slug]/models/[modelId]/query/route");

const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: COMPILED,
});

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

let t: TestDatabase;
/**
 * The account the connector queries with: the one that administers the server does not serve (ADR
 * 0234).
 */
let reader: ReaderAccount;
let db: Database;
let dir: string;
let workspaceId: string;
let slug: string;
let connectionId: string;
let modelId: string;
let governedModelId: string;
let stores: string;
/** Sees all regions. */
let ana: Actor;
/** Sees a single region. */
let beto: Actor;
/** Can edit queries, without any granted region. */
let carla: Actor;
/** Only sees pages. */
let dario: Actor;
let region: string;

function makeDeps(): QueryRunDeps {
  const registry = createConnectorRegistry();
  registry.register(createPostgresConnector());
  const cache = createPostgresCache(db);
  return {
    db,
    box,
    registry,
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    logger: createLogger({ level: "error", sink: () => undefined }),
    limits: {
      maxRows: 100_000,
      timeoutMs: 30_000,
      maxResultBytes: 64 * 1024 * 1024,
      maxBytesRead: 10 ** 10,
    },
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

function columnsOf(table: TableName): DatasetColumn[] {
  return TABLES[table].columns.map((column) => ({
    name: column.name,
    type: column.type === "numeric" ? "decimal" : column.type,
    label: null,
    format: null,
    decimals: null,
    currency: null,
    unit: null,
    role: "dimension",
  }));
}

async function publishedDataset(
  name: string,
  query: string,
  definition: DatasetDefinition,
): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId,
    name,
    query,
    definition,
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

async function publishedModelOf(name: string, document: unknown): Promise<string> {
  const deps = { db, dialectOf: () => POSTGRES_MANIFEST.dialect };
  const created = await createDataModel(deps, ana, { workspaceId, name });
  const target = { workspaceId, modelId: created.id };
  const draft = await openDataModelDraft(deps, ana, target);
  await saveDataModelDraft(deps, ana, { ...target, document, expectedRevision: draft.revision });
  await saveDataModelVersion(deps, ana, { ...target, publish: true });
  return created.id;
}

const oracle = async (text: string): Promise<unknown[][]> =>
  (await db.$client.query({ text, rowMode: "array" })).rows;

const ask = (
  actor: Actor,
  question: Record<string, unknown>,
  id = modelId,
  { origin = "editor", ...change }: Partial<QueryRunDeps> & { origin?: "editor" | "agent" } = {},
) => {
  const { model: _model, ...asked } = dataModelQuestionSchema.parse({ model: id, ...question });
  return askDataModel({ ...makeDeps(), ...change }, actor, workspaceId, {
    modelId: id,
    question: asked,
    origin,
  }).then(({ answer }) => answer);
};

/** The rows as `[cut, figure, …]`, with the figures as numbers, to compare them. */
const figures = (answer: DataModelAnswer) =>
  answer.rows.map((row) =>
    row.map((value, i) =>
      answer.columns[i]?.role === "measure" && value !== null ? Number(value) : value,
    ),
  );

const byName = (a: unknown[], b: unknown[]) => String(a[0]).localeCompare(String(b[0]));

const failure = async (promise: Promise<unknown>): Promise<AppError> => {
  const found = await promise.then(
    () => null,
    (error: unknown) => error,
  );
  if (!(found instanceof AppError)) throw new Error("Tenía que fallar con un error de la app");
  return found;
};

beforeAll(async () => {
  t = await createTestDatabase();
  reader = await createReaderAccount(t.url);
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-pregunta-"));
  await loadIntoPostgres(SHORT_CONFIG, { connectionString: t.url, schema: "ref" });
  await db.$client.query(
    "create schema prueba; create view prueba.tiendas as select * from ref.tiendas",
  );

  slug = `ws-${uuidv7().slice(-8)}`;
  workspaceId = await insertWorkspace(db, slug, "XAA");
  route.db = db;
  route.deps = makeDeps;
  route.config = loadConfig({
    DATABASE_URL: t.url,
    APP_URL: "http://mixto.test",
    AUTH_SECRET: randomBytes(32).toString("base64url"),
    TICK_SECRET: randomBytes(32).toString("base64url"),
    MASTER_KEY: `prueba-${uuidv7().slice(-8)}:${randomBytes(32).toString("base64")}`,
    FILES_DIR: dir,
    LOG_LEVEL: "error",
  });
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  carla = await person("carla", "editor");
  dario = await person("dario", "viewer");

  const url = new URL(t.url);
  connectionId = (
    await createConnection(roomy(makeDeps()), ana, {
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
    })
  ).id;

  const plain = (table: TableName) => ({
    parameters: [],
    columns: columnsOf(table),
    references: [],
    summaryOf: null,
  });
  const lines = await publishedDataset(
    "Líneas",
    "select * from ref.venta_lineas",
    plain("venta_lineas"),
  );
  stores = await publishedDataset("Tiendas", "select * from ref.tiendas", plain("tiendas"));
  const from = await publishedDataset(
    "Líneas desde",
    "select * from ref.venta_lineas where linea >= {{minimo}}",
    {
      parameters: [
        {
          name: "minimo",
          label: null,
          type: "number",
          required: true,
          default: null,
          validation: { min: null, max: null, integer: true },
        },
      ],
      columns: columnsOf("venta_lineas"),
      references: [],
      summaryOf: null,
    },
  );
  const view = await publishedDataset("Vista", "select * from prueba.tiendas", plain("tiendas"));

  const counted = (table: string) => ({
    table,
    value: { kind: "aggregate", agg: "count_rows" },
  });
  modelId = await publishedModelOf("Ventas", {
    schemaVersion: 1,
    tables: {
      lineas: { kind: "rows", datasetId: lines, key: ["venta_id", "linea"] },
      tiendas: { kind: "rows", datasetId: stores, key: ["tienda_id"] },
      // Two tables over the same dataset, each with its parameter value.
      primeras: { kind: "rows", datasetId: from, params: { minimo: 1 } },
      segundas: { kind: "rows", datasetId: from, params: { minimo: 2 } },
    },
    relations: {
      linea_tienda: {
        from: "lineas",
        to: "tiendas",
        on: [{ from: "tienda_id", to: "tienda_id" }],
        cardinality: "many_to_one",
        default: true,
      },
    },
    dimensions: { region: { table: "tiendas", column: "region" } },
    hierarchies: {},
    measures: {
      venta: {
        table: "lineas",
        value: { kind: "aggregate", agg: "sum", column: "importe_neto" },
        format: { kind: "currency", currency: { kind: "fixed", currency: "XAA" } },
      },
      primeras: counted("primeras"),
      segundas: counted("segundas"),
    },
    openTables: [],
  });
  governedModelId = await publishedModelOf("Vista", {
    schemaVersion: 1,
    tables: { tiendas: { kind: "rows", datasetId: view, key: ["tienda_id"] } },
    relations: {},
    dimensions: {},
    hierarchies: {},
    measures: { tiendas: counted("tiendas") },
    openTables: [],
  });

  // The policy goes after publishing: each one sees the regions granted to them.
  const attribute = await createUserAttribute({ db }, ana, {
    workspaceId,
    key: "region",
    type: "text",
  });
  region = String(
    (await oracle("select region from ref.tiendas group by 1 order by count(*) desc, 1"))[0]?.[0],
  );
  const grant = (actor: Actor, value: { all: true } | { all: false; values: string[] }) =>
    setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: attribute.id,
      subject: { userId: actor.userId },
      grant: value,
    });
  await grant(ana, { all: true });
  await grant(beto, { all: false, values: [region] });
  for (const datasetId of [stores, view]) {
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId,
      rows: [{ column: "region", attributeId: attribute.id }],
      columns: [],
    });
  }
}, 180_000);

afterAll(async () => {
  route.db = null;
  route.deps = null;
  await runner.close();
  await t?.drop();
  await reader?.drop();
  await rm(dir, { recursive: true, force: true });
});

describe("preguntarle a un modelo publicado", () => {
  const BY_REGION = `select s.region, sum(l.importe_neto) from ref.venta_lineas l
    left join ref.tiendas s on s.tienda_id = l.tienda_id group by 1`;

  it("da las cifras de la fuente, con la moneda de la medida", async () => {
    const answer = await ask(ana, { measures: ["venta"], by: [{ dimension: "region" }] });
    const expected = (await oracle(BY_REGION)).map(([name, total]) => [name, Number(total)]);
    expect(figures(answer).sort(byName)).toEqual(expected.sort(byName));
    expect(answer.columns.map((column) => [column.name, column.currency])).toEqual([
      ["region", undefined],
      ["venta", "XAA"],
    ]);
  });

  it("da a cada quien solo lo que su política le deja ver", async () => {
    const [only] = await oracle(
      `select sum(l.importe_neto) from ref.venta_lineas l
       join ref.tiendas s on s.tienda_id = l.tienda_id where s.region = '${region}'`,
    );
    const one = await ask(beto, { measures: ["venta"], by: [{ dimension: "region" }] });
    expect(figures(one)).toEqual([[region, Number(only?.[0])]]);
    const total = await ask(beto, { measures: ["venta"] });
    expect(figures(total)).toEqual([[Number(only?.[0])]]);

    // Without any granted region no figure arrives.
    const none = await ask(carla, { measures: ["venta"], by: [{ dimension: "region" }] });
    expect(figures(none)).toEqual([]);
  });

  it("da a cada tabla su propio valor del parámetro del dataset", async () => {
    const [first] = await oracle("select count(*) from ref.venta_lineas where linea >= 1");
    const [second] = await oracle("select count(*) from ref.venta_lineas where linea >= 2");
    expect(Number(first?.[0])).toBeGreaterThan(Number(second?.[0]));
    const answer = await ask(ana, { measures: ["primeras", "segundas"] });
    expect(figures(answer)).toEqual([[Number(first?.[0]), Number(second?.[0])]]);
  });

  it("deja cada sentencia en el historial de la conexión, a nombre de quien preguntó", async () => {
    await db.delete(queryRun).where(eq(queryRun.workspaceId, workspaceId));
    await ask(beto, { measures: ["venta"] });
    const rows = await db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toMatchObject({
        userId: beto.userId,
        connectionId,
        datasetId: null,
        origin: "editor",
        status: "succeeded",
      });
    }
  });

  it("no responde a quien no puede editar consultas", async () => {
    const error = await failure(ask(dario, { measures: ["venta"] }));
    expect(error.code).toBe("forbidden");
  });

  it("no responde de un modelo sin versión publicada", async () => {
    const created = await createDataModel({ db }, ana, { workspaceId, name: "Vacío" });
    const error = await failure(ask(ana, { measures: ["venta"] }, created.id));
    expect(error.details.reason).toBe("model_not_published");
  });

  it("no entrega el mensaje de la fuente a quien no ve toda la conexión", async () => {
    await db.$client.query("drop view prueba.tiendas");
    const hidden = await failure(ask(beto, { measures: ["tiendas"] }, governedModelId));
    expect(hidden.details.sourceError).toBeUndefined();
    expect(hidden.cause).toBeUndefined();
    const shown = await failure(ask(ana, { measures: ["tiendas"] }, governedModelId));
    expect(shown.details.sourceError).toBeDefined();
  });
});

describe("una columna protegida", () => {
  it("no llega a quien no puede ver datos sensibles, y sí a quien puede", async () => {
    const lines = await db
      .select({ id: dataset.id })
      .from(dataset)
      .where(and(eq(dataset.workspaceId, workspaceId), eq(dataset.name, "Líneas")));
    const datasetId = String(lines[0]?.id);
    const access = (columns: { column: string; class: "sensitive" }[]) =>
      setDatasetAccess({ db }, ana, { workspaceId, datasetId, rows: [], columns });
    await access([{ column: "importe_neto", class: "sensitive" }]);
    try {
      const whole = await ask(ana, { measures: ["venta"] });
      expect(Number(whole.rows[0]?.[0])).toBeGreaterThan(0);
      const limited = await ask(beto, { measures: ["venta"] });
      expect(limited.rows.flat().filter((value) => value !== null)).toEqual([]);
      expect(limited.notices.map((notice) => notice.code)).toContain("restricted");
      // The agent of whoever can does not receive it either (ADR 0271).
      const agent = { origin: "agent", agentOutput: "rows" } as const;
      const received = await ask(ana, { measures: ["venta"] }, modelId, agent);
      expect(received.rows.flat().filter((value) => value !== null)).toEqual([]);
      expect(received.notices.map((notice) => notice.code)).toContain("restricted");
    } finally {
      await access([]);
    }
  });
});

describe("un agente", () => {
  it("recibe la respuesta de un modelo solo si la conexión le da filas (ADR 0271)", async () => {
    const question = { measures: ["venta"] };
    const person = await ask(ana, question);
    const as = (agentOutput?: "structure" | "aggregates" | "rows") =>
      ask(ana, question, modelId, { origin: "agent", ...(agentOutput ? { agentOutput } : {}) });
    expect((await as("rows")).rows).toEqual(person.rows);
    // Its figures do not go through the rule of one-row groups: they count as rows.
    for (const level of ["aggregates", "structure", undefined] as const) {
      expect((await failure(as(level))).details.reason).toBe("agent_output_restricted");
    }
  });
});

describe("el calendario no muestra una fecha que no se puede ver", () => {
  /** The same question a screen would ask: through the route, with the person's session. */
  async function post(actor: Actor, id: string, question: Record<string, unknown>) {
    route.userId = actor.userId;
    const response = await queryRoute.POST(
      new Request("http://mixto.test/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(question),
      }),
      { params: Promise.resolve({ slug, modelId: id }) },
    );
    return { status: response.status, json: await response.json() };
  }

  it("ni al cortar ni al filtrar por una columna del calendario, por la ruta", async () => {
    const found = await db
      .select({ id: dataset.id })
      .from(dataset)
      .where(and(eq(dataset.workspaceId, workspaceId), eq(dataset.name, "Líneas")));
    const lines = String(found[0]?.id);
    const calendar = await publishedDataset("Calendario", "select * from ref.calendario", {
      parameters: [],
      columns: columnsOf("calendario"),
      references: [],
      summaryOf: null,
    });
    const dated = await publishedModelOf("Ventas por día", {
      schemaVersion: 2,
      tables: {
        lineas: {
          kind: "rows",
          datasetId: lines,
          key: ["venta_id", "linea"],
          date: { column: "fecha_negocio", kind: "local", grain: "day" },
        },
        calendario: { kind: "rows", datasetId: calendar, key: ["fecha"] },
      },
      relations: {},
      dimensions: { dia: { table: "calendario", column: "fecha" } },
      hierarchies: {},
      time: {
        dimension: "fecha",
        zone: "Etc/UTC",
        weekStart: 1,
        yearStartMonth: 1,
        calendar: { table: "calendario", dayColumn: "fecha", levels: [] },
      },
      measures: {
        venta: {
          table: "lineas",
          value: { kind: "aggregate", agg: "sum", column: "importe_neto" },
          format: { kind: "currency", currency: { kind: "fixed", currency: "XAA" } },
        },
      },
      openTables: [],
    });
    const byDay = { measures: ["venta"], by: [{ dimension: "dia" }] };
    const oneDay = {
      measures: ["venta"],
      filters: [{ field: "dia", op: "eq", value: "2026-08-01" }],
    };
    const days = async (actor: Actor) => {
      const answer = await post(actor, dated, byDay);
      expect(answer.status).toBe(200);
      return answer.json.rows.map((row: unknown[]) => row[0]);
    };
    // Without a policy, a non-owner sees the days.
    expect((await days(beto)).length).toBeGreaterThan(1);

    const close = (kind: "sensitive" | "hidden" | null) =>
      setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: lines,
        rows: [],
        columns: kind === null ? [] : [{ column: "fecha_negocio", class: kind }],
      });
    try {
      await close("sensitive");
      expect(await days(beto)).toEqual([null]);
      expect((await days(ana)).length).toBeGreaterThan(1);
      const filtered = await post(beto, dated, oneDay);
      expect(filtered.status).toBe(400);
      expect(filtered.json.error.details.problem).toBe("field_masked");

      await close("hidden");
      for (const question of [byDay, oneDay]) {
        const refused = await post(beto, dated, question);
        expect(refused.status).toBe(400);
        expect(refused.json.error.details.reason).toBe("unknown_name");
      }
    } finally {
      await close(null);
    }
  });

  it("compara con una regla guardada del espacio, sea de desplazar o de calendario", async () => {
    const found = await db
      .select({ id: dataset.id })
      .from(dataset)
      .where(and(eq(dataset.workspaceId, workspaceId), eq(dataset.name, "Líneas")));
    const column = (name: string): DatasetColumn => ({
      name,
      type: "date",
      label: null,
      format: null,
      decimals: null,
      currency: null,
      unit: null,
      role: "dimension",
    });
    // A calendar that says the same as going seven days back.
    const calendar = await publishedDataset(
      "Semana contra semana",
      `select d::date as fecha, (d - interval '7 days')::date as comparada
         from generate_series(date '2026-08-01', date '2026-08-31', interval '1 day') as g(d)`,
      {
        parameters: [],
        columns: [column("fecha"), column("comparada")],
        references: [],
        summaryOf: null,
      },
    );
    const dated = await publishedModelOf("Ventas comparadas", {
      schemaVersion: 2,
      tables: {
        lineas: {
          kind: "rows",
          datasetId: String(found[0]?.id),
          key: ["venta_id", "linea"],
          date: { column: "fecha_negocio", kind: "local", grain: "day" },
        },
      },
      relations: {},
      dimensions: {},
      hierarchies: {},
      time: { dimension: "fecha", zone: "Etc/UTC", weekStart: 1, yearStartMonth: 1 },
      measures: {
        venta: {
          table: "lineas",
          value: { kind: "aggregate", agg: "sum", column: "importe_neto" },
          format: { kind: "currency", currency: { kind: "fixed", currency: "XAA" } },
        },
      },
      openTables: [],
    });
    await createComparisonRule({ db }, ana, {
      workspaceId,
      name: "semana_atras",
      alignment: { kind: "shift", amount: 7, unit: "day" },
    });
    await createComparisonRule({ db }, ana, {
      workspaceId,
      name: "segun_calendario",
      alignment: {
        kind: "calendar",
        datasetId: calendar,
        dateColumn: "fecha",
        compareColumn: "comparada",
      },
    });
    const compared = (compare: Record<string, unknown>) => ({
      measures: ["venta"],
      filters: [{ field: "fecha", op: "between", value: ["2026-08-08", "2026-08-14"] }],
      compare,
    });

    const plain = await ask(ana, compared({ kind: "shift", amount: 7, unit: "day" }), dated);
    for (const name of ["semana_atras", "segun_calendario"]) {
      const answer = await ask(ana, compared({ kind: "rule", name }), dated);
      expect(figures(answer)).toEqual(figures(plain));
    }

    const unknown = await post(ana, dated, compared({ kind: "rule", name: "no_existe" }));
    expect(unknown.status).toBe(400);
    expect(unknown.json.error.details.reason).toBe("rule_not_found");

    // Whoever does not see part of the calendar does not compare with it, and is told it is because
    // of permission.
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: calendar,
      rows: [],
      columns: [{ column: "comparada", class: "hidden" }],
    });
    const refused = await post(beto, dated, compared({ kind: "rule", name: "segun_calendario" }));
    expect(refused.status).toBe(403);
    expect(refused.json.error.details.problems?.[0]?.reason).toBe("calendar_forbidden");
  });
});

describe("un widget de una página que pregunta al modelo", () => {
  const pages = () => ({ db, widgets: mockRegistry(), reviewer: runner });
  const box = (y: number) => ({ x: 0, y, w: 12, h: 4 });
  const table = (id: string, y: number, modelData: Record<string, unknown>) => ({
    id,
    type: "table",
    typeVersion: 1,
    layout: { phone: box(y), tablet: box(y), desktop: box(y) },
    modelData: { model: "ventas", ...modelData },
    options: {},
  });
  const byRegion = {
    measures: ["venta"],
    by: [{ dimension: "region" }],
    slots: { rows: ["region"], values: ["venta"] },
  };
  const documentOf = (widgets: Record<string, unknown>[], id = modelId) => ({
    schemaVersion: 2,
    title: "Cifras",
    datasets: {},
    models: { ventas: { id } },
    variables: { zona: { type: "text", default: null } },
    widgets,
  });
  const newPage = (document: unknown) =>
    createPage(pages(), ana, {
      workspaceId,
      name: `Cifras ${uuidv7()}`,
      slug: `cifras-${uuidv7().slice(-12)}`,
      folder: null,
      document,
    });

  /** Publishes a page with these widgets and returns whoever asks for its data. */
  async function published(widgets: Record<string, unknown>[]) {
    const made = await newPage(documentOf(widgets));
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
    return async (actor: Actor, variables: Record<string, unknown> = {}) => {
      const parts = await servePageData(
        pages(),
        actor,
        target,
        {
          versionId: made.version.id,
          widgets: widgets.map((widget) => String(widget.id)),
          variables,
          strict: true,
        },
        pageDataProvider(makeDeps(), actor, workspaceId, {
          parallel: 4,
          registerDenied: () => undefined,
          runner,
        }),
      );
      const found = new Map<string, unknown>();
      for await (const part of parts) {
        found.set(
          part.widget,
          part.status === "ok"
            ? part.data.main.rows.map((row) => [row[0], Number(row[1])])
            : part.status === "error"
              ? part.code
              : part.status,
        );
      }
      return found;
    };
  }

  const expected = async (where = "true") =>
    (
      await oracle(
        `select s.region, sum(l.importe_neto) from ref.venta_lineas l
         left join ref.tiendas s on s.tienda_id = l.tienda_id where ${where} group by 1`,
      )
    )
      .map(([name, total]) => [name, Number(total)])
      .sort(byName);
  const sorted = (rows: unknown) => [...(rows as unknown[][])].sort(byName);

  it("da la misma cifra que preguntar al modelo, con los permisos de quien mira", async () => {
    const data = await published([
      table("w1", 0, byRegion),
      table("w2", 4, byRegion),
      table("w3", 8, {
        ...byRegion,
        filters: [{ field: "region", op: "eq", value: { kind: "variable", name: "zona" } }],
      }),
    ]);
    const whole = await data(ana);
    expect(sorted(whole.get("w1"))).toEqual(await expected());
    expect(whole.get("w2")).toEqual(whole.get("w1"));
    // With nothing chosen in the variable, the filter does not apply.
    expect(sorted(whole.get("w3"))).toEqual(await expected());
    const chosen = await data(ana, { zona: region });
    expect(chosen.get("w3")).toEqual(await expected(`s.region = '${region}'`));

    // Whoever only sees pages cannot ask the model, but can see the published one, and only with
    // what their policy leaves them: without a granted region no row reaches them.
    expect((await failure(ask(dario, { measures: ["venta"] }))).code).toBe("forbidden");
    expect((await data(dario)).get("w1")).toEqual([]);
    expect((await data(beto)).get("w1")).toEqual(await expected(`s.region = '${region}'`));
  });

  /**
   * Made-up movements by category. One category is the empty text and another one is missing: they
   * are not the same.
   */
  describe("with an empty-text category and a missing one", () => {
    let categories: string;

    beforeAll(async () => {
      const movements = await publishedDataset(
        "Movements by category",
        `select * from (values (1, '', 10), (2, 'A', 20), (3, 'B', 30), (4, 'C', 40),
           (5, null, 50)) as m (id, category, amount)`,
        {
          parameters: [],
          columns: (
            [
              ["id", "integer"],
              ["category", "text"],
              ["amount", "integer"],
            ] as const
          ).map(([name, type]) => ({
            name,
            type,
            label: null,
            format: null,
            decimals: null,
            currency: null,
            unit: null,
            role: "dimension" as const,
          })),
          references: [],
          summaryOf: null,
        },
      );
      categories = await publishedModelOf("Categories", {
        schemaVersion: 1,
        tables: { movements: { kind: "rows", datasetId: movements, key: ["id"] } },
        relations: {},
        dimensions: {
          category: { table: "movements", column: "category" },
          code: { table: "movements", column: "id" },
        },
        hierarchies: {},
        measures: {
          total: { table: "movements", value: { kind: "aggregate", agg: "sum", column: "amount" } },
        },
        openTables: [],
      });
    });

    /** Publishes a page with these widgets and returns their parts for some variables. */
    async function parts(widgets: Record<string, unknown>[]) {
      const made = await newPage(documentOf(widgets, categories));
      const target = { workspaceId, pageId: made.page.id };
      await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
      return async (variables: Record<string, unknown> = {}) => {
        const served = await servePageData(
          pages(),
          ana,
          target,
          {
            versionId: made.version.id,
            widgets: widgets.map((widget) => String(widget.id)),
            variables,
            strict: true,
          },
          pageDataProvider(makeDeps(), ana, workspaceId, {
            parallel: 4,
            registerDenied: () => undefined,
            runner,
          }),
        );
        const found = new Map<string, WidgetDataPart>();
        for await (const part of served) {
          found.set(part.widget, part);
        }
        return found;
      };
    }

    /** The results, when every widget has one. */
    async function results(widgets: Record<string, unknown>[]) {
      const read = await parts(widgets);
      return async (variables?: Record<string, unknown>) =>
        new Map(
          [...(await read(variables))].map(([id, part]) => {
            if (part.status !== "ok") throw new Error(`${id}: ${JSON.stringify(part)}`);
            return [id, part.data.main] as const;
          }),
        );
    }

    const total = {
      measures: ["total"],
      by: [{ dimension: "category" }],
      slots: { rows: ["category"], values: ["total"] },
    };
    const filtered = (op: string, value?: unknown) => ({
      ...total,
      filters: [{ field: "category", op, ...(value === undefined ? {} : { value }) }],
    });
    const literal = (value: unknown) => ({ kind: "value", value });
    /** What the categories a widget received add up to, or `null` if it received none. */
    const sum = (result: WidgetResult | undefined) =>
      result === undefined || result.rows.length === 0
        ? null
        : result.rows.reduce((all, row) => all + Number(row[1]), 0);

    it("applies a written empty text in the comparisons of a text", async () => {
      const cases: [string, unknown, number][] = [
        ["eq", "", 10],
        ["ne", "", 90],
        ["in", [""], 10],
        ["not_in", [""], 90],
      ];
      const data = await results(
        cases.map(([op, value], i) => table(`w${i}`, i * 4, filtered(op, literal(value)))),
      );
      const found = await data();
      expect(cases.map(([op], i) => [op, sum(found.get(`w${i}`))])).toEqual(
        cases.map(([op, , expected]) => [op, expected]),
      );
    });

    it("refuses what a model cannot compare instead of leaving the filter out", async () => {
      const onCode = (op: string, value: unknown) => ({
        ...total,
        filters: [{ field: "code", op, value: literal(value) }],
      });
      const cases = [
        // A model has no order of texts, whatever the value.
        ...["gt", "gte", "lt", "lte"].map((op) => filtered(op, literal(""))),
        filtered("between", literal(["", ""])),
        // The empty text is not a number.
        ...["eq", "ne", "gt", "gte", "lt", "lte"].map((op) => onCode(op, "")),
      ];
      const read = await parts(cases.map((data, i) => table(`w${i}`, i * 4, data)));
      const found = await read();
      expect(cases.map((_, i) => found.get(`w${i}`))).toMatchObject(
        cases.map(() => ({ status: "error", code: "validation_failed" })),
      );
    });

    it("tells a written empty text from a variable with nothing chosen and from null", async () => {
      // All in one page: none of them may be answered with the question of another.
      const data = await results([
        table("written", 0, filtered("eq", literal(""))),
        table("variable", 4, filtered("eq", { kind: "variable", name: "zona" })),
        table("missing", 8, filtered("is_null")),
        table("none", 12, total),
      ]);
      const read = async (variables?: Record<string, unknown>) => {
        const found = await data(variables);
        return ["written", "variable", "missing", "none"].map((id) => sum(found.get(id)));
      };
      expect(await read()).toEqual([10, 150, 50, 150]);
      expect(await read({ zona: null })).toEqual([10, 150, 50, 150]);
      // An empty text control is nothing chosen.
      expect(await read({ zona: "" })).toEqual([10, 150, 50, 150]);
      expect(await read({ zona: "A" })).toEqual([10, 20, 50, 150]);
    });

    it("says how many groups there were before the limit", async () => {
      const top = (count: number, rest: boolean) => ({
        ...total,
        sort: [{ field: "total", direction: "desc" }],
        limit: { count, rest },
      });
      const data = await results([
        table("cut", 0, top(1, false)),
        table("rest", 4, top(1, true)),
        table("exact", 8, top(5, true)),
        table("wide", 12, top(100, false)),
        table("nothing", 16, { ...top(1, true), ...filtered("eq", literal("Z")) }),
        table("single", 20, { ...top(1, true), ...filtered("eq", literal("")) }),
      ]);
      const found = await data();
      const shape = (id: string) => {
        const result = found.get(id);
        return [result?.rows.length, result?.restRow, result?.rowsBeforeLimit, result?.truncated];
      };
      expect(shape("cut")).toEqual([1, null, 5, false]);
      expect(shape("rest")).toEqual([2, 1, 5, false]);
      expect(shape("exact")).toEqual([5, null, 5, false]);
      expect(shape("wide")).toEqual([5, null, 5, false]);
      expect(shape("nothing")).toEqual([0, null, 0, false]);
      expect(shape("single")).toEqual([1, null, 1, false]);
    });
  });

  it("dice qué cifras salen de una división, para escribirlas cortas", () => {
    const measure = (agg: "sum" | "avg") => ({
      table: "lineas",
      value: { kind: "aggregate" as const, agg, column: "importe_neto" },
    });
    const model: DataModel = {
      ...emptyDataModel(),
      measures: { venta: measure("sum"), ticket: measure("avg") },
    };
    const names = ["venta", "ticket"];
    const result = modelResult(
      model,
      {
        columns: names.map((name) => ({
          name,
          role: "measure",
          type: "decimal",
          format: "plain",
          decimals: 1,
        })),
        rows: [],
        restRow: null,
        rowsBeforeLimit: 0,
        comparison: null,
        notices: [],
      },
      { values: names },
    );
    expect(result.columns.map((column) => column.divided ?? false)).toEqual([false, true]);
    // The shape the response brings is the one the widget uses.
    expect(result.columns.map(({ format, decimals }) => [format, decimals])).toEqual([
      ["plain", 1],
      ["plain", 1],
    ]);
  });

  it("no publica una pregunta que el modelo publicado no sabe responder", async () => {
    const made = await newPage(
      documentOf([table("w1", 0, { measures: ["margen"], slots: { values: ["margen"] } })]),
    );
    const error = await failure(
      publishPageVersion(pages(), ana, {
        workspaceId,
        pageId: made.page.id,
        versionId: made.version.id,
      }),
    );
    expect(error.details.reason).toBe("page_not_publishable");
    expect(error.details.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "/widgets/0/modelData",
          reason: "model_question",
          params: { problem: "unknown_name", name: "margen" },
        }),
      ]),
    );
  });

  it("no publica una métrica que pide comparar, que un widget todavía no hace", async () => {
    const own = await publishedModelOf(`Comparado ${uuidv7()}`, {
      schemaVersion: 2,
      tables: { tiendas: { kind: "rows", datasetId: stores, key: ["tienda_id"] } },
      relations: {},
      dimensions: { region: { table: "tiendas", column: "region" } },
      hierarchies: {},
      measures: {
        tiendas: { table: "tiendas", value: { kind: "aggregate", agg: "count_rows" } },
        variacion: {
          value: {
            kind: "formula",
            formula: { kind: "call", fn: "change", args: [{ kind: "measure", name: "tiendas" }] },
          },
        },
      },
      openTables: [],
    });
    const asked = {
      measures: ["variacion"],
      by: [{ dimension: "region" }],
      slots: { rows: ["region"], values: ["variacion"] },
    };
    const made = await newPage(documentOf([table("w1", 0, asked)], own));
    const error = await failure(
      publishPageVersion(pages(), ana, {
        workspaceId,
        pageId: made.page.id,
        versionId: made.version.id,
      }),
    );
    expect(error.details.problems).toEqual([
      expect.objectContaining({
        path: "/widgets/0/modelData",
        reason: "model_question",
        params: { problem: "comparison_required", name: "variacion" },
      }),
    ]);
  });

  it("no publica sobre un modelo sin versión publicada", async () => {
    const empty = await createDataModel({ db }, ana, { workspaceId, name: "Sin publicar" });
    const made = await newPage(documentOf([table("w1", 0, byRegion)], empty.id));
    const error = await failure(
      publishPageVersion(pages(), ana, {
        workspaceId,
        pageId: made.page.id,
        versionId: made.version.id,
      }),
    );
    expect(error.details.problems).toEqual([
      expect.objectContaining({ path: "/models/ventas/id", reason: "model_not_published" }),
    ]);
  });

  it("no deja borrar un modelo que usa una página publicada", async () => {
    await published([table("w1", 0, byRegion)]);
    const error = await failure(deleteDataModel({ db }, ana, { workspaceId, modelId }));
    expect(error.details.reason).toBe("model_in_use");
  });

  it("una página borrada no retiene su modelo ni deja preguntarle", async () => {
    const own = await publishedModelOf(`Aparte ${uuidv7()}`, {
      schemaVersion: 1,
      tables: { tiendas: { kind: "rows", datasetId: stores, key: ["tienda_id"] } },
      relations: {},
      dimensions: { region: { table: "tiendas", column: "region" } },
      hierarchies: {},
      measures: { tiendas: { table: "tiendas", value: { kind: "aggregate", agg: "count_rows" } } },
      openTables: [],
    });
    const counts = {
      measures: ["tiendas"],
      by: [{ dimension: "region" }],
      slots: { rows: ["region"], values: ["tiendas"] },
    };
    const made = await newPage(documentOf([table("w1", 0, counts)], own));
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages(), ana, { ...target, versionId: made.version.id });
    const publishes = () => pagePublishesModel(db, workspaceId, made.page.id, own);
    expect(await publishes()).toBe(true);

    await deletePage({ db }, ana, target);
    expect(await publishes()).toBe(false);
    await deleteDataModel({ db }, ana, { workspaceId, modelId: own });
    // It comes back the same, and the widget is what says its model is no longer there.
    await restorePage({ db }, ana, target);
  });
});
