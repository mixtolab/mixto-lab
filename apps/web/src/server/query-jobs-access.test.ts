/**
 * The data access contract (ADR 0032) through the long query queue (ADR 0034). What the queue
 * delivers has to be the same the direct path would give the same person, and a saved result cannot
 * survive a rule change.
 *
 * Each test runs through both paths of the queue: a source that launches jobs and is collected
 * afterwards (`async_jobs`, through `asyncDriver`) and one that runs whole inside the task call.
 * Each task call builds its dependencies from scratch, like a serverless function.
 *
 * The sales, people and documents are made up.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnectorRegistry, type ExecutionLimits, SourceError } from "@mixto/connectors";
import {
  createMemoryInlineConnector,
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  type MemorySource,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  isAppError,
  OWNER_ROLE,
  plainColumn,
  secretKeyringFrom,
  toPublicError,
  uuidv7,
} from "@mixto/core";
import { type Database, dataset as datasetTable, member, queryJob, queryRun } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createDiskFileStore, type FileStore } from "@mixto/platform";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, deleteDataset, openDraft, saveVersion } from "./datasets";
import {
  getQueryJob,
  QUERY_JOB_REQUEST_VERSION,
  type QueryJobDeps,
  type QueryJobRequest,
  type QueryJobView,
  runQueryJobs,
  submitQueryJob,
} from "./query-jobs";
import { fingerprintKey, type QueryRunRequest, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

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
const PORT_JOBS = 7020;
const PORT_WHOLE = 7021;
const PORT_OPEN = 7022;
/** The connector of the source that launches jobs, with a spy on `start`. */
const SPY_CONNECTOR = "memory-sql-espia";

/** Sales of a made-up store: id, region, branch, amount, cost and document. */
const SALES = {
  path: ["tienda", "ventas"],
  kind: "table" as const,
  columns: [
    { name: "id", type: "integer" as const },
    { name: "region", type: "text" as const },
    { name: "sucursal", type: "integer" as const },
    { name: "monto", type: "decimal" as const },
    { name: "costo", type: "decimal" as const },
    { name: "documento", type: "text" as const },
  ],
  rows: [
    [1, "norte", 10, "120.00", "0.11", "FAC-2001"],
    [2, "sur", 20, "80.50", "0.22", "FAC-2002"],
    [3, "norte", 20, "45.00", "0.33", "FAC-2003"],
    [4, "centro", 30, "310.25", "0.44", "FAC-2004"],
    [5, "sur", 10, "99.99", "0.55", "FAC-2005"],
    [6, "norte", 30, "15.00", "0.66", "FAC-2006"],
    [7, null, 10, "60.00", "0.77", "FAC-2007"],
  ],
};
/** The same table, as each source quotes it. */
const SQL_JOBS = 'select * from "tienda"."ventas"';
const SQL_WHOLE = "select * from `tienda`.`ventas`";
const ALL_IDS = [1, 2, 3, 4, 5, 6, 7];
/** What nobody without permission must see: the documents (sensitive) and the costs (hidden). */
const PROTECTED_VALUES = /FAC-2\d{3}|"0\.\d\d"/;

let t: TestDatabase;
let db: Database;
let dir: string;
let files: FileStore;
let lines: string[];
/** What the source was asked on launching each job. */
let starts: ExecutionLimits[];
/** How many times the source was asked to stop a job. */
let stops: number;
/**
 * If not `null`, the source fails on asking or on collecting, and its message repeats this value.
 */
let breaks: { at: "check" | "collect"; value: string } | null;
let jobsSource: MemorySource;
let wholeSource: MemorySource;
let openSource: MemorySource;
let workspaceId: string;
/**
 * Owner: the wildcard on the region and the permission to see the sensitive. Sees the whole
 * connection.
 */
let ana: Actor;
/** Editor of the north region: rows 1, 3 and 6. */
let beto: Actor;
/** Editor of the south region: rows 2 and 5. */
let caro: Actor;
/** Editor without any attribute: receives no rows. */
let dani: Actor;
let regionId: string;
/** Connections: one that launches jobs, one that runs whole, and one without policies. */
let jobsConnection: string;
let wholeConnection: string;
let openConnection: string;
/** By region, with `documento` sensitive and `costo` hidden, on each of the two connections. */
let protectedJobs: string;
let protectedWhole: string;

/** The two paths of the queue. */
const PATHS = [
  { path: "lanza trabajos", connection: () => jobsConnection, dataset: () => protectedJobs },
  { path: "corre entera", connection: () => wholeConnection, dataset: () => protectedWhole },
] as const;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-cola-acceso-"));
  files = createDiskFileStore(dir);
});
afterAll(async () => {
  await t?.drop();
  await rm(dir, { recursive: true, force: true });
});

