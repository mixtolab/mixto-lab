/**
 * The calculated columns of a table (ADR 0520), against a real Postgres. Each one is worked out in two places:
 * over the rows, in the app, and around the query, in the source. Here both are compared, and also with SQL
 * written by hand, wherever a table is read from: its source, its saved copy, a table that reads from it, and a
 * model.
 *
 * The data is made up: empties, zeros to divide by, accents, and instants next to midnight.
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
  type DatasetColumn,
  groupField,
  isAppError,
  OWNER_ROLE,
  type PageShape,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { dataModelQuestionSchema } from "@mixto/core/data-model";
import { parseFormula } from "@mixto/core/formula";
import { closeDatabase, createDatabase, type Database, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createPostgresMaterializationStore,
  createResultCache,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import type { RowLook, ShapeRequest } from "@mixto/query";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import {
  createDataModel,
  openDataModelDraft,
  saveDataModelDraft,
  saveDataModelVersion,
} from "./data-models";
import { createDataset, openDraft, saveDraft, saveVersion } from "./datasets";
import { countLooked, keepRows } from "./looks";
import { askDataModel } from "./model-query";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import { runShapedQuery } from "./query-shape";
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
const ROWS = 1200;
/** The cap that cuts: what does not fit is worked out by the source. */
const SMALL = 100;
const ZONE = "America/Santiago";
const QUERY = "select * from fuente.dias order by id desc -- lo último primero";

const formulaOf = (text: string) => {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(`${text}: ${parsed.problem.reason}`);
  return parsed.formula;
};
const calculated = (
  name: string,
  text: string,
  type: DatasetColumn["type"] = "decimal",
): DatasetColumn => ({ ...plainColumn(name, type), formula: formulaOf(text) });

const QUERIED: DatasetColumn[] = [
  plainColumn("id", "integer"),
  plainColumn("tienda", "text"),
  plainColumn("dia", "date"),
  plainColumn("visitas", "integer"),
  plainColumn("pasaron", "integer"),
  plainColumn("venta", "decimal"),
  plainColumn("costo", "decimal"),
  plainColumn("tasa", "float"),
  plainColumn("momento", "datetime"),
  plainColumn("reloj", "datetime"),
];
/** Each calculated column and the same calculation, written by hand for Postgres. */
const CALCULATED: [DatasetColumn, string][] = [
  [calculated("no_entraron", "[pasaron] - [visitas]"), "pasaron - visitas"],
  [
    calculated("parte", "[no_entraron] / [pasaron]", "float"),
    "(pasaron - visitas)::float8 / nullif(pasaron, 0)",
  ],
  [
    calculated(
      "tramo",
      'IF([visitas] >= 60, "alto", IF([visitas] >= 30, "medio", "bajo"))',
      "text",
    ),
    "case when visitas >= 60 then 'alto' when visitas >= 30 then 'medio' else 'bajo' end",
  ],
  [calculated("margen", "[venta] - IFEMPTY([costo], 0)"), "venta - coalesce(costo, 0)"],
  [calculated("lugar", '[tienda] & " · " & [tramo]', "text"), ""],
  [calculated("semana", "WEEKDAY([dia])"), "extract(isodow from dia)"],
  [
    calculated("dia_local", 'PERIODSTART([momento], "day")', "date"),
    `(momento at time zone '${ZONE}')::date`,
  ],
  [calculated("dia_reloj", 'PERIODSTART([reloj], "day")', "date"), "reloj::date"],
  [calculated("hace", 'DATEDIFF([dia], TODAY(), "day")'), ""],
  [calculated("peso", "[tasa] * 2", "float"), "tasa * 2"],
];
const COLUMNS = [...QUERIED, ...CALCULATED.map(([column]) => column)];

let t: TestDatabase;
let db: Database;
let dir: string;
let store: PostgresMaterializationStore;
let storeRole: string;
let reader: ReaderAccount;
let workspaceId: string;
let connectionId: string;
/** The table with its calculated columns, live. */
let live: string;
/** The same one, with its saved copy. */
let saved: string;
/** Sees everything. */
let ana: Actor;
/** Sees only some rows, and nothing sensitive. */
let beto: Actor;

const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: COMPILED,
});