/** The dependencies of a call: all new, except the database, the store and the sources. */
function makeDeps(overrides: Partial<QueryJobDeps> = {}): QueryJobDeps {
  const registry = createConnectorRegistry();
  const memory = createMemorySqlConnector([jobsSource]);
  type MemoryConfig = Parameters<typeof memory.open>[0];
  registry.register({
    ...memory,
    manifest: { ...memory.manifest, id: SPY_CONNECTOR },
    async open(config: MemoryConfig, context: Parameters<typeof memory.open>[1]) {
      const session = await memory.open(config, context);
      const { start, check, collect, stop } = session;
      if (!start || !check || !collect || !stop) throw new Error("the memory source lost its jobs");
      const broken = (at: "check" | "collect") => {
        if (breaks?.at !== at) return;
        throw new SourceError("syntax", "The query is not valid", {
          sourceMessage: `invalid input syntax for type integer: "${breaks.value}"`,
        });
      };
      return {
        ...session,
        check: async (ticket: Parameters<typeof check>[0], call: Parameters<typeof check>[1]) => {
          broken("check");
          return check.call(session, ticket, call);
        },
        collect: async (
          ticket: Parameters<typeof collect>[0],
          request: Parameters<typeof collect>[1],
          call: Parameters<typeof collect>[2],
        ) => {
          broken("collect");
          return collect.call(session, ticket, request, call);
        },
        start: (request: Parameters<typeof start>[0], call: Parameters<typeof start>[1]) => {
          starts.push(request.limits);
          return start.call(session, request, call);
        },
        stop: (ticket: Parameters<typeof stop>[0], call: Parameters<typeof stop>[1]) => {
          stops += 1;
          return stop.call(session, ticket, call);
        },
      };
    },
  });
  registry.register(createMemoryInlineConnector([wholeSource, openSource]));
  return {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "debug", sink: (line) => lines.push(line) }),
    limits: CEILING,
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    files,
    jobTimeoutMs: 60_000,
    resultTtlMs: 60 * 60_000,
    resident: false,
    checkPollMs: 50,
    ...overrides,
  };
}

async function newDataset(name: string, connectionId: string, query: string): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId,
    name,
    query,
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

/** By region, with `documento` sensitive and `costo` hidden. */
const protect = (datasetId: string) =>
  setDatasetAccess({ db }, ana, {
    workspaceId,
    datasetId,
    rows: [{ column: "region", attributeId: regionId }],
    columns: [
      { column: "documento", class: "sensitive" },
      { column: "costo", class: "hidden" },
    ],
  });

const grant = (actor: Actor, values: readonly unknown[] | "all") =>
  setAttributeGrant({ db }, ana, {
    workspaceId,
    attributeId: regionId,
    subject: { userId: actor.userId },
    grant: values === "all" ? { all: true } : { all: false, values },
  });

beforeEach(async () => {
  // What an earlier test left is not taken in this one: the queue belongs to the whole database.
  await db.execute(sql`truncate query_job, query_slot`);
  lines = [];
  starts = [];
  stops = 0;
  breaks = null;
  jobsSource = createSampleSource({ port: PORT_JOBS, tables: [SALES], checksUntilDone: 2 });
  wholeSource = createSampleSource({ port: PORT_WHOLE, tables: [SALES] });
  openSource = createSampleSource({ port: PORT_OPEN, tables: [SALES] });
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  caro = await person("caro", "editor");
  dani = await person("dani", "editor");

  const deps = makeDeps();
  const connect = async (connectorId: string, name: string, port: number) =>
    (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name,
        connectorId,
        config: { host: SAMPLE_HOST, port, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
  jobsConnection = await connect(SPY_CONNECTOR, "Tienda con trabajos", PORT_JOBS);
  wholeConnection = await connect("memory-inline", "Tienda en línea", PORT_WHOLE);
  openConnection = await connect("memory-inline", "Tienda abierta", PORT_OPEN);

  protectedJobs = await newDataset("Ventas por región", jobsConnection, SQL_JOBS);
  protectedWhole = await newDataset("Ventas por región, en línea", wholeConnection, SQL_WHOLE);

  regionId = (await createUserAttribute({ db }, ana, { workspaceId, key: "region", type: "text" }))
    .id;
  await grant(ana, "all");
  await grant(beto, ["norte"]);
  await grant(caro, ["sur"]);
  await protect(protectedJobs);
  await protect(protectedWhole);
});

// ── Helpers ────────────────────────────────────────────────────────────────────────────

const published = (datasetId: string, extra: Partial<QueryJobRequest> = {}): QueryJobRequest => ({
  target: { kind: "dataset", datasetId, source: "published" },
  params: {},
  origin: "editor",
  ...extra,
});
const draft = (datasetId: string): QueryJobRequest => ({
  target: { kind: "dataset", datasetId, source: "draft" },
  params: {},
  origin: "editor",
});
const adHoc = (connectionId: string, text: string): QueryJobRequest => ({
  target: { kind: "ad_hoc", connectionId, text, parameters: [] },
  params: {},
  origin: "editor",
});

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return error;
  }
  throw new Error("expected an error");
}

const rowOf = async (jobId: string) => {
  const [row] = await db.select().from(queryJob).where(eq(queryJob.id, jobId));
  if (!row) throw new Error("the job does not exist");
  return row;
};
const runs = () => db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));

/** Task calls until the query finishes, without waiting between one and another. */
async function drain(jobId: string): Promise<void> {
  for (let call = 0; call < 10; call += 1) {
    await db.execute(sql`update query_job set run_after = now() - interval '1 second'`);
    await runQueryJobs(makeDeps());
    const { status } = await rowOf(jobId);
    if (status !== "queued" && status !== "running") return;
  }
  throw new Error("the job did not finish");
}

/** Asks for the long query, lets it finish and returns what whoever asked sees. */
async function throughQueue(actor: Actor, request: QueryJobRequest): Promise<QueryJobView> {
  const { jobId } = await submitQueryJob(makeDeps(), actor, workspaceId, request);
  await drain(jobId);
  return getQueryJob(makeDeps(), actor, workspaceId, jobId);
}

/** The same through the direct path, to compare. */
const direct = (actor: Actor, request: QueryJobRequest) =>
  runQuery(makeDeps(), actor, workspaceId, request satisfies QueryRunRequest);

const ids = (view: QueryJobView) => view.result?.rows.map((row) => row[0]) ?? null;

// ── (a) The row rules ──────────────────────────────────────────────────────────────────

describe("una regla de fila limita una consulta larga igual que el camino directo", () => {
  const EXPECTED = [
    { who: "Beto", ids: [1, 3, 6] },
    { who: "Caro", ids: [2, 5] },
    { who: "Dani", ids: [] },
    { who: "Ana", ids: ALL_IDS },
  ] as const;
  const actorOf = (who: string) =>
    who === "Beto" ? beto : who === "Caro" ? caro : who === "Dani" ? dani : ana;

  for (const { path, dataset } of PATHS) {
    it.each(EXPECTED)(`${path}: $who recibe $ids`, async ({ who, ids: expected }) => {
      const actor = actorOf(who);
      const queued = await throughQueue(actor, published(dataset()));
      expect(queued.status).toBe("succeeded");
      expect(ids(queued)).toEqual(expected);
      // The same as through the direct path, column by column and row by row.
      const now = await direct(actor, published(dataset()));
      expect(queued.result?.columns).toEqual(now.columns);
      expect(queued.result?.rows).toEqual(now.rows);
    });

    it(`${path}: el tope de filas cuenta las filas de la persona, no las de la tabla`, async () => {
      // Beto receives rows 1, 3 and 6: with cap three it does not come out cut even though the
      // table has seven.
      const exact = await throughQueue(beto, published(dataset(), { limits: { maxRows: 3 } }));
      expect(ids(exact)).toEqual([1, 3, 6]);
      expect(exact.result).toMatchObject({ truncated: false, truncatedBy: null });
      const cut = await throughQueue(beto, published(dataset(), { limits: { maxRows: 2 } }));
      expect(ids(cut)).toEqual([1, 3]);
      expect(cut.result).toMatchObject({ truncated: true, truncatedBy: "rows" });
    });
  }
});

// ── (b) The column classes ─────────────────────────────────────────────────────────────

describe("una columna sensible llega protegida y una oculta no llega", () => {
  for (const { path, dataset } of PATHS) {
    it(`${path}: quien no tiene el permiso recibe la sensible vacía y marcada, y nunca la oculta`, async () => {
      const queued = await throughQueue(beto, published(dataset()));
      expect(queued.result?.columns).toEqual([
        { name: "id", type: "integer" },
        { name: "region", type: "text" },
        { name: "sucursal", type: "integer" },
        { name: "monto", type: "decimal" },
        { name: "documento", type: "text", masked: true },
      ]);
      expect(queued.result?.rows.every((row) => row.length === 5 && row[4] === null)).toBe(true);
      expect(JSON.stringify(queued)).not.toMatch(PROTECTED_VALUES);
      expect(JSON.stringify(queued)).not.toContain("costo");
      // What is saved in the store already goes filtered: there are no raw rows to filter
      // afterwards.
      const stored = await files.get(`query-jobs/${workspaceId}/${queued.jobId}.json`);
      const text = new TextDecoder().decode(stored);
      expect(text).not.toMatch(PROTECTED_VALUES);
      expect(text).not.toContain("costo");
      // Neither the long query row, nor the history, nor the log carry a value.
      expect(JSON.stringify(await rowOf(queued.jobId))).not.toMatch(PROTECTED_VALUES);
      expect(JSON.stringify(await runs())).not.toMatch(PROTECTED_VALUES);
      expect(lines.join("\n")).not.toMatch(PROTECTED_VALUES);
    });

    it(`${path}: quien tiene el permiso ve la sensible; la oculta tampoco le llega`, async () => {
      const queued = await throughQueue(ana, published(dataset()));
      expect(queued.result?.columns.map((column) => column.name)).toEqual([
        "id",
        "region",
        "sucursal",
        "monto",
        "documento",
      ]);
      expect(queued.result?.columns.some((column) => column.masked)).toBe(false);
      expect(queued.result?.rows[0]).toEqual([1, "norte", 10, "120.00", "FAC-2001"]);
      expect(JSON.stringify(queued)).not.toMatch(/"0\.\d\d"/);
    });
  }
});