function makeDeps(extra: Partial<QueryRunDeps> = {}): QueryRunDeps {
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
      maxRows: ROWS * 2,
      timeoutMs: 30_000,
      maxResultBytes: 64 * 1024 * 1024,
      maxBytesRead: 10 ** 10,
    },
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    store,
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
    ...extra,
  };
}

async function newTable(
  name: string,
  columns: DatasetColumn[],
  { query = QUERY, from }: { query?: string; from?: Record<string, string> } = {},
): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId: from === undefined ? connectionId : null,
    name,
    query,
    definition: {
      parameters: [],
      columns,
      references: Object.entries(from ?? {}).map(([one, id]) => ({ name: one, datasetId: id })),
      summaryOf: null,
    },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

async function saveCopy(datasetId: string): Promise<void> {
  const MB = 1024 * 1024;
  const deps = {
    ...makeDeps(),
    store,
    ceilings: { maxRows: ROWS * 2, maxBytes: 200 * MB, workspaceBytes: 400 * MB },
    refreshTimeoutMs: 60_000,
  };
  const target = { workspaceId, datasetId };
  await setSavedDataset(deps, ana, target, {
    ...DEFAULT_SAVED,
    enabled: true,
    fallback: "unavailable" as const,
  });
  await refreshSavedDataset(deps, ana, target);
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  reader = await createReaderAccount(t.url);
  dir = await mkdtemp(join(tmpdir(), "mixto-calculadas-"));
  store = createPostgresMaterializationStore({
    pool: db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
    logger: createLogger({ sink: () => {} }),
  });
  await db.$client.query(
    `create schema fuente;
     create table fuente.dias (
       id integer, tienda text, dia date, visitas integer, pasaron integer, venta numeric(18,4),
       costo numeric(12,2), tasa double precision, momento timestamptz, reloj timestamp
     );
     insert into fuente.dias
     select i, (array['Ñuñoa','Centro','Sur'])[1 + i % 3],
       case when i % 31 = 0 then null else date '2026-01-01' + (i % 90) end,
       case when i % 11 = 0 then null else i % 90 end,
       case when i % 13 = 0 then 0 when i % 17 = 0 then null else (i * 7) % 400 end,
       case when i % 19 = 0 then null else ((i * 1009) % 100003)::numeric / 100 end,
       case when i % 5 = 0 then null else ((i * 31) % 5000)::numeric / 100 end,
       case when i % 23 = 0 then null else (i % 40) * 0.1 end,
       case when i % 29 = 0 then null
            else timestamptz '2026-03-01 00:00:00+00' + (i % 9) * interval '61 minutes'
              + (i % 40) * interval '1 day' end,
       timestamp '2026-03-01 23:10:00' + (i % 9) * interval '17 minutes'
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
  live = await newTable("Días", COLUMNS);
  saved = await newTable("Días guardados", COLUMNS);
  await saveCopy(saved);
  // The first shape starts the thread: it goes outside the deadline of a test.
  await shaped(ana, live, { measures: [{ name: "n", agg: "count_rows" }] });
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

const see = (
  actor: Actor,
  datasetId: string,
  extra: Partial<Parameters<typeof runQuery>[3]> = {},
  deps = makeDeps(),
) =>
  runQuery(deps, actor, workspaceId, {
    target: { kind: "dataset", datasetId, source: "published" },
    params: {},
    origin: "editor",
    ...extra,
  });

/** What a column says in each row, by its name. */
const valuesOf = (answer: Awaited<ReturnType<typeof see>>, name: string) => {
  const at = answer.columns.findIndex((column) => column.name === name);
  if (at < 0) throw new Error(`No está ${name}`);
  return answer.rows.map((row) => row[at] ?? null);
};

async function shaped(
  actor: Actor,
  datasetId: string,
  shape: PageShape,
  limits?: { maxRows: number },
  deps = makeDeps(),
) {
  const request: ShapeRequest = {
    shape,
    slots: {
      x: [...(shape.groupBy?.map(groupField) ?? [])],
      y: (shape.measures ?? []).map(({ name }) => name),
    },
  };
  const response = await runShapedQuery(deps, actor, workspaceId, {
    datasetId,
    params: {},
    results: new Map([["r", request]]),
    variables: {},
    runner,
    ...(limits === undefined ? {} : { limits }),
  });
  const outcome = response.results.get("r");
  if (outcome === undefined) throw new Error("Sin resultado");
  return { outcome, run: response.run };
}

/** The same shape worked out over the rows, by the source and by the saved copy. */
async function everywhere(actor: Actor, shape: PageShape) {
  const rows = await shaped(actor, live, shape);
  const source = await shaped(actor, live, shape, { maxRows: SMALL });
  const copy = await shaped(actor, saved, shape);
  // If it were not cut, the source would not have done it and this would prove nothing.
  expect([rows.run.truncated, source.run.truncated]).toEqual([false, true]);
  expect(copy.run.saved).not.toBeNull();
  for (const { outcome } of [rows, source, copy]) if (!outcome.ok) throw outcome.error;
  expect(source.outcome).toEqual(rows.outcome);
  expect(copy.outcome).toEqual(rows.outcome);
  return rows.outcome.ok ? rows.outcome.result : null;
}

const oracle = async (text: string): Promise<unknown[][]> =>
  (await db.$client.query({ text, rowMode: "array" })).rows;
const plain = (value: unknown) =>
  typeof value === "string" && value !== "" && Number.isFinite(Number(value))
    ? Number(value)
    : value;

describe("las filas de una tabla", () => {
  it("traen sus calculadas al final, con lo mismo que el SQL escrito a mano", async () => {
    const answer = await see(ana, live);
    expect(answer.columns.map(({ name, type }) => [name, type])).toEqual(
      COLUMNS.map(({ name, type }) => [name, type]),
    );
    expect(answer.rows).toHaveLength(ROWS);
    for (const [{ name, type }, byHand] of CALCULATED) {
      if (byHand === "") continue;
      const text = type === "date" ? `(${byHand})::text` : byHand;
      const expected = (await oracle(`select ${text} from fuente.dias order by id desc`)).map(
        ([value]) => plain(value),
      );
      expect(valuesOf(answer, name).map(plain), name).toEqual(expected);
    }
  });

  it("son las mismas en la copia guardada, que no las guarda", async () => {
    const copy = await see(ana, saved);
    expect(copy.saved).not.toBeNull();
    expect(copy.columns).toEqual((await see(ana, live)).columns);
    const sorted = (rows: readonly (readonly unknown[])[]) =>
      [...rows].sort((a, b) => Number(a[0]) - Number(b[0]));
    expect(sorted(copy.rows)).toEqual(sorted((await see(ana, live)).rows));
    const [table] = await oracle(
      `select count(*) from information_schema.columns where column_name = 'no_entraron'`,
    );
    expect(Number(table?.[0])).toBe(0);
  });

  it("cambian en cuanto cambia la fórmula, aunque la consulta sea la misma", async () => {
    const id = await newTable("Cambia", [...QUERIED, calculated("x", "[visitas] * 2")]);
    const before = valuesOf(await see(ana, id), "x");
    const draft = await openDraft({ db }, ana, { workspaceId, datasetId: id });
    await saveDraft({ db }, ana, {
      workspaceId,
      datasetId: id,
      query: QUERY,
      definition: {
        parameters: [],
        columns: [...QUERIED, calculated("x", "[visitas] * 3")],
        references: [],
        summaryOf: null,
      },
      expectedRevision: draft.revision,
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: id, publish: true });
    const after = valuesOf(await see(ana, id), "x");
    expect(after.map(Number)).toEqual(before.map((value) => (Number(value) * 3) / 2));
  });

  it("solo avisa de lo que cambió en la fuente, nunca de la calculada", async () => {
    const noticeOf = async (id: string) =>
      (await oracle(`select schema_change -> 'changes' from dataset where id = '${id}'`))[0]?.[0];
    await see(ana, live);
    expect(await noticeOf(live)).toBeNull();
    // La misma tabla, con una columna que la fuente no trae: el aviso es por ella y por nada más.
    const id = await newTable("Le falta una", [
      ...QUERIED,
      plainColumn("devuelto", "decimal"),
      calculated("neto", "[venta] - [devuelto]"),
      calculated("doble", "[venta] * 2"),
    ]);
    const answer = await see(ana, id);
    const names = answer.columns.map(({ name }) => name);
    expect(names).toContain("doble");
    expect(names).not.toContain("neto");
    expect(await noticeOf(id)).toMatchObject([{ kind: "removed", column: "devuelto" }]);
  });
});

describe("lo agrupado por una calculada, y el resumen de una", () => {
  const SHAPES: Record<string, PageShape> = {
    "por un tramo": {
      groupBy: ["tramo"],
      measures: [
        { name: "filas", agg: "count_rows" },
        { name: "suma", agg: "sum", field: "no_entraron" },
        { name: "media", agg: "avg", field: "margen" },
      ],
      sort: [{ field: "tramo", direction: "asc" }],
    },
    "por un texto que usa otra": {
      groupBy: ["lugar"],
      measures: [{ name: "mayor", agg: "max", field: "parte" }],
      sort: [{ field: "lugar", direction: "asc" }],
    },
    "por el día de un instante, en la zona del espacio": {
      groupBy: ["dia_local"],
      measures: [{ name: "filas", agg: "count_rows" }],
      sort: [{ field: "dia_local", direction: "asc" }],
    },
    "por el día de un reloj sin zona": {
      groupBy: ["dia_reloj"],
      measures: [{ name: "filas", agg: "count_rows" }],
      sort: [{ field: "dia_reloj", direction: "asc" }],
    },
    "con lo que cambia cada día": {
      groupBy: ["semana"],
      measures: [{ name: "suma", agg: "sum", field: "hace" }],
      sort: [{ field: "semana", direction: "asc" }],
    },
    "con un filtro sobre ella": {
      filters: [{ field: "no_entraron", op: "gt", value: { kind: "value", value: 250 } }],
      groupBy: ["tienda"],
      measures: [{ name: "suma", agg: "sum", field: "no_entraron" }],
      sort: [{ field: "tienda", direction: "asc" }],
    },
  };
  it.each(Object.entries(SHAPES))(
    "%s, da lo mismo sobre las filas, en la fuente y en la copia",
    async (_, shape) => {
      const result = await everywhere(ana, shape);
      expect(result?.rows.length).toBeGreaterThan(1);
    },
  );

  it("la suma es la del SQL escrito a mano", async () => {
    const result = await everywhere(ana, SHAPES["por un tramo"] as PageShape);
    const expected = await oracle(
      `select case when visitas >= 60 then 'alto' when visitas >= 30 then 'medio' else 'bajo' end,
         count(*), sum(pasaron - visitas), avg(venta - coalesce(costo, 0))
       from fuente.dias group by 1 order by 1`,
    );
    expect(result?.rows.map((row) => row.slice(0, 3).map(plain))).toEqual(
      expected.map((row) => row.slice(0, 3).map(plain)),
    );
  });
});

describe("buscar filas por una calculada", () => {
  const LOOKS: [string, RowLook, string][] = [
    [
      "por un tramo de números",
      { kind: "stretch", column: "no_entraron", type: "decimal", from: 100, to: 200 },
      "pasaron - visitas >= 100 and pasaron - visitas < 200",
    ],
    [
      "por un texto",
      { kind: "values", column: "tramo", type: "text", values: ["alto"] } as RowLook,
      "visitas >= 60",
    ],
    [
      "por el día de un instante",
      {
        kind: "stretch",
        column: "dia_local",
        type: "date",
        from: "2026-03-05",
        to: "2026-03-10",
      },
      `(momento at time zone '${ZONE}')::date >= '2026-03-05'
         and (momento at time zone '${ZONE}')::date < '2026-03-10'`,
    ],
  ];
  it.each(LOOKS)("%s, en todas y no solo en las que llegaron", async (_, look, byHand) => {
    const ids = (await oracle(`select id from fuente.dias where ${byHand} order by id desc`)).map(
      ([id]) => id,
    );
    expect(ids.length).toBeGreaterThan(SMALL);
    for (const datasetId of [live, saved]) {
      const request = {
        target: { kind: "dataset", datasetId, source: "published" } as const,
        params: {},
        origin: "editor" as const,
        looks: [look],
        // What the screen says of the rows it is seeing.
        pushdownKinds: { momento: "instant", reloj: "wall" } as const,
      };
      const whole = await see(ana, datasetId, request);
      expect(
        valuesOf(whole, "id")
          .map(Number)
          .sort((a, b) => b - a),
      ).toEqual(ids);
      expect(whole.columns).toHaveLength(COLUMNS.length);
      const deps = makeDeps();
      const cut = { ...deps, limits: { ...deps.limits, maxRows: SMALL } };
      const some = await see(ana, datasetId, request, cut);
      expect(some.rows).toHaveLength(SMALL);
      expect(await countLooked(cut, ana, workspaceId, request, some)).toBe(ids.length);
    }
  });
});

it("no escribe en la consulta un filtro sobre una calculada: la consulta no la conoce", async () => {
  const keep = (column: string) =>
    keepRows(makeDeps(), ana, {
      workspaceId,
      datasetId: live,
      query: QUERY,
      looks: [{ kind: "stretch", column, type: "decimal", from: 1, to: 2 }],
    });
  expect(await keep("no_entraron")).toBeNull();
  expect(await keep("pasaron")).toContain('"pasaron"');
});

describe("otra tabla que lee de ella", () => {
  it("la nombra como a cualquier columna, y tiene las suyas encima", async () => {
    const above = await newTable(
      "Por tienda",
      [
        plainColumn("tienda", "text"),
        plainColumn("afuera", "decimal"),
        calculated("miles", "[afuera] / 1000", "float"),
      ],
      {
        from: { dias: saved },
        query:
          'select "tienda", sum("no_entraron") as "afuera" from "dias" group by "tienda" order by "tienda"',
      },
    );
    await saveCopy(above);
    const answer = await see(ana, above);
    const expected = await oracle(
      "select tienda, sum(pasaron - visitas), sum(pasaron - visitas)::float8 / 1000 from fuente.dias group by 1",
    );
    const sorted = (rows: readonly (readonly unknown[])[]) =>
      rows.map((row) => row.map(plain)).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(sorted(answer.rows)).toEqual(sorted(expected));
  });
});

const modelOver = async (name: string, datasetId: string) => {
  const deps = { db, dialectOf: () => POSTGRES_MANIFEST.dialect };
  const created = await createDataModel(deps, ana, { workspaceId, name });
  const target = { workspaceId, modelId: created.id };
  const draft = await openDataModelDraft(deps, ana, target);
  await saveDataModelDraft(deps, ana, {
    ...target,
    document: {
      schemaVersion: 1,
      tables: { dias: { kind: "rows", datasetId, key: ["id"] } },
      relations: {},
      dimensions: { tramo: { table: "dias", column: "tramo" } },
      hierarchies: {},
      measures: {
        afuera: {
          table: "dias",
          value: { kind: "aggregate", agg: "sum", column: "no_entraron" },
        },
        mayor_parte: {
          table: "dias",
          value: { kind: "aggregate", agg: "max", column: "parte" },
        },
      },
      openTables: [],
    },
    expectedRevision: draft.revision,
  });
  await saveDataModelVersion(deps, ana, { ...target, publish: true });
  return created.id;
};

describe("un modelo sobre ella", () => {
  it("la usa para separar y para medir, en la fuente y en la copia", async () => {
    const expected = (
      await oracle(
        `select case when visitas >= 60 then 'alto' when visitas >= 30 then 'medio' else 'bajo' end,
           sum(pasaron - visitas) from fuente.dias group by 1 order by 1`,
      )
    ).map((row) => row.map(plain));
    for (const [name, datasetId] of [
      ["En vivo", live],
      ["En su copia", saved],
    ] as const) {
      const modelId = await modelOver(name, datasetId);
      const { model: _model, ...question } = dataModelQuestionSchema.parse({
        model: modelId,
        measures: ["afuera"],
        by: [{ dimension: "tramo" }],
      });
      const { answer } = await askDataModel(makeDeps(), ana, workspaceId, {
        modelId,
        question,
        origin: "editor",
      });
      const rows = answer.rows.map((row) => row.map(plain));
      expect(
        rows.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        name,
      ).toEqual(expected);
    }
  });
});

describe("una calculada que divide", () => {
  it("se escribe como lo que es también en una medida del modelo (ADR 0261)", async () => {
    const modelId = await modelOver("Con una parte", live);
    const { model: _model, ...question } = dataModelQuestionSchema.parse({
      model: modelId,
      measures: ["afuera", "mayor_parte"],
    });
    const asked = { modelId, question, origin: "editor" as const };
    const { answer } = await askDataModel(makeDeps(), ana, workspaceId, asked);
    expect(answer.columns.map(({ name, divided }) => [name, divided])).toEqual([
      ["afuera", undefined],
      ["mayor_parte", true],
    ]);
  });
});

describe("con permisos", () => {
  let attributeId = "";
  const restrict = async (
    rows: string | null,
    columns: { column: string; class: "sensitive" | "hidden" }[],
  ) => {
    for (const datasetId of [live, saved]) {
      await setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId,
        rows: rows === null ? [] : [{ column: rows, attributeId }],
        columns,
      });
    }
  };
  beforeAll(async () => {
    attributeId = (
      await createUserAttribute({ db }, ana, { workspaceId, key: "tramo", type: "text" })
    ).id;
    for (const [actor, grant] of [
      [ana, { all: true }],
      [beto, { all: false, values: ["alto"] }],
    ] as const) {
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId,
        subject: { userId: actor.userId },
        grant: grant.all ? grant : { all: false, values: [...grant.values] },
      });
    }
  });
  afterAll(() => restrict(null, []));

  it("la que sale de una columna sensible llega vacía, también a través de otra", async () => {
    await restrict(null, [{ column: "pasaron", class: "sensitive" }]);
    for (const datasetId of [live, saved]) {
      const answer = await see(beto, datasetId);
      for (const name of ["pasaron", "no_entraron", "parte"]) {
        expect(answer.columns.find((column) => column.name === name)).toMatchObject({
          masked: true,
        });
        expect(valuesOf(answer, name).every((value) => value === null)).toBe(true);
      }
      expect(valuesOf(answer, "margen").some((value) => value !== null)).toBe(true);
      // Quien puede verla sigue viéndola.
      expect(valuesOf(await see(ana, datasetId), "parte").some((value) => value !== null)).toBe(
        true,
      );
    }
    const totals = await everywhere(beto, {
      groupBy: ["tramo"],
      measures: [{ name: "suma", agg: "sum", field: "no_entraron" }],
      sort: [{ field: "tramo", direction: "asc" }],
    });
    expect(totals?.rows.map((row) => row[1])).toEqual([null, null, null]);
  });

  it("la que sale de una oculta no se nombra, igual que si no estuviera", async () => {
    await restrict(null, [{ column: "pasaron", class: "hidden" }]);
    for (const datasetId of [live, saved]) {
      const names = (await see(beto, datasetId)).columns.map(({ name }) => name);
      for (const name of ["pasaron", "no_entraron", "parte"]) expect(names).not.toContain(name);
      expect(names).toContain("margen");
      const why = async (field: string) => {
        const { outcome } = await shaped(beto, datasetId, {
          measures: [{ name: "suma", agg: "sum", field }],
        });
        if (outcome.ok) return "ok";
        const { field: _field, ...rest } = outcome.error.details;
        return rest;
      };
      expect(await why("no_entraron")).toEqual(await why("no_existe"));
    }
  });

  it("las filas de cada persona se eligen también por una calculada", async () => {
    await restrict("tramo", []);
    const ids = (await oracle("select id from fuente.dias where visitas >= 60 order by id")).map(
      ([id]) => id,
    );
    for (const datasetId of [live, saved]) {
      const answer = await see(beto, datasetId);
      expect(
        valuesOf(answer, "id")
          .map(Number)
          .sort((a, b) => a - b),
      ).toEqual(ids);
      expect((await see(ana, datasetId)).rows).toHaveLength(ROWS);
    }
    const counted = await everywhere(beto, {
      groupBy: ["tienda"],
      measures: [{ name: "filas", agg: "count_rows" }],
      sort: [{ field: "tienda", direction: "asc" }],
    });
    expect(counted?.rows.reduce((all, row) => all + Number(row[1]), 0)).toBe(ids.length);
  });
});

describe("al guardar", () => {
  const save = async (columns: DatasetColumn[]) =>
    newTable(`Mal ${uuidv7().slice(-6)}`, columns).then(
      () => "ok",
      (error: unknown) => (isAppError(error) ? error.details : error),
    );
  it("no deja una fórmula que no se puede calcular", async () => {
    expect(await save([...QUERIED, calculated("x", "[no_existe] + 1")])).toMatchObject({
      reason: "invalid_fields",
      problems: [{ field: `columns[${QUERIED.length}].formula`, problem: "unknown_name" }],
    });
    expect(
      await save([...QUERIED, calculated("a", "[b] + 1"), calculated("b", "[a] + 1")]),
    ).toMatchObject({ reason: "invalid_fields" });
  });
});