// ── (c) Free SQL ───────────────────────────────────────────────────────────────────────

describe("quien tiene alcance limitado no manda SQL libre a la cola", () => {
  for (const { path, connection, dataset } of PATHS) {
    it(`${path}: una consulta suelta o un borrador se rechazan al pedirlos, sin tocar la fuente`, async () => {
      const deps = makeDeps();
      for (const actor of [beto, caro, dani]) {
        await openDraft({ db }, actor, { workspaceId, datasetId: dataset() });
        for (const request of [adHoc(connection(), SQL_WHOLE), draft(dataset())]) {
          const error = await failure(submitQueryJob(deps, actor, workspaceId, request));
          expect(toPublicError(error)).toMatchObject({
            code: "forbidden",
            details: { reason: "data_access_restricted" },
          });
        }
      }
      expect(await db.select().from(queryJob)).toHaveLength(0);
      expect(jobsSource.activity.queries + wholeSource.activity.queries).toBe(0);
      // Each rejected attempt stays in the history, as through the direct path.
      const rejected = await runs();
      expect(rejected).toHaveLength(6);
      for (const row of rejected) {
        expect(row).toMatchObject({
          status: "failed",
          errorCode: "forbidden",
          connectionId: connection(),
        });
      }
    });

    it(`${path}: quien pierde el acceso completo entre pedir y correr no llega a la fuente`, async () => {
      const text = path === "lanza trabajos" ? SQL_JOBS : SQL_WHOLE;
      const { jobId } = await submitQueryJob(
        makeDeps(),
        ana,
        workspaceId,
        adHoc(connection(), text),
      );
      await grant(ana, ["norte"]);
      await drain(jobId);
      const row = await rowOf(jobId);
      expect(row.status).toBe("failed");
      expect(row.error).toMatchObject({
        code: "forbidden",
        details: { reason: "data_access_restricted" },
      });
      expect(jobsSource.activity.queries + wholeSource.activity.queries).toBe(0);
      expect(row.resultKey).toBeNull();
    });
  }
});

// ── (d) A saved result and a rule change ───────────────────────────────────────────────

describe("tras cambiar la regla, el resultado guardado de antes no se entrega", () => {
  const changed = (error: unknown) =>
    expect(isAppError(error) ? toPublicError(error) : error).toMatchObject({
      code: "conflict",
      details: { reason: "access_changed" },
    });

  for (const { path, connection, dataset } of PATHS) {
    it(`${path}: sin cambios se entrega cuantas veces se pida`, async () => {
      const done = await throughQueue(beto, published(dataset()));
      const again = await getQueryJob(makeDeps(), beto, workspaceId, done.jobId);
      expect(ids(again)).toEqual([1, 3, 6]);
    });

    it(`${path}: cambiar los valores de quien pidió`, async () => {
      const done = await throughQueue(beto, published(dataset()));
      expect(ids(done)).toEqual([1, 3, 6]);
      await grant(beto, ["norte", "centro"]);
      changed(await failure(getQueryJob(makeDeps(), beto, workspaceId, done.jobId)));
      // Nor if it is taken away: the new rule would give them less.
      await grant(beto, []);
      changed(await failure(getQueryJob(makeDeps(), beto, workspaceId, done.jobId)));
    });

    it(`${path}: cambiar la política del dataset, o quitarla`, async () => {
      const first = await throughQueue(caro, published(dataset()));
      const second = await throughQueue(caro, published(dataset()));
      // The sensitive becomes normal: whoever lacked the permission would now receive it with its
      // value.
      await setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: dataset(),
        rows: [{ column: "region", attributeId: regionId }],
        columns: [{ column: "costo", class: "hidden" }],
      });
      changed(await failure(getQueryJob(makeDeps(), caro, workspaceId, first.jobId)));
      // Without a policy, the new rule would give them everything: what was saved does not match
      // either.
      await setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: dataset(),
        rows: [],
        columns: [],
      });
      changed(await failure(getQueryJob(makeDeps(), caro, workspaceId, second.jobId)));
    });

    it(`${path}: perder el permiso de ver lo sensible`, async () => {
      // An administrator of the north region sees the document in the clear.
      const user = await insertUser(db, `eli-${uuidv7()}@ejemplo.test`);
      const eli = await addMember(db, workspaceId, user.id, "admin");
      await grant(eli, ["norte"]);
      const done = await throughQueue(eli, published(dataset()));
      expect(done.result?.rows[0]).toEqual([1, "norte", 10, "120.00", "FAC-2001"]);
      // Becomes an editor: the rows are the same, but the document no longer reaches them in the
      // clear.
      await db
        .update(member)
        .set({ role: "editor" })
        .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, user.id)));
      changed(await failure(getQueryJob(makeDeps(), eli, workspaceId, done.jobId)));
    });

    it(`${path}: un dataset sin política que la recibe después`, async () => {
      const text = path === "lanza trabajos" ? SQL_JOBS : SQL_WHOLE;
      const plain = await newDataset("Ventas sin política", connection(), text);
      const done = await throughQueue(beto, published(plain));
      expect(ids(done)).toEqual(ALL_IDS);
      expect(ids(await getQueryJob(makeDeps(), beto, workspaceId, done.jobId))).toEqual(ALL_IDS);
      await protect(plain);
      changed(await failure(getQueryJob(makeDeps(), beto, workspaceId, done.jobId)));
    });

    it(`${path}: un dataset que recibe una política y después se borra`, async () => {
      const text = path === "lanza trabajos" ? SQL_JOBS : SQL_WHOLE;
      const plain = await newDataset("Ventas que se van a borrar", connection(), text);
      const done = await throughQueue(beto, published(plain));
      expect(ids(done)).toEqual(ALL_IDS);
      await protect(plain);
      changed(await failure(getQueryJob(makeDeps(), beto, workspaceId, done.jobId)));
      // Deleting takes the policy with it. What was saved does not come back for that: the dataset
      // no longer exists, and today's rule would give them nothing.
      await deleteDataset({ db }, ana, { workspaceId, datasetId: plain });
      changed(await failure(getQueryJob(makeDeps(), beto, workspaceId, done.jobId)));
    });

    it(`${path}: un dataset sin política que se borra`, async () => {
      const text = path === "lanza trabajos" ? SQL_JOBS : SQL_WHOLE;
      const plain = await newDataset("Ventas sin política, por borrar", connection(), text);
      const done = await throughQueue(beto, published(plain));
      await deleteDataset({ db }, ana, { workspaceId, datasetId: plain });
      changed(await failure(getQueryJob(makeDeps(), beto, workspaceId, done.jobId)));
    });

    it(`${path}: el SQL libre de quien ya no ve toda la conexión`, async () => {
      const text = path === "lanza trabajos" ? SQL_JOBS : SQL_WHOLE;
      const done = await throughQueue(ana, adHoc(connection(), text));
      expect(ids(done)).toEqual(ALL_IDS);
      await grant(ana, ["norte"]);
      changed(await failure(getQueryJob(makeDeps(), ana, workspaceId, done.jobId)));
      // With the wildcard back, the rule would give them the same: it is delivered again.
      await grant(ana, "all");
      expect(ids(await getQueryJob(makeDeps(), ana, workspaceId, done.jobId))).toEqual(ALL_IDS);
    });
  }
});

// ── (e) The source message ─────────────────────────────────────────────────────────────

describe("con una política, el mensaje de la fuente no queda guardado ni en los registros", () => {
  it("ni en la fila de la consulta larga, ni en el historial, ni en el registro", async () => {
    // The table name stands for a value of a foreign row the source repeats in its message.
    const brokenJobs = await newDataset(
      "Rotas que lanzan trabajos",
      jobsConnection,
      'select * from "tienda"."FAC-9001"',
    );
    const brokenWhole = await newDataset(
      "Rotas en línea",
      wholeConnection,
      "select * from `tienda`.`FAC-9002`",
    );
    await protect(brokenJobs);
    await protect(brokenWhole);
    const jobIds: string[] = [];
    // Ana sees the whole connection: through the direct path she would read the message in the
    // response. What is saved, no, because other people read it later or it stays in the log.
    for (const actor of [ana, beto]) {
      for (const datasetId of [brokenJobs, brokenWhole]) {
        jobIds.push(
          (await submitQueryJob(makeDeps(), actor, workspaceId, published(datasetId))).jobId,
        );
      }
    }
    // Free SQL over a connection with policies, the same.
    jobIds.push(
      (
        await submitQueryJob(
          makeDeps(),
          ana,
          workspaceId,
          adHoc(wholeConnection, "select * from `tienda`.`FAC-9003`"),
        )
      ).jobId,
    );
    for (const jobId of jobIds) await drain(jobId);

    const jobs = await Promise.all(jobIds.map(rowOf));
    expect(JSON.stringify(jobs)).not.toMatch(/FAC-9\d{3}/);
    expect(lines.join("\n")).not.toMatch(/FAC-9\d{3}/);
    for (const row of jobs) {
      expect(row.status).toBe("failed");
      expect(row.error).toMatchObject({ code: "source_error", details: { errorClass: "syntax" } });
    }
    // What whoever asked for it sees on asking, neither.
    const seen = await getQueryJob(makeDeps(), ana, workspaceId, jobIds[0] ?? "");
    expect(JSON.stringify(seen)).not.toMatch(/FAC-9\d{3}/);
    const history = await runs();
    expect(history.filter((row) => row.status === "failed")).toHaveLength(jobIds.length);
    expect(JSON.stringify(history)).not.toMatch(/FAC-9\d{3}/);
    expect(lines.join("\n")).toContain("query.job.failed");
    expect(lines.join("\n")).not.toMatch(/FAC-9\d{3}/);
  });

  it.each(["check", "collect"] as const)(
    "tampoco si la fuente que lanza trabajos falla en %s",
    async (at) => {
      // Ana sees the whole connection, and asks both for the dataset with a policy and free SQL
      // over its connection; Beto, the dataset. The source fails after launching, with a value in
      // its message.
      breaks = { at, value: "FAC-9005" };
      const jobIds = [
        (await submitQueryJob(makeDeps(), ana, workspaceId, published(protectedJobs))).jobId,
        (await submitQueryJob(makeDeps(), beto, workspaceId, published(protectedJobs))).jobId,
        (await submitQueryJob(makeDeps(), ana, workspaceId, adHoc(jobsConnection, SQL_JOBS))).jobId,
      ];
      for (const jobId of jobIds) await drain(jobId);
      const jobs = await Promise.all(jobIds.map(rowOf));
      for (const row of jobs) {
        expect(row.status).toBe("failed");
        expect(row.error).toMatchObject({
          code: "source_error",
          details: { errorClass: "syntax" },
        });
      }
      expect(JSON.stringify(jobs)).not.toContain("FAC-9005");
      expect(JSON.stringify(await runs())).not.toContain("FAC-9005");
      expect(lines.join("\n")).toContain("query.job.failed");
      expect(lines.join("\n")).not.toContain("FAC-9005");
      for (const [index, actor] of [ana, beto, ana].entries()) {
        const seen = await getQueryJob(makeDeps(), actor, workspaceId, jobIds[index] ?? "");
        expect(JSON.stringify(seen)).not.toContain("FAC-9005");
      }
    },
  );

  it("sin política, el mensaje se guarda entero, como antes", async () => {
    const { jobId } = await submitQueryJob(
      makeDeps(),
      beto,
      workspaceId,
      adHoc(openConnection, "select * from `tienda`.`FAC-9004`"),
    );
    await drain(jobId);
    expect((await rowOf(jobId)).error).toMatchObject({
      code: "source_error",
      details: { sourceError: { sourceMessage: "table tienda.FAC-9004 does not exist" } },
    });
  });
});

// ── (f) The source that launches jobs ──────────────────────────────────────────────────

describe("asyncDriver: la fuente que lanza trabajos pasa por la misma puerta", () => {
  it("con un filtro de filas, al lanzar no se le pone tope de filas a la fuente", async () => {
    await throughQueue(beto, published(protectedJobs, { limits: { maxRows: 2 } }));
    // The source row cap counts before filtering: with it, Beto would receive too few.
    expect(starts.map((limits) => limits.maxRows)).toEqual([Number.MAX_SAFE_INTEGER]);
    // Without a row filter, the usual one.
    await throughQueue(ana, published(protectedJobs, { limits: { maxRows: 2 } }));
    expect(starts.map((limits) => limits.maxRows)).toEqual([Number.MAX_SAFE_INTEGER, 3]);
  });

  it("lo que recoge de la fuente pasa por la decisión de quien pidió", async () => {
    const forCaro = await throughQueue(caro, published(protectedJobs));
    expect(ids(forCaro)).toEqual([2, 5]);
    expect(JSON.stringify(forCaro)).not.toMatch(PROTECTED_VALUES);
    // The source did deliver everything: what does not arrive the engine left out.
    expect(jobsSource.activity.queries).toBe(1);
  });
});

// ── (g) Between launching and collecting ───────────────────────────────────────────────

/**
 * Asks for the query and runs a single task call: the source already has the job launched and the
 * query waits, with its receipt, for another call to collect it.
 */
async function launched(actor: Actor, request: QueryJobRequest): Promise<string> {
  const { jobId } = await submitQueryJob(makeDeps(), actor, workspaceId, request);
  await runQueryJobs(makeDeps());
  const row = await rowOf(jobId);
  expect(row.status).toBe("running");
  expect(row.ticket).not.toBeNull();
  expect(starts).toHaveLength(1);
  return jobId;
}

/** What was left in the store of that query, or `null` if nothing was left. */
async function storedText(jobId: string): Promise<string | null> {
  const stored = await files.get(`query-jobs/${workspaceId}/${jobId}.json`);
  return stored === undefined ? null : new TextDecoder().decode(stored);
}

describe("lo que cambia entre lanzar el trabajo en la fuente y recogerlo vale al recoger", () => {
  /**
   * What they receive through the queue is what they would receive today through the direct path.
   */
  const sameAsDirect = async (actor: Actor, jobId: string, datasetId: string) => {
    await drain(jobId);
    const seen = await getQueryJob(makeDeps(), actor, workspaceId, jobId);
    expect(seen.status).toBe("succeeded");
    const now = await direct(actor, published(datasetId));
    expect(seen.result?.columns).toEqual(now.columns);
    expect(seen.result?.rows).toEqual(now.rows);
    // The source ran a single job: what changed the engine applied on collecting.
    expect(starts).toHaveLength(1);
    return seen;
  };

  it("otros valores: recibe las filas de hoy, no las de cuando se lanzó", async () => {
    const jobId = await launched(beto, published(protectedJobs));
    await grant(beto, ["sur"]);
    const seen = await sameAsDirect(beto, jobId, protectedJobs);
    expect(ids(seen)).toEqual([2, 5]);
    const text = await storedText(jobId);
    expect(text).not.toContain("norte");
    expect(text).not.toMatch(PROTECTED_VALUES);
  });

  it("sin valores: no recibe ninguna fila", async () => {
    const jobId = await launched(beto, published(protectedJobs));
    await grant(beto, []);
    const seen = await sameAsDirect(beto, jobId, protectedJobs);
    expect(ids(seen)).toEqual([]);
    expect(await storedText(jobId)).not.toMatch(/norte|sur|centro/);
  });

  it("perder el permiso de ver lo sensible: el documento llega vacío", async () => {
    const user = await insertUser(db, `eli-${uuidv7()}@ejemplo.test`);
    const eli = await addMember(db, workspaceId, user.id, "admin");
    await grant(eli, ["norte"]);
    const jobId = await launched(eli, published(protectedJobs));
    await db
      .update(member)
      .set({ role: "editor" })
      .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, user.id)));
    const seen = await sameAsDirect(eli, jobId, protectedJobs);
    expect(seen.result?.columns.at(-1)).toEqual({ name: "documento", type: "text", masked: true });
    expect(await storedText(jobId)).not.toMatch(PROTECTED_VALUES);
  });

  it("una política que llega: el dataset que se lanzó sin ella se recoge con ella", async () => {
    const plain = await newDataset("Ventas que reciben política", jobsConnection, SQL_JOBS);
    const jobId = await launched(beto, published(plain));
    await protect(plain);
    const seen = await sameAsDirect(beto, jobId, plain);
    expect(ids(seen)).toEqual([1, 3, 6]);
    const text = await storedText(jobId);
    expect(text).not.toMatch(PROTECTED_VALUES);
    expect(text).not.toContain("costo");
  });

  it("una política que deja de calzar: no se recoge nada", async () => {
    const jobId = await launched(beto, published(protectedJobs));
    // The rule now looks at a column the result does not bring.
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: protectedJobs,
      rows: [{ column: "zona", attributeId: regionId }],
      columns: [],
    });
    await drain(jobId);
    const row = await rowOf(jobId);
    expect(row.status).toBe("failed");
    expect(row.error).toMatchObject({ details: { reason: "access_policy_not_applicable" } });
    expect(JSON.stringify(row.error)).not.toContain("zona");
    expect(await storedText(jobId)).toBeNull();
  });

  /** The query closes without a result, and the source job is not left running. */
  const closedWithoutResult = async (jobId: string, error: Record<string, unknown>) => {
    await drain(jobId);
    const row = await rowOf(jobId);
    expect(row.status).toBe("failed");
    expect(row.error).toMatchObject(error);
    expect(row.resultKey).toBeNull();
    expect(row.ticket).toBeNull();
    expect(await storedText(jobId)).toBeNull();
    // Nobody is going to collect it: it is stopped at the source instead of being left until its
    // time.
    expect(stops).toBe(1);
    expect(jobsSource.activity.cancelled).toBe(1);
  };

  it("el SQL libre de quien deja de ver toda la conexión no se recoge", async () => {
    const jobId = await launched(ana, adHoc(jobsConnection, SQL_JOBS));
    await grant(ana, ["norte"]);
    await closedWithoutResult(jobId, {
      code: "forbidden",
      details: { reason: "data_access_restricted" },
    });
  });

  it("un dataset que se borra no se recoge", async () => {
    const jobId = await launched(beto, published(protectedJobs));
    await deleteDataset({ db }, ana, { workspaceId, datasetId: protectedJobs });
    await closedWithoutResult(jobId, { code: "not_found" });
  });

  it("quien pierde el permiso de ejecutar no recoge", async () => {
    const jobId = await launched(beto, published(protectedJobs));
    await db
      .update(member)
      .set({ role: "viewer" })
      .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, beto.userId)));
    await closedWithoutResult(jobId, { code: "forbidden" });
  });
});

// ── The queue's detours ────────────────────────────────────────────────────────────────

describe("los rodeos propios de la cola", () => {
  for (const { path, connection, dataset } of PATHS) {
    it(`${path}: un dataset borrado entre pedir y correr no corre sin su política`, async () => {
      // Another protected dataset leaves the connection with policies: Beto does not see the whole
      // connection.
      const text = path === "lanza trabajos" ? SQL_JOBS : SQL_WHOLE;
      await protect(await newDataset("Otras ventas por región", connection(), text));
      const { jobId } = await submitQueryJob(makeDeps(), beto, workspaceId, published(dataset()));
      // Deleting takes the policy with it: the saved query cannot run as if it did not have it.
      await deleteDataset({ db }, ana, { workspaceId, datasetId: dataset() });
      await drain(jobId);
      const row = await rowOf(jobId);
      expect(row.status).toBe("failed");
      expect(row.error).toMatchObject({ code: "not_found" });
      expect(row.resultKey).toBeNull();
    });
  }

  for (const { path, connection } of PATHS) {
    it(`${path}: una columna oculta no deja el aviso de que la fuente cambió`, async () => {
      // The published version saved its columns, with `costo`. It does not reach whoever reads:
      // that is not a change of the source, neither through the queue nor through the direct path.
      const text = path === "lanza trabajos" ? SQL_JOBS : SQL_WHOLE;
      const created = await createDataset({ db }, ana, {
        workspaceId,
        connectionId: connection(),
        name: "Ventas con sus columnas",
        query: text,
        definition: {
          parameters: [],
          columns: SALES.columns.map((column) => plainColumn(column.name, column.type)),
          references: [],
          summaryOf: null,
        },
      });
      await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
      await protect(created.id);
      const notice = async () => {
        const [row] = await db
          .select({ schemaChange: datasetTable.schemaChange })
          .from(datasetTable)
          .where(eq(datasetTable.id, created.id));
        return row?.schemaChange ?? null;
      };
      for (const actor of [ana, beto]) {
        expect((await throughQueue(actor, published(created.id))).status).toBe("succeeded");
        expect(await notice()).toBeNull();
        await direct(actor, published(created.id));
        expect(await notice()).toBeNull();
      }
      // A real change in another column is indeed marked, and does not name the hidden one.
      const changed = { ...SALES, columns: [...SALES.columns] };
      changed.columns[3] = { name: "monto", type: "text" as const };
      jobsSource = createSampleSource({ port: PORT_JOBS, tables: [changed], checksUntilDone: 2 });
      wholeSource = createSampleSource({ port: PORT_WHOLE, tables: [changed] });
      expect((await throughQueue(beto, published(created.id))).status).toBe("succeeded");
      expect(await notice()).toMatchObject({
        changes: [{ kind: "retyped", column: "monto", from: "decimal", to: "text" }],
      });
    });
  }

  it("una consulta guardada con la forma 1 corre como SQL libre: lo más cerrado", async () => {
    const insertV1 = async (actor: Actor) => {
      const id = uuidv7();
      const body = {
        schemaVersion: 1,
        target: {
          connectionId: wholeConnection,
          text: SQL_WHOLE,
          parameters: [],
          // Form 1 did not say whether it was the published version.
          dataset: { id: protectedWhole, version: 1 },
        },
        params: {},
      };
      await db.insert(queryJob).values({
        id,
        workspaceId,
        userId: actor.userId,
        origin: "editor",
        connectionId: wholeConnection,
        request: await box.seal(JSON.stringify(body), `query-job/${workspaceId}/${id}`),
        requestVersion: 1,
      });
      return id;
    };
    const forBeto = await insertV1(beto);
    await drain(forBeto);
    expect((await rowOf(forBeto)).error).toMatchObject({
      code: "forbidden",
      details: { reason: "data_access_restricted" },
    });
    expect(wholeSource.activity.queries).toBe(0);
    // Whoever sees the whole connection runs it whole, like any free SQL of theirs.
    const forAna = await insertV1(ana);
    await drain(forAna);
    expect((await rowOf(forAna)).status).toBe("succeeded");
  });

  it("un resultado guardado con la forma 1 se entrega solo a quien ve toda la conexión", async () => {
    const insertV1 = async (actor: Actor, connectionId: string) => {
      const id = uuidv7();
      const key = `query-jobs/${workspaceId}/${id}.json`;
      const response = {
        runId: id,
        columns: [{ name: "id", type: "integer" }],
        rows: [[1], [2]],
        truncated: false,
        truncatedBy: null,
        origin: "source",
        ageSeconds: null,
        durationMs: 5,
      };
      await files.put(
        key,
        new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, response })),
      );
      await db.insert(queryJob).values({
        id,
        workspaceId,
        userId: actor.userId,
        origin: "editor",
        connectionId,
        status: "succeeded",
        requestVersion: 1,
        resultKey: key,
        finishedAt: sql`now()`,
        expiresAt: sql`now() + interval '1 hour'`,
      });
      return id;
    };
    // A connection without policies: as before.
    const open = await getQueryJob(
      makeDeps(),
      beto,
      workspaceId,
      await insertV1(beto, openConnection),
    );
    expect(open.result?.rows).toEqual([[1], [2]]);
    // One with policies: it is not known with which decision it was built, and Beto does not see
    // the whole connection.
    const closed = await failure(
      getQueryJob(makeDeps(), beto, workspaceId, await insertV1(beto, wholeConnection)),
    );
    expect(toPublicError(closed)).toMatchObject({
      code: "conflict",
      details: { reason: "access_changed" },
    });
    const forAna = await getQueryJob(
      makeDeps(),
      ana,
      workspaceId,
      await insertV1(ana, wholeConnection),
    );
    expect(forAna.result?.rows).toEqual([[1], [2]]);
  });

  it("la consulta guardada lleva la versión de su forma", async () => {
    const { jobId } = await submitQueryJob(
      makeDeps(),
      beto,
      workspaceId,
      published(protectedWhole),
    );
    expect((await rowOf(jobId)).requestVersion).toBe(QUERY_JOB_REQUEST_VERSION);
    // It went up from 4 to 5 with the page it is asked through (ADR 0183), and from 5 to 6 with the calculated
    // columns of what runs (ADR 0520).
    expect(QUERY_JOB_REQUEST_VERSION).toBe(6);
  });
});
