/**
 * The period comparison end to end (task 7 of F2, ADR 0162): the query engine and its real cache,
 * the Postgres connector and a real Postgres, which filters the range it is asked for. What is
 * tested:
 *
 * - the same dataset is asked with the range shifted and the series are left aligned;
 * - the relative range is resolved once, with the workspace zone;
 * - against another measure there is no second query;
 * - an own calendar is read with the access of whoever asks, even if it is on another connection;
 * - nothing is read from another workspace or from a connection nobody named;
 * - if the dataset or access change between the two queries, it does not compare.
 *
 * The stores and sales are made up. The figures are calculated by hand.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPostgresConnector, POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createReaderAccount, type ReaderAccount } from "@mixto/connector-postgres/testing";
import {
  type AnyConnector,
  type Connector,
  type ConnectorSession,
  createConnectorRegistry,
} from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import {
  type Actor,
  type ComparisonAlignment,
  createLogger,
  createSecretBox,
  type DatasetParameter,
  emptyDatasetDefinition,
  isAppError,
  OWNER_ROLE,
  type PageShape,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { comparisonRule, type Database, datasetVersion, queryRun, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createDiskFileStore, createPostgresCache, createResultCache } from "@mixto/platform";
import { type PageCompare, resultMemoryBytes } from "@mixto/query";
import type { WidgetData, WidgetResult } from "@mixto/widgets";
import { mockRegistry } from "@mixto/widgets/testing";
import { comparedName } from "@mixto/widgets-kit/compared-name";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setDatasetCachePolicy } from "./cache-settings";
import { createComparisonRule } from "./comparison-rules";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { datePattern } from "./dataset-dates";
import {
  createDataset,
  deleteDataset,
  openDraft,
  publishVersion,
  saveDraft,
  saveVersion,
} from "./datasets";
import { groupWidgets, pageDataProvider } from "./page-data";
import { openPageData } from "./page-viewer";
import { createPage, publishPageVersion } from "./pages";
import { runBodySchema, runResultSchema } from "./query-api";
import {
  type ComparedOutcome,
  type ComparedQueryDeps,
  type ComparedQueryRequest,
  type ComparedShapeRequest,
  runComparedQuery,
} from "./query-compare";
import { fingerprintKey, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";
import { RoomFull } from "./worker-pool";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);
/** The comparison runs in the shapes thread (ADR 0264): the tests pass it one of their own. */
const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: COMPILED,
});
afterAll(() => runner.close());

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const LIMITS = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 9,
};

/** The test workspace zone, five or more hours behind UTC. It is a test datum. */
const ZONE = "America/Lima";
/** 1 April in UTC; still 31 March in the workspace zone. */
const NOW = new Date("2031-04-01T02:00:00Z");

/** A schema per origin: the same table with different data. */
const SCHEMAS = { main: "cmp_principal", second: "cmp_segundo", foreign: "cmp_ajeno" } as const;

let t: TestDatabase;
let db: Database;
let dir: string;
let workspaceId: string;
let otherWorkspaceId: string;
let ana: Actor;
let beto: Actor;
let carla: Actor;
/** What the source does the next time it executes, before responding. */
let duringNextQuery: (() => Promise<void>) | null = null;

/**
 * The Postgres connector, with a hook on executing: that way a test changes something between two
 * queries.
 */
function hookedConnector(): AnyConnector {
  const real = createPostgresConnector() as unknown as Connector;
  return {
    ...real,
    manifest: POSTGRES_MANIFEST,
    open: async (...args: Parameters<Connector["open"]>) => {
      const session = (await real.open(...args)) as ConnectorSession;
      const execute = session.execute?.bind(session);
      if (execute === undefined) return session;
      // The session comes frozen: it is copied instead of wrapped.
      return {
        ...session,
        execute: async (...call: Parameters<typeof execute>) => {
          const hook = duringNextQuery;
          duringNextQuery = null;
          await hook?.();
          return execute(...call);
        },
      };
    },
  } as unknown as AnyConnector;
}

/** What reaches the security log. */
const denials: { reason: unknown; userId: unknown; workspaceId: unknown }[] = [];

function makeDeps(): ComparedQueryDeps {
  const registry = createConnectorRegistry();
  registry.register(hookedConnector());
  const cache = createPostgresCache(db);
  return {
    db,
    securityLog: {
      registerDenied: (error, who) => {
        if (!isAppError(error)) throw error;
        denials.push({
          reason: error.details.reason,
          userId: who.userId,
          workspaceId: who.workspaceId,
        });
      },
    },
    box,
    registry,
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    logger: createLogger({ level: "error", sink: () => undefined }),
    limits: LIMITS,
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
    now: () => NOW,
    queryCache: {
      results: createResultCache({
        cache,
        files: createDiskFileStore(dir),
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: 24 * 3600_000,
        now: () => NOW,
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs: 24 * 3600_000,
      now: () => NOW,
    },
  };
}

/** The account the connector queries with. */
let reader: ReaderAccount;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  reader = await createReaderAccount(t.url);
  dir = await mkdtemp(join(tmpdir(), "mixto-comparacion-"));
  for (const [source, schema] of Object.entries(SCHEMAS)) {
    // `main`: March adds up 100 + 50 + 7 = 157; February, 80 + 20 = 100. The others, figures that
    // stand out.
    const factor = source === "main" ? 1 : source === "second" ? 1000 : 1_000_000;
    await db.$client.query(
      `create schema ${schema};
       create table ${schema}.ventas (dia date, tienda text, region text, monto numeric(14,2), meta numeric(14,2));
       insert into ${schema}.ventas values
         ('2031-03-01','alfa','norte',${100 * factor},90),
         ('2031-03-28','beta','sur',${50 * factor},100),
         ('2031-03-31','alfa','norte',${7 * factor},0),
         ('2031-02-01','alfa','norte',${80 * factor},1),
         ('2031-02-28','beta','sur',${20 * factor},1),
         ('2031-01-31','alfa','norte',${5 * factor},1),
         ('2030-04-22','alfa','norte',${40 * factor},1),
         ('2030-04-23','alfa','norte',${999 * factor},1),
         ('2030-04-24','alfa','norte',${10 * factor},1);
       create table ${schema}.calendario (dia date, contra date, region text);
       insert into ${schema}.calendario values
         ('2031-03-28','2030-04-22','norte'),
         ('2031-03-29','2030-04-24','sur')`,
    );
  }
});
afterAll(async () => {
  await t?.drop();
  await reader?.drop();
  await rm(dir, { recursive: true, force: true });
});

const PERIOD: Extract<DatasetParameter, { type: "date_range" }> = {
  name: "periodo",
  label: null,
  required: true,
  type: "date_range",
  default: { kind: "relative", preset: "this_month", days: null, previous: false },
  validation: { maxDays: null },
  // The query filters the range by `dia` (ADR 0176).
  column: "dia",
};

const salesQuery = (schema: string) =>
  `select dia, tienda, region, monto, meta from ${schema}.ventas
   where dia between {{periodo.from}} and {{periodo.to}} order by dia`;

interface Made {
  readonly datasetId: string;
  readonly connectionId: string;
}

async function connectionFor(actor: Actor, space: string, name: string): Promise<string> {
  const url = new URL(t.url);
  const created = await createConnection(roomy(makeDeps()), actor, {
    workspaceId: space,
    name,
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
  return created.id;
}

async function dataset(
  actor: Actor,
  space: string,
  connectionId: string,
  query: string,
  parameters: DatasetParameter[],
  columns: ReturnType<typeof plainColumn>[],
): Promise<string> {
  const created = await createDataset({ db }, actor, {
    workspaceId: space,
    connectionId,
    name: `Datos ${uuidv7().slice(-10)}`,
    query,
    definition: { ...emptyDatasetDefinition(), parameters, columns },
  });
  await saveVersion({ db }, actor, { workspaceId: space, datasetId: created.id, publish: true });
  await setDatasetCachePolicy(
    { db, installation: { kind: "none" } },
    actor,
    { workspaceId: space, datasetId: created.id },
    { kind: "duration", seconds: 3600 },
  );
  return created.id;
}

const salesColumns = () => [
  plainColumn("dia", "date"),
  plainColumn("tienda", "text"),
  plainColumn("region", "text"),
  plainColumn("monto", "decimal"),
  plainColumn("meta", "decimal"),
];
const calendarColumns = () => [
  plainColumn("dia", "date"),
  plainColumn("contra", "date"),
  plainColumn("region", "text"),
];

async function sales(
  actor: Actor,
  space: string,
  source: keyof typeof SCHEMAS,
  parameter: DatasetParameter = PERIOD,
): Promise<Made> {
  const connectionId = await connectionFor(actor, space, `Fuente ${source} ${uuidv7().slice(-6)}`);
  const datasetId = await dataset(
    actor,
    space,
    connectionId,
    salesQuery(SCHEMAS[source]),
    [parameter],
    salesColumns(),
  );
  return { datasetId, connectionId };
}

async function calendarDataset(
  actor: Actor,
  space: string,
  connectionId: string,
  source: keyof typeof SCHEMAS = "main",
): Promise<string> {
  return dataset(
    actor,
    space,
    connectionId,
    `select dia, contra, region from ${SCHEMAS[source]}.calendario order by dia`,
    [],
    calendarColumns(),
  );
}

let main: Made;

beforeEach(async () => {
  duringNextQuery = null;
  denials.length = 0;
  await db.execute(sql`truncate query_job, query_slot, cache_entry`);
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  otherWorkspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  await db.update(workspace).set({ timezone: ZONE }).where(eq(workspace.id, workspaceId));
  const person = async (space: string, name: string, role: string) =>
    addMember(db, space, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person(workspaceId, "ana", OWNER_ROLE);
  beto = await person(workspaceId, "beto", "editor");
  carla = await person(otherWorkspaceId, "carla", OWNER_ROLE);
  main = await sales(ana, workspaceId, "main");
});

// ── Requests ───────────────────────────────────────────────────────────────────────────

const PATH = "/widgets/0/data/compare";
const SUM = { name: "total", agg: "sum", field: "monto" } as const;
const kpi = (against?: PageCompare["against"], path = PATH): ComparedShapeRequest => ({
  shape: { shape: { measures: [SUM] }, slots: { value: ["total"] } },
  ...(against === undefined ? {} : { compare: { spec: { against }, path } }),
});
const byDay = (against: PageCompare["against"]): ComparedShapeRequest => ({
  shape: {
    shape: { groupBy: ["dia"], measures: [SUM], sort: [{ field: "dia", direction: "asc" }] },
    slots: { x: ["dia"], y: ["total"] },
  },
  compare: { spec: { against }, path: PATH },
});

const MARCH = { kind: "fixed", from: "2031-03-01", to: "2031-03-31" };
const FEBRUARY = { kind: "fixed", from: "2031-02-01", to: "2031-02-28" };
const monthBefore = { kind: "shift", amount: 1, unit: "month" } as const;

function ask(
  results: Record<string, ComparedShapeRequest>,
  over: Partial<ComparedQueryRequest> = {},
  who: Actor = ana,
  space = workspaceId,
) {
  return runComparedQuery(makeDeps(), who, space, {
    runner,
    datasetId: main.datasetId,
    params: { periodo: MARCH },
    results: new Map(Object.entries(results)),
    variables: {},
    pageRules: new Set(["comercial"]),
    ...over,
  });
}

function summary(outcome: ComparedOutcome | undefined) {
  if (outcome === undefined || !outcome.ok) {
    return { error: outcome?.ok === false ? outcome.error.details : "sin resultado" };
  }
  const comparison = outcome.comparison;
  return {
    rows: outcome.result.rows,
    ...(comparison === null
      ? { comparison: null }
      : comparison.ok
        ? {
            compared: comparison.comparison.values.map((row) => row[0]),
          }
        : {
            failed: {
              code: comparison.error.code,
              problems: comparison.error.details.problems,
            },
          }),
  };
}

const failedWith = (code: string, path: string, reason: string, params: object = {}) => ({
  code,
  problems: [{ path, reason, params }],
});

const runs = async () =>
  (await db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId))).length;

const rule = (alignment: ComparisonAlignment, name = "comercial") =>
  createComparisonRule({ db }, ana, { workspaceId, name, alignment });
const calendarRule = (datasetId: string): ComparisonAlignment => ({
  kind: "calendar",
  datasetId,
  dateColumn: "dia",
  compareColumn: "contra",
});
const COMMERCIAL = { kind: "rule", name: "comercial" } as const;
const TWO_DAYS = { periodo: { kind: "fixed", from: "2031-03-28", to: "2031-03-29" } };

it("checks distinct dates, complete coverage and the weekday independently", () => {
  expect(datePattern(0, 0, 0, null, null, 0)).toBe("tooFew");
  expect(datePattern(6, 6, 1, "2032-02-29", "2032-02-29", 1)).toBe("tooFew");
  expect(datePattern(3, 3, 3, "2032-03-03", "2032-03-17", 1)).toBe("tooFew");
  expect(datePattern(4, 4, 4, "2032-02-27", "2032-03-01", 4)).toBe("day");
  expect(datePattern(10, 10, 4, "2032-03-03", "2032-03-24", 1)).toBe("week");
  expect(datePattern(10, 10, 4, "2032-03-03", "2032-03-24", 2)).toBe("irregular");
  expect(datePattern(4, 4, 4, "2032-03-03", "2032-03-31", 1)).toBe("irregular");
  expect(datePattern(4, 4, 4, "2032-02-27", "2032-03-02", 4)).toBe("irregular");
  expect(datePattern(5, 4, 4, "2032-02-27", "2032-03-01", 4)).toBe("missing");
  expect(datePattern(5, 5, 5, null, null, null)).toBe("unavailable");
});

it("keeps a successful preview when review fails or is skipped", async () => {
  for (const skip of [false, true]) {
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: main.connectionId,
      name: uuidv7(),
      query: "select date '2032-02-28' + i as event_date from generate_series(0, 4) i",
    });
    duringNextQuery = async () => {
      duringNextQuery = async () => {
        throw new Error("Review unavailable");
      };
    };
    const result = await runQuery(makeDeps(), ana, workspaceId, {
      target: { kind: "dataset", datasetId: created.id, source: "draft" },
      origin: "editor",
      params: {},
      reviewDates: !skip,
    });
    expect(result.rows).toHaveLength(5);
    expect(result.dateSuggestions).toEqual(
      skip ? undefined : [{ column: "event_date", result: "unavailable" }],
    );
    expect(duringNextQuery === null).toBe(!skip);
    duringNextQuery = null;
  }
});

it("an agent can ask for the same review without changing the published dataset", async () => {
  const datasetId = await dataset(
    ana,
    workspaceId,
    main.connectionId,
    "select date '2032-03-03' + i * 7 as dia from generate_series(0, 4) i",
    [],
    [plainColumn("dia", "date")],
  );
  const result = await runQuery({ ...makeDeps(), agentOutput: "rows" }, ana, workspaceId, {
    target: { kind: "dataset", datasetId, source: "published" },
    origin: "agent",
    agentAnswer: { kind: "rows" },
    reviewDates: true,
    params: {},
    limits: { maxRows: 1 },
  });
  expect(result.dateSuggestions).toEqual([{ column: "dia", result: "week" }]);
  expect(result.rows).toHaveLength(1);
  expect((await openDraft({ db }, ana, { workspaceId, datasetId })).definition.columns).toEqual([
    plainColumn("dia", "date"),
  ]);
});

it("reviews the entire new draft once, beyond both the preview and its chosen range", async () => {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId: main.connectionId,
    name: "Delivery dates",
    query: `select date '2026-01-01' + i * 7 as dispatched, date '2026-01-01' + i as received,
      case when i = 12 then date '2026-03-27' else date '2026-01-01' + i * 7 end as mixed,
      now() as recorded, null::date as unknown
      from generate_series(0, 12) i cross join generate_series(1, 3) copies
      where date '2026-01-01' + i * 7 between {{periodo.from}} and {{periodo.to}}`,
    definition: { ...emptyDatasetDefinition(), parameters: [{ ...PERIOD, column: null }] },
  });
  const run = () =>
    runQuery(makeDeps(), ana, workspaceId, {
      target: { kind: "dataset", datasetId: created.id, source: "draft" },
      origin: "editor",
      reviewDates: true,
      params: { periodo: { kind: "fixed", from: "2026-01-01", to: "2026-01-15" } },
      limits: { maxRows: 2 },
    });
  const result = await run();
  expect(result.truncated).toBe(true);
  expect(runResultSchema.parse(result).dateSuggestions).toEqual([
    { column: "dispatched", result: "week" },
    { column: "received", result: "day" },
    { column: "mixed", result: "irregular" },
    { column: "recorded", result: "time" },
    { column: "unknown", result: "missing" },
  ]);
  expect(
    (await openDraft({ db }, ana, { workspaceId, datasetId: created.id })).definition.columns,
  ).toEqual([]);
  expect((await run()).dateSuggestions).toBeUndefined();
});

describe("contra otro período", () => {
  it("pide el mismo dataset con el rango desplazado y compara total y serie", async () => {
    const response = await ask({ total: kpi(monthBefore), dias: byDay(monthBefore) });
    // March: 100 + 50 + 7. Whole February: 80 + 20; 31 January is left out.
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["157.00"]],
      compared: ["100.00"],
    });
    expect(summary(response.results.get("dias"))).toEqual({
      rows: [
        ["2031-03-01", "100.00"],
        ["2031-03-28", "50.00"],
        ["2031-03-31", "7.00"],
      ],
      compared: ["80.00", "20.00", null],
    });
    const total = response.results.get("total");
    expect(total?.ok && total.comparison?.ok && total.comparison.comparison.periods).toEqual({
      current: { from: "2031-03-01", to: "2031-03-31" },
      comparison: { from: "2031-02-01", to: "2031-02-28" },
      inProgress: true,
    });
    // Two shapes with the same comparison: one query per period.
    expect(await runs()).toBe(2);
  });

  it("una fórmula se compara con la misma cuenta del otro período (ADR 0274)", async () => {
    const parsed = parseFormula("[total] / COUNTROWS() * @factor", {
      kind: "dataset",
      isMeasure: (name) => name === SUM.name,
    });
    if (!parsed.ok) throw new Error(parsed.problem.reason);
    const shape = {
      shape: {
        measures: [SUM],
        calculated: [{ name: "por_fila", op: "formula" as const, formula: parsed.formula }],
      },
      slots: { value: ["por_fila"] },
    };
    const response = await ask(
      { cifra: { shape, compare: { spec: { against: monthBefore }, path: PATH } } },
      { variables: { factor: 10 }, variableTypes: { factor: "number" } },
    );
    const outcome = response.results.get("cifra");
    if (!outcome?.ok || !outcome.comparison?.ok) throw new Error("La fórmula no se comparó");
    // March: 157 in three sales. February: 100 in two.
    expect(Number(outcome.result.rows[0]?.[0])).toBeCloseTo(1570 / 3, 6);
    expect(outcome.comparison.comparison.values.map((row) => Number(row[0]))).toEqual([500]);
  });

  it("COMPARED y CHANGE en una fórmula dan lo del SQL escrito a mano (ADR 0283)", async () => {
    const formula = (name: string, text: string) => {
      const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
      if (!parsed.ok) throw new Error(parsed.problem.reason);
      return { name, op: "formula" as const, formula: parsed.formula };
    };
    const calculated = [
      formula("antes", "COMPARED(SUM([monto]))"),
      formula("cambio", "CHANGE(SUM([monto]))"),
    ];
    const shapes = (against: PageCompare["against"]): Record<string, ComparedShapeRequest> => ({
      total: {
        shape: { shape: { groupBy: [], calculated }, slots: { value: ["antes", "cambio"] } },
        compare: { spec: { against }, path: PATH },
      },
      tiendas: {
        shape: {
          shape: {
            groupBy: ["tienda"],
            measures: [SUM],
            calculated,
            sort: [{ field: "cambio", direction: "desc" }],
          },
          slots: { x: ["tienda"], y: ["total", "antes", "cambio"] },
        },
        compare: { spec: { against }, path: PATH },
      },
    });
    const response = await ask(shapes(monthBefore));
    const byHand = await db.$client.query<{ tienda: string | null; ahora: string; antes: string }>(
      `select tienda,
              sum(monto) filter (where dia between '2031-03-01' and '2031-03-31') as ahora,
              sum(monto) filter (where dia between '2031-02-01' and '2031-02-28') as antes
       from ${SCHEMAS.main}.ventas group by grouping sets ((tienda), ())`,
    );
    /** The figures as number; the store, as it comes. */
    const numbers = (row: readonly unknown[] | undefined, from = 0) =>
      (row ?? []).map((value, at) =>
        at < from || value === null || typeof value !== "string" ? value : Number(value),
      );
    const change = (now: number, before: number | null) =>
      before === null || before === 0 ? null : (now - before) / Math.abs(before);
    const whole = byHand.rows.find((row) => row.tienda === null);
    const total = response.results.get("total");
    if (!total?.ok || whole === undefined) throw new Error("El total no salió");
    const [antes, cambio] = numbers(total.result.rows[0]);
    expect(antes).toBe(Number(whole.antes));
    expect(cambio).toBeCloseTo(change(Number(whole.ahora), Number(whole.antes)) ?? Number.NaN, 12);
    const stores = response.results.get("tiendas");
    if (!stores?.ok) throw new Error("Las tiendas no salieron");
    const expected = byHand.rows
      .filter((row) => row.tienda !== null && row.ahora !== null)
      .map((row) => {
        const before = row.antes === null ? null : Number(row.antes);
        return [row.tienda, Number(row.ahora), before, change(Number(row.ahora), before)];
      });
    const got = stores.result.rows.map((row) => numbers(row, 1));
    expect(got).toHaveLength(expected.length);
    for (const row of got) {
      const want = expected.find((one) => one[0] === row[0]);
      expect(want, String(row[0])).toBeDefined();
      expect(row.slice(0, 3)).toEqual(want?.slice(0, 3));
      if (want?.[3] === null) expect(row[3]).toBeNull();
      else expect(row[3]).toBeCloseTo(Number(want?.[3]), 12);
    }
    // Ordered by the variation, from largest to smallest; what has nothing to compare with, at the
    // end.
    const changes = got.map((row) => row[3]);
    const present = changes.filter((one): one is number => typeof one === "number");
    expect(present).toEqual([...present].sort((a, b) => b - a));
    expect(changes.slice(present.length).every((one) => one === null)).toBe(true);

    // Without choosing what to compare with, the figure arrives empty and why is said.
    const toggle = { kind: "variable", name: "alternador" } as const;
    const off = await ask(shapes(toggle), { variables: { alternador: null } });
    const plain = off.results.get("total");
    if (!plain?.ok) throw new Error("El total sin comparar no salió");
    expect(plain.result.rows).toEqual([[null, null]]);
    expect(plain.result.notices).toEqual([
      { code: "comparison_required", field: "antes" },
      { code: "comparison_required", field: "cambio" },
    ]);
  });

  it("un dataset guardado en la versión 2 sigue abriendo: compara el total y niega la serie", async () => {
    const old = await sales(ana, workspaceId, "main");
    // What version 2 left saved: the range without a column.
    const rangeV2 = {
      name: "periodo",
      label: null,
      required: true,
      type: "date_range",
      default: { kind: "relative", preset: "this_month", days: null, previous: false },
      validation: { maxDays: null },
    };
    // A saved version is not changed: another is written, as the previous app left it, and
    // published through the app.
    const [row] = await db
      .insert(datasetVersion)
      .values({
        workspaceId,
        datasetId: old.datasetId,
        number: 2,
        queryText: salesQuery(SCHEMAS.main),
        definition: {
          schemaVersion: 2,
          parameters: [rangeV2],
          // The columns of back then said neither currency nor unit.
          columns: salesColumns().map(({ currency: _currency, unit: _unit, ...column }) => column),
        },
      })
      .returning();
    await publishVersion({ db }, ana, {
      workspaceId,
      datasetId: old.datasetId,
      versionId: row?.id ?? "",
    });
    const response = await ask(
      { total: kpi(monthBefore), dias: byDay(monthBefore) },
      { datasetId: old.datasetId },
    );
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["157.00"]],
      compared: ["100.00"],
    });
    // The series comes out the same, without comparison: it cannot be proved that `dia` is what
    // filters.
    expect(summary(response.results.get("dias"))).toEqual({
      rows: [
        ["2031-03-01", "100.00"],
        ["2031-03-28", "50.00"],
        ["2031-03-31", "7.00"],
      ],
      failed: failedWith("validation_failed", PATH, "date_dimension_unproven", { name: "dia" }),
    });
  });

  it("«este mes» se resuelve una vez, con la zona del espacio, y viaja fijo", async () => {
    // In UTC it is already April; in the workspace zone it is still 31 March.
    const response = await ask({ total: kpi({ kind: "previous_period" }) }, { params: {} });
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["157.00"]],
      compared: ["100.00"],
    });
  });

  it("si la medianoche pasa en medio del pedido, las dos consultas siguen hablando del mismo mes", async () => {
    // The first clock reading is still March in the workspace zone; the others, April already.
    let reads = 0;
    const deps = makeDeps();
    const response = await runComparedQuery(
      { ...deps, now: () => (reads++ === 0 ? NOW : new Date("2031-04-01T12:00:00Z")) },
      ana,
      workspaceId,
      {
        runner,
        datasetId: main.datasetId,
        params: {},
        results: new Map([["total", kpi({ kind: "previous_period" })]]),
        variables: {},
        pageRules: new Set(),
      },
    );
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["157.00"]],
      compared: ["100.00"],
    });
  });

  it("la variable de comparación decide, y sin elegir no hay segunda consulta", async () => {
    const toggle = { kind: "variable", name: "alternador" } as const;
    const off = await ask({ total: kpi(toggle) }, { variables: { alternador: null } });
    expect(summary(off.results.get("total"))).toEqual({ rows: [["157.00"]], comparison: null });
    expect(await runs()).toBe(1);
  });

  it("contra otra medida del mismo resultado no hay segunda consulta", async () => {
    const request: ComparedShapeRequest = {
      shape: {
        shape: {
          measures: [SUM, { name: "metas", agg: "sum", field: "meta" }],
        },
        slots: { value: ["total"] },
        compare: { against: { kind: "measure", field: "metas" } },
      },
      compare: { spec: { against: { kind: "measure", field: "metas" } }, path: PATH },
    };
    const response = await ask({ total: request });
    // March goals: 90 + 100 + 0 = 190.
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["157.00", "190.00"]],
      compared: ["190.00"],
    });
    expect(await runs()).toBe(1);
  });

  it("un rango que el dataset no admite es un error de la comparación, y lo actual llega igual", async () => {
    const limited = await sales(ana, workspaceId, "main", {
      ...PERIOD,
      validation: { maxDays: 28 },
    });
    // February (28 days) gets in; against whole January (31) no.
    const response = await ask(
      { total: kpi(monthBefore) },
      { datasetId: limited.datasetId, params: { periodo: FEBRUARY } },
    );
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["100.00"]],
      failed: failedWith("validation_failed", PATH, "comparison_range_rejected", {
        problem: "range_too_long",
        from: "2031-01-01",
        to: "2031-01-31",
      }),
    });
  });

  it("sin un parámetro de rango no se adivina qué desplazar", async () => {
    const connectionId = await connectionFor(ana, workspaceId, "Sin rango");
    const flat = await dataset(
      ana,
      workspaceId,
      connectionId,
      `select dia, tienda, region, monto, meta from ${SCHEMAS.main}.ventas`,
      [],
      salesColumns(),
    );
    const response = await ask({ total: kpi(monthBefore) }, { datasetId: flat, params: {} });
    expect(summary(response.results.get("total"))).toMatchObject({
      failed: failedWith("validation_failed", PATH, "range_param_missing"),
    });
    expect(await runs()).toBe(1);
  });
});

describe("con más filas que el tope, lo resume la fuente (ADR 0312)", () => {
  /** The same request with room for every row and with a cap neither period fits under. */
  async function both(
    results: Record<string, ComparedShapeRequest>,
    maxRows: number,
    over: Partial<ComparedQueryRequest> = {},
    who: Actor = ana,
  ) {
    const compare = async (limit: number) => {
      const deps = makeDeps();
      const response = await runComparedQuery(
        { ...deps, limits: { ...deps.limits, maxRows: limit } },
        who,
        workspaceId,
        {
          runner,
          datasetId: main.datasetId,
          params: { periodo: MARCH },
          results: new Map(Object.entries(results)),
          variables: {},
          pageRules: new Set(["comercial"]),
          ...over,
        },
      );
      return Object.fromEntries(
        Object.keys(results).map((name) => [name, summary(response.results.get(name))]),
      );
    };
    return { whole: await compare(LIMITS.maxRows), summarized: await compare(maxRows) };
  }
  /** Decimals travel as text: «100.00» and «100» are the same number. */
  const numbers = (value: unknown): unknown =>
    JSON.parse(
      JSON.stringify(value, (_, one) =>
        typeof one === "string" && /^-?\d+(\.\d+)?$/.test(one) ? Number(one) : one,
      ),
    );
  const compared = (
    shape: PageShape,
    value: string[],
    against: PageCompare["against"] = monthBefore,
  ): ComparedShapeRequest => ({
    shape: { shape, slots: { value } },
    compare: { spec: { against }, path: PATH },
  });

  it("a page inherits the weekly dataset column unless the result overrides it", async () => {
    const datasetId = await dataset(
      ana,
      workspaceId,
      main.connectionId,
      `select dia, monto::numeric(14,2) as monto
       from (values (date '2026-03-09', 10), (date '2026-03-16', 10), (date '2026-03-23', 10),
                    (date '2025-03-10', 5), (date '2025-03-17', 5), (date '2025-03-24', 5)) points(dia, monto)
       cross join generate_series(1, 10)
       where dia between {{periodo.from}} and {{periodo.to}}`,
      [PERIOD],
      [{ ...plainColumn("dia", "date"), dateUnit: "week" }, plainColumn("monto", "decimal")],
    );
    const series = (unit?: PageCompare["unit"]): ComparedShapeRequest => ({
      shape: {
        shape: { groupBy: ["dia"], measures: [SUM], sort: [{ field: "dia", direction: "asc" }] },
        slots: { value: ["total"], axis: ["dia"] },
      },
      compare: { spec: { against: { kind: "previous_year" }, unit }, path: PATH },
    });
    const { whole, summarized } = await both(
      { inherited: series(), daily: series("day"), weekly: series("week") },
      5,
      { datasetId, params: { periodo: { kind: "fixed", from: "2026-03-01", to: "2026-03-31" } } },
    );
    expect(numbers(summarized)).toEqual(numbers(whole));
    expect(numbers(whole)).toMatchObject({
      inherited: { compared: [50, 50, 50] },
      daily: { compared: [null, null, null] },
      weekly: { compared: [50, 50, 50] },
    });
  });

  it("the declared unit survives source aggregation and the shape thread", async () => {
    const datasetId = await dataset(
      ana,
      workspaceId,
      main.connectionId,
      `select dia, monto::numeric(14,2) as monto
       from (values (date '2026-03-09', 10), (date '2026-03-16', 10), (date '2026-03-23', 10),
                    (date '2025-03-10', 5), (date '2025-03-17', 5), (date '2025-03-24', 5)) points(dia, monto)
       cross join generate_series(1, 10)
       where dia between {{periodo.from}} and {{periodo.to}}`,
      [PERIOD],
      [plainColumn("dia", "date"), plainColumn("monto", "decimal")],
    );
    const series = (unit?: PageCompare["unit"]): ComparedShapeRequest => ({
      shape: {
        shape: { groupBy: ["dia"], measures: [SUM], sort: [{ field: "dia", direction: "asc" }] },
        slots: { value: ["total"], axis: ["dia"] },
      },
      compare: { spec: { against: { kind: "previous_year" }, unit }, path: PATH },
    });
    const { whole, summarized } = await both(
      { legacy: series(), daily: series("day"), weekly: series("week") },
      5,
      { datasetId, params: { periodo: { kind: "fixed", from: "2026-03-01", to: "2026-03-31" } } },
    );
    expect(numbers(summarized)).toEqual(numbers(whole));
    expect(numbers(whole)).toMatchObject({
      legacy: { compared: [null, null, null] },
      daily: { compared: [null, null, null] },
      weekly: { compared: [50, 50, 50] },
    });
  });

  /** Stores with sales in both periods, only in one and only in the other, and one without a name. */
  async function manySales(): Promise<string> {
    const schema = SCHEMAS.main;
    await db.$client.query(
      `create table if not exists ${schema}.muchas as
         select dia::date as dia,
                case when n = 7 then null else 'tienda ' || n end as tienda,
                (n * 10 + extract(day from dia))::numeric(14,2) / 3 as monto,
                n * 5::numeric(14,2) as meta
         from generate_series(date '2031-02-01', date '2031-03-31', interval '1 day') as dia,
              generate_series(1, 12) as n,
              -- February, with two sales per store and day: only that period goes over some caps.
              generate_series(1, case when dia < date '2031-03-01' then 2 else 1 end) as venta
         where not (n = 3 and dia >= date '2031-03-01') and not (n = 11 and dia < date '2031-03-01')`,
    );
    return dataset(
      ana,
      workspaceId,
      main.connectionId,
      `select dia, tienda, monto, meta from ${schema}.muchas
       where dia between {{periodo.from}} and {{periodo.to}}`,
      [PERIOD],
      [
        plainColumn("dia", "date"),
        plainColumn("tienda", "text"),
        plainColumn("monto", "decimal"),
        plainColumn("meta", "decimal"),
      ],
    );
  }
  const AVERAGE = { name: "medio", agg: "avg", field: "monto" } as const;
  const STORES = { name: "tiendas", agg: "count_distinct", field: "tienda" } as const;

  const byStore = (count: number, rest: boolean): PageShape => ({
    groupBy: ["tienda"],
    measures: [SUM, AVERAGE],
    sort: [{ field: "total", direction: "desc" }],
    limit: { count, rest },
  });
  const twoCuts: PageShape = {
    groupBy: ["dia", "tienda"],
    measures: [SUM],
    sort: [
      { field: "tienda", direction: "asc" },
      { field: "dia", direction: "asc" },
    ],
  };
  const cutByAmount = (count: number): PageShape => ({
    ...twoCuts,
    sort: [{ field: "total", direction: "desc" }],
    limit: { count, rest: true },
  });
  const SHAPES: Record<string, ComparedShapeRequest> = {
    total: compared({ measures: [SUM, AVERAGE, STORES] }, ["total", "medio", "tiendas"]),
    tiendas: compared(
      {
        groupBy: ["tienda"],
        measures: [SUM, AVERAGE],
        sort: [{ field: "tienda", direction: "asc" }],
      },
      ["total", "medio"],
    ),
    primeras: compared(byStore(3, false), ["total"]),
    // The store without a name is the sixth: here it stays, and there it is in the rest.
    resto_con_vacia: compared(byStore(7, true), ["total", "medio"]),
    resto_sin_vacia: compared(byStore(3, true), ["total", "medio"]),
    dias: byDay(monthBefore),
    filtrada: compared(
      {
        filters: [{ field: "tienda", op: "ne", value: { kind: "value", value: "tienda 12" } }],
        measures: [SUM],
      },
      ["total"],
    ),
    medida: compared({ measures: [SUM, { ...SUM, name: "tope", field: "meta" }] }, ["total"], {
      kind: "measure",
      field: "tope",
    }),
    nada: compared(
      {
        filters: [{ field: "tienda", op: "eq", value: { kind: "value", value: "ninguna" } }],
        measures: [SUM],
      },
      ["total"],
    ),
    sin_grupos: compared(
      {
        filters: [{ field: "tienda", op: "eq", value: { kind: "value", value: "ninguna" } }],
        groupBy: ["tienda"],
        measures: [SUM],
      },
      ["total"],
    ),
  };

  /** With two cuts, 341 groups in March and 308 in February. */
  const BY_DAY_AND_STORE: Record<string, ComparedShapeRequest> = {
    dias_y_tiendas: compared(twoCuts, ["total"]),
    resto_por_dia: compared(cutByAmount(30), ["total"]),
  };

  it.each([
    ["ninguno de los dos períodos cabe", 40, SHAPES],
    ["solo el otro período no cabe", 400, { ...SHAPES, ...BY_DAY_AND_STORE }],
  ])(
    "cada forma da las mismas cifras que con todas sus filas en memoria: %s",
    async (_, cap, shapes) => {
      const datasetId = await manySales();
      const { whole, summarized } = await both(shapes, cap, { datasetId });
      // And they are figures, not two equal failures.
      for (const [name, one] of Object.entries(whole)) {
        expect([name, "compared" in one]).toEqual([name, true]);
      }
      expect(numbers(summarized)).toEqual(numbers(whole));
    },
  );

  it.each([
    ["the summary of a period", "source"],
    ["pairing the two summaries", "pair"],
  ])(
    "if there is no room for %s, it waits its turn and gives the same (ADR 0309)",
    // Four whole comparisons over the source, with workers: more than the default on a loaded machine.
    { timeout: 30_000 },
    async (_, stage) => {
      const datasetId = await manySales();
      const calm = await both(SHAPES, 40, { datasetId });
      const seen = { refused: 0, withRoom: 0 };
      /** The first job of that stage finds the room taken, as when another widget has it. */
      class Taken extends ShapeRunner {
        override run(...[job, owner, signal, place]: Parameters<ShapeRunner["run"]>) {
          if (job.shapes.some(([name]) => name === stage)) {
            if (seen.refused === 0) {
              seen.refused += 1;
              const needed = resultMemoryBytes(job.input);
              return Promise.reject(new RoomFull("shape_person_rows_full", needed, { max: 96 }));
            }
            if (place?.ticket !== undefined) seen.withRoom += 1;
          }
          return super.run(job, owner, signal, place);
        }
      }
      const pool = shapePoolOf({ INSTALLATION_SIZE: "small" });
      const taken = new Taken({ ...pool, workerOptions: COMPILED });
      try {
        expect(await both(SHAPES, 40, { datasetId, runner: taken })).toEqual(calm);
        expect(seen.refused).toBe(1);
        expect(seen.withRoom).toBeGreaterThan(0);
        expect(taken.reservedBytes()).toBe(0);
      } finally {
        await taken.close();
      }
    },
  );

  it("contra un período sin una sola fila, cada figura queda sin dato y no en cero", async () => {
    const datasetId = await manySales();
    const { whole, summarized } = await both(
      { total: kpi(monthBefore), primeras: compared(byStore(2, true), ["total"]) },
      40,
      { datasetId, params: { periodo: FEBRUARY } },
    );
    expect(numbers(summarized)).toEqual(numbers(whole));
    expect(summarized.total).toMatchObject({ compared: [null] });
    expect(summarized.primeras).toMatchObject({ compared: [null, null, null] });
  });

  it("con el día agrupado por semana o por mes, da lo mismo que con cada fila (ADR 0332)", async () => {
    const datasetId = await manySales();
    const by = (level: "week" | "month"): ComparedShapeRequest => ({
      shape: {
        shape: {
          groupBy: [{ field: "dia", level }],
          measures: [SUM],
          sort: [{ field: "dia", direction: "asc" }],
        },
        slots: { x: ["dia"], y: ["total"] },
      },
      compare: { spec: { against: monthBefore }, path: PATH },
    });
    const { whole, summarized } = await both(
      { semanas: by("week"), meses: by("month") },
      // Neither March, 372 rows, nor February, 672, fit.
      100,
      { datasetId },
    );
    expect(numbers(summarized)).toEqual(numbers(whole));
    // March of 2031 starts on a Saturday: it takes six weeks from Monday.
    expect(summarized.semanas).toHaveProperty("compared.length", 6);
    expect(summarized.meses).toHaveProperty("compared.length", 1);
  });

  it("con un calendario de parejas salteadas, solo entran las fechas del calendario", async () => {
    const datasetId = await manySales();
    const schema = SCHEMAS.main;
    // Every day of 1 to 20 March, with 1 to 10 and 15 to 24 February: 11 to 14 stay out.
    await db.$client.query(
      `create table if not exists ${schema}.salteado as
         select (date '2031-03-01' + n) as dia,
                (date '2031-02-01' + n + case when n >= 10 then 4 else 0 end) as contra
         from generate_series(0, 19) as n`,
    );
    const calendar = await dataset(
      ana,
      workspaceId,
      main.connectionId,
      `select dia, contra from ${schema}.salteado`,
      [],
      [plainColumn("dia", "date"), plainColumn("contra", "date")],
    );
    await rule(calendarRule(calendar));
    const { whole, summarized } = await both(
      {
        dias: byDay(COMMERCIAL),
        dias_y_tiendas: compared(twoCuts, ["total"], COMMERCIAL),
        resto: compared(cutByAmount(25), ["total"], COMMERCIAL),
        total: kpi(COMMERCIAL),
      },
      // March, 220 rows; from 1 to 24 February, 528, of which 440 are of the calendar.
      300,
      {
        datasetId,
        params: { periodo: { kind: "fixed", from: "2031-03-01", to: "2031-03-20" } },
      },
    );
    expect(numbers(summarized)).toEqual(numbers(whole));
    expect(summarized.dias).toHaveProperty("compared");
    expect(summarized.resto).toHaveProperty("compared");
    // A total does not say its dates: it is an error in both, not a sum with days left over.
    expect(summarized.total).toMatchObject({
      failed: failedWith("validation_failed", PATH, "calendar_not_contiguous"),
    });
  });

  it("lo que la fuente no resume dice por qué, y la cifra actual llega igual", async () => {
    const datasetId = await manySales();
    const parsed = parseFormula("COMPARED([total])", {
      kind: "dataset",
      isMeasure: (name) => name === SUM.name,
    });
    if (!parsed.ok) throw new Error(parsed.problem.reason);
    const { summarized } = await both(
      {
        filas: compared({ limit: { count: 2, rest: false } }, ["monto"]),
        formula: compared(
          {
            measures: [SUM],
            calculated: [{ name: "antes", op: "formula", formula: parsed.formula }],
          },
          ["total", "antes"],
        ),
        total: kpi(monthBefore),
        ...BY_DAY_AND_STORE,
      },
      40,
      { datasetId },
    );
    // A formula that names the other period needs its rows to order and cut.
    expect(summarized.formula).toMatchObject({
      failed: failedWith("validation_failed", PATH, "comparison_truncated"),
    });
    // Without grouping, each row would be paired with one of all those of the other period.
    expect(summarized.filas).toMatchObject({
      failed: failedWith("validation_failed", PATH, "comparison_truncated"),
    });
    // More groups than the cap do not fit either, however they are calculated.
    expect(summarized.dias_y_tiendas).toMatchObject({ error: { cause: "too_many_groups" } });
    expect(summarized.resto_por_dia).toMatchObject({
      failed: failedWith("validation_failed", PATH, "comparison_truncated", {
        cause: "too_many_groups",
      }),
    });
    expect(summarized.total).toHaveProperty("compared");
  });

  it("quien ve menos filas compara las suyas, también cuando las suma la fuente", async () => {
    const datasetId = await manySales();
    const store = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "tienda",
      type: "text",
    });
    for (const [person, grant] of [
      [ana, { all: true as const }],
      [beto, { all: false as const, values: ["tienda 1", "tienda 2"] }],
    ] as const) {
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: store.id,
        subject: { userId: person.userId },
        grant,
      });
    }
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId,
      rows: [{ column: "tienda", attributeId: store.id }],
      columns: [{ column: "meta", class: "sensitive" }],
    });
    const shapes = {
      total: kpi(monthBefore),
      meta: compared({ measures: [SUM, { ...SUM, name: "metas", field: "meta" }] }, ["metas"]),
    };
    const everyone = await both(shapes, 40, { datasetId });
    const limited = await both(shapes, 40, { datasetId }, beto);
    expect(numbers(everyone.summarized)).toEqual(numbers(everyone.whole));
    expect(numbers(limited.summarized)).toEqual(numbers(limited.whole));
    // Two stores by hand: (10 + 20) a day plus twice the day of the month, over three. March, 31
    // days; February, 28 with two sales each. The target is not theirs to see.
    expect(numbers(limited.summarized)).toEqual({
      total: { rows: [[(30 * 31 + 2 * 496) / 3]], compared: [(2 * (30 * 28 + 2 * 406)) / 3] },
      meta: { rows: [[null]], compared: [null] },
    });
    expect(everyone.whole.total).not.toEqual(limited.whole.total);
  });
});

describe("hasta el mismo punto del período (ADR 0312)", () => {
  /** 12 March, at midday in the workspace. */
  const TODAY = new Date("2031-03-12T17:00:00Z");
  const table = `${SCHEMAS.main}.avance`;

  /**
   * Sales up to 12 March and a goal for every day of both months: the usual table of a month in
   * progress.
   */
  async function inProgress(column: string | null = "dia"): Promise<string> {
    await db.$client.query(
      `create table if not exists ${table} as
         select dia::date as dia, 'tienda ' || n as tienda,
                case when dia <= date '2031-03-12'
                     then (n * 100 + extract(day from dia))::numeric(14,2) / 4 end as monto,
                (n * 90)::numeric(14,2) as meta
         from generate_series(date '2031-02-01', date '2031-03-31', interval '1 day') as dia,
              generate_series(1, 4) as n`,
    );
    return dataset(
      ana,
      workspaceId,
      main.connectionId,
      `select dia, tienda, monto, meta from ${table}
       where dia between {{periodo.from}} and {{periodo.to}}`,
      [{ ...PERIOD, column }],
      [
        plainColumn("dia", "date"),
        plainColumn("tienda", "text"),
        plainColumn("monto", "decimal"),
        plainColumn("meta", "decimal"),
      ],
    );
  }
  const upToToday = (
    { shape }: ComparedShapeRequest,
    against: PageCompare["against"] = { kind: "previous_period" },
  ): ComparedShapeRequest => ({
    shape,
    compare: { spec: { against, until: "same_point" }, path: PATH },
  });
  const goal: ComparedShapeRequest = {
    shape: { shape: { measures: [{ ...SUM, field: "meta" }] }, slots: { value: ["total"] } },
  };
  const byStore: ComparedShapeRequest = {
    shape: {
      shape: {
        groupBy: ["tienda"],
        measures: [SUM],
        sort: [{ field: "total", direction: "desc" }],
        limit: { count: 2, rest: true },
      },
      slots: { x: ["tienda"], y: ["total"] },
    },
  };
  const askToday = (
    results: Record<string, ComparedShapeRequest>,
    datasetId: string,
    maxRows: number = LIMITS.maxRows,
    params: object = { periodo: MARCH },
  ) => {
    const deps = makeDeps();
    return runComparedQuery(
      { ...deps, now: () => TODAY, limits: { ...deps.limits, maxRows } },
      ana,
      workspaceId,
      {
        runner,
        datasetId,
        params,
        results: new Map(Object.entries(results)),
        variables: {},
        pageRules: new Set(["comercial"]),
      },
    );
  };
  /** The sum of a stretch, written by hand. */
  const sumOf = async (from: string, to: string, more = "") =>
    Number(
      (
        await db.$client.query(
          `select sum(monto) as total from ${table} where dia between '${from}' and '${to}' ${more}`,
        )
      ).rows[0]?.total,
    );

  it.each([
    ["con las filas en memoria", LIMITS.maxRows],
    ["resumido por la fuente", 30],
  ])("doce días de marzo contra los primeros doce de febrero: %s", async (_, maxRows) => {
    const datasetId = await inProgress();
    const response = await askToday(
      { total: upToToday(kpi()), tiendas: upToToday(byStore), entero: kpi(monthBefore) },
      datasetId,
      maxRows,
    );
    const read = (name: string) => {
      const got = summary(response.results.get(name));
      return "compared" in got ? got.compared?.map(Number) : got;
    };
    const wanted = await sumOf("2031-02-01", "2031-02-12");
    expect(read("total")).toEqual([wanted]);
    expect(read("tiendas")).toEqual([
      await sumOf("2031-02-01", "2031-02-12", "and tienda = 'tienda 4'"),
      await sumOf("2031-02-01", "2031-02-12", "and tienda = 'tienda 3'"),
      await sumOf("2031-02-01", "2031-02-12", "and tienda in ('tienda 1', 'tienda 2')"),
    ]);
    // Without choosing it, it is still the whole month.
    expect(read("entero")).toEqual([await sumOf("2031-02-01", "2031-02-28")]);
    expect(await sumOf("2031-02-01", "2031-02-28")).toBeGreaterThan(wanted * 2);
    const outcome = response.results.get("total");
    expect(outcome?.ok && outcome.comparison?.ok && outcome.comparison.comparison.periods).toEqual({
      current: { from: "2031-03-01", to: "2031-03-31" },
      comparison: { from: "2031-02-01", to: "2031-02-12" },
      inProgress: true,
      samePoint: true,
    });
    // Nothing else comes out than what was asked for.
    expect([...response.results.keys()]).toEqual(["total", "tiendas", "entero"]);
  });

  it.each([
    ["con las filas en memoria", LIMITS.maxRows],
    ["resumido por la fuente", 40],
  ])("una serie se compara día por día y lo que falta queda sin pareja: %s", async (_, maxRows) => {
    const datasetId = await inProgress();
    const response = await askToday({ dias: upToToday(byDay(monthBefore)) }, datasetId, maxRows);
    const got = summary(response.results.get("dias"));
    if (!("compared" in got)) throw new Error(JSON.stringify(got));
    expect(got.rows).toHaveLength(31);
    expect(got.compared?.slice(12)).toEqual(Array(19).fill(null));
    expect(got.compared?.slice(0, 12).map(Number)).toEqual(
      await Promise.all(
        Array.from({ length: 12 }, (_one, day) => {
          const date = `2031-02-${String(day + 1).padStart(2, "0")}`;
          return sumOf(date, date);
        }),
      ),
    );
  });

  it.each([
    ["con las filas en memoria", LIMITS.maxRows],
    ["resumido por la fuente", 30],
  ])("una meta ya cargada para todo el mes no se compara con doce días: %s", async (_, maxRows) => {
    const datasetId = await inProgress();
    const response = await askToday({ meta: upToToday(goal) }, datasetId, maxRows);
    const got = summary(response.results.get("meta"));
    // The figure arrives the same: 31 days of 90 + 180 + 270 + 360.
    expect("rows" in got && got.rows.map((row) => Number(row[0]))).toEqual([31 * 900]);
    expect(got).toMatchObject({
      failed: failedWith("validation_failed", PATH, "data_after_today", { date: "2031-03-12" }),
    });
  });

  // The query filters by day and the column that says its date is the week: what is loaded for the
  // rest of this week has a date that is not after today.
  it.each([
    ["con las filas en memoria", LIMITS.maxRows],
    ["resumido por la fuente", 30],
  ])("lo cargado para el resto de la semana tampoco se cuela: %s", async (_, maxRows) => {
    await inProgress();
    await db.$client.query(
      `create table if not exists ${SCHEMAS.main}.semanas as
         select dia, date_trunc('week', dia)::date as semana, tienda, monto,
                case when dia <= date '2031-03-14' then meta end as meta
         from ${table}`,
    );
    const datasetId = await dataset(
      ana,
      workspaceId,
      main.connectionId,
      `select semana, tienda, monto, meta from ${SCHEMAS.main}.semanas
       where dia between {{periodo.from}} and {{periodo.to}}`,
      [{ ...PERIOD, column: "semana" }],
      [
        plainColumn("semana", "date"),
        plainColumn("tienda", "text"),
        plainColumn("monto", "decimal"),
        plainColumn("meta", "decimal"),
      ],
    );
    const response = await askToday(
      { meta: upToToday(goal), total: upToToday(kpi()) },
      datasetId,
      maxRows,
    );
    // 14 days of goal are loaded, and today is the 12th.
    expect(summary(response.results.get("meta"))).toMatchObject({
      failed: failedWith("validation_failed", PATH, "data_after_today", { date: "2031-03-12" }),
    });
    const total = summary(response.results.get("total"));
    expect("compared" in total && total.compared?.map(Number)).toEqual([
      await sumOf("2031-02-01", "2031-02-12"),
    ]);
  });

  it("no hace falta que el dataset diga cuál es su fecha: manda el filtro de su consulta", async () => {
    const datasetId = await inProgress(null);
    const response = await askToday({ total: upToToday(kpi()), meta: upToToday(goal) }, datasetId);
    const total = summary(response.results.get("total"));
    expect("compared" in total && total.compared?.map(Number)).toEqual([
      await sumOf("2031-02-01", "2031-02-12"),
    ]);
    expect(summary(response.results.get("meta"))).toMatchObject({
      failed: failedWith("validation_failed", PATH, "data_after_today", { date: "2031-03-12" }),
    });
  });

  it("una fórmula con CHANGE se compara igual, y si no se puede llega vacía", async () => {
    const datasetId = await inProgress();
    const change = (field: string): ComparedShapeRequest => {
      const parsed = parseFormula(`CHANGE(SUM([${field}]))`, {
        kind: "dataset",
        isMeasure: () => false,
      });
      if (!parsed.ok) throw new Error(parsed.problem.reason);
      const cambio = { name: "cambio", op: "formula" as const, formula: parsed.formula };
      return {
        shape: {
          shape: { measures: [{ ...SUM, field }], calculated: [cambio] },
          slots: { value: ["total", "cambio"] },
        },
      };
    };
    const response = await askToday(
      { venta: upToToday(change("monto")), meta: upToToday(change("meta")) },
      datasetId,
    );
    const [now, before] = [
      await sumOf("2031-03-01", "2031-03-12"),
      await sumOf("2031-02-01", "2031-02-12"),
    ];
    const sales = summary(response.results.get("venta"));
    if (!("compared" in sales)) throw new Error(JSON.stringify(sales));
    expect(Number(sales.rows[0]?.[1])).toBeCloseTo((now - before) / before, 12);
    // 31 days of goal against 12 would say that it grew.
    const meta = summary(response.results.get("meta"));
    expect("rows" in meta && meta.rows.map(([value, ratio]) => [Number(value), ratio])).toEqual([
      [31 * 900, null],
    ]);
    expect(meta).toHaveProperty("failed");
  });

  it("un período terminado se compara entero, y uno que no empieza no tiene con qué", async () => {
    const datasetId = await inProgress();
    const february = await askToday({ total: upToToday(kpi()) }, datasetId, LIMITS.maxRows, {
      periodo: { kind: "fixed", from: "2031-02-10", to: "2031-02-19" },
    });
    expect(summary(february.results.get("total"))).toMatchObject({
      compared: [String((await sumOf("2031-02-01", "2031-02-09")).toFixed(16))],
    });
    const future = await askToday({ total: upToToday(kpi()) }, datasetId, LIMITS.maxRows, {
      periodo: { kind: "fixed", from: "2031-03-20", to: "2031-03-25" },
    });
    expect(summary(future.results.get("total"))).toEqual({ rows: [[null]], compared: [null] });
  });

  it("con un calendario propio solo hacen falta las fechas hasta hoy", async () => {
    const datasetId = await inProgress();
    // The calendar only reaches 15 March: for the whole month it would lack dates.
    await db.$client.query(
      `create table if not exists ${SCHEMAS.main}.corto as
         select (date '2031-03-01' + n) as dia, (date '2031-02-03' + n) as contra
         from generate_series(0, 14) as n`,
    );
    const calendar = await dataset(
      ana,
      workspaceId,
      main.connectionId,
      `select dia, contra from ${SCHEMAS.main}.corto`,
      [],
      [plainColumn("dia", "date"), plainColumn("contra", "date")],
    );
    await rule(calendarRule(calendar));
    const response = await askToday(
      { total: upToToday(kpi(), COMMERCIAL), entero: kpi(COMMERCIAL) },
      datasetId,
    );
    const got = summary(response.results.get("total"));
    expect("compared" in got && got.compared?.map(Number)).toEqual([
      await sumOf("2031-02-03", "2031-02-14"),
    ]);
    expect(summary(response.results.get("entero"))).toHaveProperty("failed");
  });
});

describe("el rango tiene que llegar a la fuente", () => {
  const ZONE_PARAM: DatasetParameter = {
    name: "zona",
    label: null,
    required: false,
    type: "text",
    default: null,
    validation: { minLength: null, maxLength: null },
  };
  /** A sales dataset whose query does not apply the range it declares. */
  const unapplied = async (where: string, parameters: DatasetParameter[]) => {
    const connectionId = await connectionFor(ana, workspaceId, `Rango ${uuidv7().slice(-6)}`);
    return dataset(
      ana,
      workspaceId,
      connectionId,
      `select dia, tienda, region, monto, meta from ${SCHEMAS.main}.ventas
       where dia >= '2031-02-01' ${where}`,
      parameters,
      salesColumns(),
    );
  };
  const NOT_APPLIED = failedWith("validation_failed", PATH, "range_param_not_applied", {
    name: "periodo",
  });

  // Without the guard, the two queries were the same: 257 against 257, «0 %, ok».
  it("una consulta que no nombra el rango no se compara, y lo actual llega igual", async () => {
    const id = await unapplied("-- and dia between {{periodo.from}} and {{periodo.to}}", [PERIOD]);
    const response = await ask({ total: kpi(monthBefore) }, { datasetId: id });
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["257.00"]],
      failed: NOT_APPLIED,
    });
  });

  it("un bloque que queda fuera por otro parámetro vacío tampoco aplica el rango", async () => {
    const id = await unapplied(
      "[[ and dia between {{periodo.from}} and {{periodo.to}} and region = {{zona}} ]]",
      [PERIOD, ZONE_PARAM],
    );
    const response = await ask({ total: kpi(monthBefore) }, { datasetId: id });
    expect(summary(response.results.get("total"))).toMatchObject({ failed: NOT_APPLIED });
    // With the other parameter chosen the block gets in, and the range with it: north, March against
    // February.
    const chosen = await ask(
      { total: kpi(monthBefore) },
      { datasetId: id, params: { periodo: MARCH, zona: "norte" } },
    );
    expect(summary(chosen.results.get("total"))).toEqual({
      rows: [["107.00"]],
      compared: ["80.00"],
    });
  });

  it("con la caché caliente tampoco: lo guardado de esa consulta no aplicó el rango", async () => {
    const id = await unapplied("-- {{periodo.from}}", [PERIOD]);
    // The other period query was already in the cache, asked without the guard.
    const february = () =>
      runQuery(makeDeps(), ana, workspaceId, {
        target: { kind: "dataset", datasetId: id, source: "published" },
        params: { periodo: FEBRUARY },
        origin: "page",
      });
    await february();
    expect((await february()).origin).toBe("cache");
    const response = await ask({ total: kpi(monthBefore) }, { datasetId: id });
    expect(summary(response.results.get("total"))).toMatchObject({ failed: NOT_APPLIED });
  });

  it("la guarda es solo del servidor: la ruta de consultas no la toma de una petición", () => {
    const body = { datasetId: main.datasetId, source: "published", params: {} };
    expect(runBodySchema.safeParse(body).success).toBe(true);
    expect(runBodySchema.safeParse({ ...body, requireParameters: [] }).success).toBe(false);
  });
});

describe("con reglas guardadas y calendario propio", () => {
  it("una regla de desplazamiento guardada", async () => {
    await rule(monthBefore);
    const response = await ask({ total: kpi(COMMERCIAL) });
    expect(summary(response.results.get("total"))).toMatchObject({
      compared: ["100.00"],
    });
  });

  it("sin la regla, un error con su ruta: nunca otra comparación", async () => {
    const response = await ask({ total: kpi(COMMERCIAL), otra: kpi(monthBefore) });
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["157.00"]],
      failed: failedWith("validation_failed", `${PATH}/against`, "rule_not_found", {
        name: "comercial",
      }),
    });
    expect(summary(response.results.get("otra"))).toMatchObject({
      compared: ["100.00"],
    });
  });

  it("el calendario puede estar en otra conexión del espacio, y de ella solo sale el calendario", async () => {
    const other = await connectionFor(ana, workspaceId, "Calendarios");
    await rule(calendarRule(await calendarDataset(ana, workspaceId, other)));
    const response = await ask({ dias: byDay(COMMERCIAL) }, { params: TWO_DAYS });
    // 28 March is compared with 22 April 2030 (40). The 29th has no sales. The 23rd, which falls
    // between the two pairs and is worth 999, does not get in.
    expect(summary(response.results.get("dias"))).toEqual({
      rows: [["2031-03-28", "50.00"]],
      compared: ["40.00"],
    });
  });

  it("un total con parejas salteadas es un error, no una suma con días de más", async () => {
    await rule(calendarRule(await calendarDataset(ana, workspaceId, main.connectionId)));
    const response = await ask({ total: kpi(COMMERCIAL) }, { params: TWO_DAYS });
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["50.00"]],
      failed: failedWith("validation_failed", PATH, "calendar_not_contiguous"),
    });
  });

  it("un calendario al que le faltan fechas dice cuáles, con su ruta", async () => {
    await rule(calendarRule(await calendarDataset(ana, workspaceId, main.connectionId)));
    const response = await ask(
      { dias: byDay(COMMERCIAL) },
      {
        params: { periodo: { kind: "fixed", from: "2031-03-29", to: "2031-03-30" } },
      },
    );
    expect(summary(response.results.get("dias"))).toMatchObject({
      failed: failedWith(
        "validation_failed",
        `${PATH}/against/calendar/dates/2031-03-30`,
        "missing_date",
        { date: "2031-03-30" },
      ),
    });
  });

  it("un calendario borrado deja la regla con un error con ruta, no una comparación vacía", async () => {
    const calendarId = await calendarDataset(ana, workspaceId, main.connectionId);
    await rule(calendarRule(calendarId));
    await deleteDataset({ db }, ana, { workspaceId, datasetId: calendarId });
    const response = await ask({ dias: byDay(COMMERCIAL) }, { params: TWO_DAYS });
    expect(summary(response.results.get("dias"))).toEqual({
      rows: [["2031-03-28", "50.00"]],
      failed: failedWith("validation_failed", `${PATH}/against/calendar`, "calendar_not_found"),
    });
  });

  /** beto sees all the sales; of the calendar, what is granted to them. */
  async function restrictCalendar(calendarId: string, values: readonly string[]) {
    const region = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "region",
      type: "text",
    });
    for (const [actor, grant] of [
      [ana, { all: true }],
      [beto, { all: false, values: [...values] }],
    ] as const) {
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: region.id,
        subject: { userId: actor.userId },
        grant,
      });
    }
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: calendarId,
      rows: [{ column: "region", attributeId: region.id }],
      columns: [],
    });
  }

  for (const [what, values] of [
    ["no ve nada del calendario", []],
    ["ve solo una parte", ["norte"]],
  ] as const) {
    it(`quien ${what} recibe sin permiso, aunque otra persona ya lo dejara en la caché`, async () => {
      const calendarId = await calendarDataset(ana, workspaceId, main.connectionId);
      await rule(calendarRule(calendarId));
      await restrictCalendar(calendarId, values);
      const full = await ask({ dias: byDay(COMMERCIAL) }, { params: TWO_DAYS });
      expect(summary(full.results.get("dias"))).toMatchObject({
        compared: ["40.00"],
      });
      const limited = await ask({ dias: byDay(COMMERCIAL) }, { params: TWO_DAYS }, beto);
      expect(summary(limited.results.get("dias"))).toEqual({
        rows: [["2031-03-28", "50.00"]],
        failed: failedWith("forbidden", `${PATH}/against/calendar`, "calendar_forbidden"),
      });
    });
  }

  it("lo negado queda en el registro de seguridad, una línea por motivo y por pedido", async () => {
    const calendarId = await calendarDataset(ana, workspaceId, main.connectionId);
    await rule(calendarRule(calendarId));
    await restrictCalendar(calendarId, []);
    await ask({ dias: byDay(COMMERCIAL) }, { params: TWO_DAYS });
    // Whoever can see it leaves no line.
    expect(denials).toEqual([]);
    await ask({ dias: byDay(COMMERCIAL), otra: byDay(COMMERCIAL) }, { params: TWO_DAYS }, beto);
    expect(denials).toEqual([{ reason: "calendar_forbidden", userId: beto.userId, workspaceId }]);
  });

  it("un calendario con una columna oculta para quien pide es sin permiso", async () => {
    const calendarId = await calendarDataset(ana, workspaceId, main.connectionId);
    await rule(calendarRule(calendarId));
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: calendarId,
      rows: [],
      columns: [{ column: "contra", class: "hidden" }],
    });
    const limited = await ask({ dias: byDay(COMMERCIAL) }, { params: TWO_DAYS }, beto);
    expect(summary(limited.results.get("dias"))).toMatchObject({
      failed: failedWith("forbidden", `${PATH}/against/calendar`, "calendar_forbidden"),
    });
  });
});

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  return "no error";
};

describe("la comparación no lee datos de otro espacio ni de otra conexión", () => {
  it("la misma consulta en otra conexión y en otro espacio no se mezcla, con la caché llena", async () => {
    const second = await sales(ana, workspaceId, "second");
    const foreign = await sales(carla, otherWorkspaceId, "foreign");
    const total = { total: kpi(monthBefore) };
    // The three stay in the cache, with the same parameters.
    const theirs = await ask(total, { datasetId: foreign.datasetId }, carla, otherWorkspaceId);
    expect(summary(theirs.results.get("total"))).toMatchObject({ rows: [["157000000.00"]] });
    const other = await ask(total, { datasetId: second.datasetId });
    expect(summary(other.results.get("total"))).toEqual({
      rows: [["157000.00"]],
      compared: ["100000.00"],
    });
    const own = await ask(total);
    expect(summary(own.results.get("total"))).toEqual({
      rows: [["157.00"]],
      compared: ["100.00"],
    });
  });

  it("un dataset de otro espacio no existe, tampoco para comparar", async () => {
    const foreign = await sales(carla, otherWorkspaceId, "foreign");
    await ask(
      { total: kpi(monthBefore) },
      { datasetId: foreign.datasetId },
      carla,
      otherWorkspaceId,
    );
    const request = { total: kpi(monthBefore) };
    expect(await codeOf(ask(request, { datasetId: foreign.datasetId }))).toBe("not_found");
    expect(
      await codeOf(ask(request, { datasetId: foreign.datasetId }, ana, otherWorkspaceId)),
    ).toBe("forbidden");
  });

  it("una regla de otro espacio con el mismo nombre no se usa", async () => {
    await createComparisonRule({ db }, carla, {
      workspaceId: otherWorkspaceId,
      name: "comercial",
      alignment: monthBefore,
    });
    const response = await ask({ total: kpi(COMMERCIAL) });
    expect(summary(response.results.get("total"))).toMatchObject({
      failed: failedWith("validation_failed", `${PATH}/against`, "rule_not_found", {
        name: "comercial",
      }),
    });
  });

  it("una regla que apunta a un calendario de otro espacio no lo lee, aunque esté en la caché", async () => {
    const theirConnection = await connectionFor(carla, otherWorkspaceId, "Ajena");
    const theirs = await calendarDataset(carla, otherWorkspaceId, theirConnection, "foreign");
    // The service does not let it be saved like this: it is written by hand, as if something had
    // left it.
    await db.insert(comparisonRule).values({
      workspaceId,
      name: "comercial",
      schemaVersion: 1,
      document: { schemaVersion: 1, alignment: calendarRule(theirs) },
    });
    const response = await ask({ dias: byDay(COMMERCIAL) }, { params: TWO_DAYS });
    expect(summary(response.results.get("dias"))).toEqual({
      rows: [["2031-03-28", "50.00"]],
      failed: failedWith("validation_failed", `${PATH}/against/calendar`, "calendar_not_found"),
    });
    const read = await db.select().from(queryRun).where(eq(queryRun.datasetId, theirs));
    expect(read).toEqual([]);
  });

  it("si el dataset cambia de conexión entre las dos consultas, no se compara", async () => {
    const other = await connectionFor(ana, workspaceId, "Destino");
    duringNextQuery = async () => {
      await db.execute(
        sql`update dataset set connection_id = ${other} where id = ${main.datasetId}`,
      );
    };
    const response = await ask({ total: kpi(monthBefore) });
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["157.00"]],
      failed: failedWith("validation_failed", PATH, "dataset_changed"),
    });
  });

  it("si se publica otra versión entre las dos consultas, no se compara", async () => {
    let published = 0;
    duringNextQuery = async () => {
      const target = { workspaceId, datasetId: main.datasetId };
      const draft = await openDraft({ db }, ana, target);
      // The new version doubles each amount: comparing it with the previous one would give a
      // made-up drop.
      await saveDraft({ db }, ana, {
        ...target,
        query: salesQuery(SCHEMAS.main).replace("monto,", "monto * 2 as monto,"),
        definition: { ...emptyDatasetDefinition(), parameters: [PERIOD], columns: salesColumns() },
        expectedRevision: draft.revision,
      });
      published = (await saveVersion({ db }, ana, { ...target, publish: true })).version.number;
    };
    const response = await ask({ total: kpi(monthBefore) });
    expect(published).toBe(2);
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["157.00"]],
      failed: failedWith("validation_failed", PATH, "dataset_changed"),
    });
  });

  it("si el acceso de quien pide cambia entre las dos consultas, no se compara", async () => {
    duringNextQuery = async () => {
      await setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: main.datasetId,
        rows: [],
        columns: [{ column: "meta", class: "hidden" }],
      });
    };
    const response = await ask({ total: kpi(monthBefore) }, {}, beto);
    expect(summary(response.results.get("total"))).toEqual({
      rows: [["157.00"]],
      failed: failedWith("validation_failed", PATH, "access_changed"),
    });
  });

  it("cada consulta lleva la decisión de acceso de quien pide", async () => {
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
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: region.id,
      subject: { userId: ana.userId },
      grant: { all: true },
    });
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: main.datasetId,
      rows: [{ column: "region", attributeId: region.id }],
      columns: [],
    });
    await ask({ total: kpi(monthBefore) });
    const limited = await ask({ total: kpi(monthBefore) }, {}, beto);
    // Only the north: March 100 + 7; February 80.
    expect(summary(limited.results.get("total"))).toMatchObject({
      rows: [["107.00"]],
      compared: ["80.00"],
    });
  });

  const hideAmount = (kind: "hidden" | "sensitive") =>
    setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: main.datasetId,
      rows: [],
      columns: [{ column: "monto", class: kind }],
    });

  it("una columna sensible para quien pide no llega ni en lo actual ni en la comparación", async () => {
    await hideAmount("sensitive");
    // Whoever does see it leaves both queries in the cache.
    const full = await ask({ total: kpi(monthBefore) });
    expect(summary(full.results.get("total"))).toMatchObject({
      rows: [["157.00"]],
      compared: ["100.00"],
    });
    const limited = await ask({ total: kpi(monthBefore) }, {}, beto);
    expect(summary(limited.results.get("total"))).toEqual({
      rows: [[null]],
      compared: [null],
    });
  });

  it("una columna oculta del dataset no existe para la forma que la mide", async () => {
    await hideAmount("hidden");
    const response = await ask({ total: kpi(monthBefore) }, {}, beto);
    expect(summary(response.results.get("total"))).toEqual({
      error: { reason: "shape_not_applicable", problem: "unknown_field", field: "monto" },
    });
  });
});

describe("una serie de instantes, contra Postgres de verdad", () => {
  /** One datum per hour in a column with zone, and a dataset that cuts days as `day` says. */
  async function hourly(day: string): Promise<string> {
    const schema = SCHEMAS.main;
    await db.$client.query(
      `create table if not exists ${schema}.eventos as
         select momento, 1::bigint as monto
         from generate_series(timestamptz '2031-03-19 00:00Z', timestamptz '2031-03-30 00:00Z',
                              interval '1 hour') as momento`,
    );
    return dataset(
      ana,
      workspaceId,
      main.connectionId,
      `select momento, monto from ${schema}.eventos
       where ${day} between {{periodo.from}} and {{periodo.to}} order by momento`,
      [{ ...PERIOD, column: "momento" }],
      [plainColumn("momento", "datetime"), plainColumn("monto", "integer")],
    );
  }
  const askHours = async (day: string) => {
    const datasetId = await hourly(day);
    const response = await ask(
      {
        horas: {
          shape: {
            shape: { groupBy: ["momento"], measures: [SUM] },
            slots: { x: ["momento"], y: ["total"] },
          },
          compare: {
            spec: { against: { kind: "shift", amount: 1, unit: "week" } },
            path: PATH,
          },
        },
      },
      { datasetId, params: { periodo: { kind: "fixed", from: "2031-03-28", to: "2031-03-28" } } },
    );
    const outcome = response.results.get("horas");
    if (!outcome?.ok || outcome.comparison === null) throw new Error("sin comparación");
    return { rows: outcome.result.rows, comparison: outcome.comparison };
  };

  it("filtrada sin zona, la sesión corta en UTC: no se compara, y lo actual llega igual", async () => {
    const { rows, comparison } = await askHours("momento::date");
    expect(rows).toHaveLength(24);
    // The first hour of the UTC day is the day before in the workspace zone.
    expect(rows[0]?.[0]).toBe("2031-03-28T00:00:00Z");
    expect(comparison.ok ? "comparó" : comparison.error.details.problems).toEqual([
      {
        path: PATH,
        reason: "date_dimension_other_zone",
        params: { name: "momento", from: "2031-03-28", to: "2031-03-28" },
      },
    ]);
  });

  it("cortada en la zona del espacio, cada hora tiene su pareja", async () => {
    const { rows, comparison } = await askHours(`(momento at time zone '${ZONE}')::date`);
    expect(rows).toHaveLength(24);
    expect(
      comparison.ok ? comparison.comparison.values.filter((row) => row[0] !== null).length : 0,
    ).toBe(24);
  });
});

describe("una página compara con los permisos de quien la mira (ADR 0264)", () => {
  const box3 = { x: 0, y: 0, w: 3, h: 2 };
  const total = {
    id: "total",
    type: "kpi-card",
    typeVersion: 1,
    layout: { phone: box3, tablet: box3, desktop: box3 },
    options: {},
    data: {
      dataset: "ventas",
      params: {},
      shape: { measures: [SUM] },
      slots: { value: ["total"] },
      compare: { against: monthBefore },
    },
  };

  it("a bound granularity declares the unit, a plain text parameter does not", () => {
    const widget = {
      ...total,
      data: {
        ...total.data,
        params: { grain: { kind: "variable" as const, name: "grain" } },
        shape: { ...total.data.shape, groupBy: ["dia"] },
      },
    };
    const groups = groupWidgets(
      [
        widget,
        {
          ...total,
          id: "other",
          data: {
            ...widget.data,
            params: { grain: { kind: "value", value: "week" } },
          },
        },
      ],
      { ventas: { id: main.datasetId } },
      { grain: "week" },
      { grain: { type: "granularity", default: "day" } },
    );
    expect(groups).toHaveLength(1);
    expect([...(groups[0]?.compares.values() ?? [])].map((c) => c.spec.unit)).toEqual([
      "week",
      undefined,
    ]);
  });

  /** All the data of the widget, already through the page data route. */
  async function delivered(
    who: Actor,
    widget: object,
    maxRows?: number,
    widgets = mockRegistry(),
  ): Promise<WidgetData | string> {
    const deps = { db, widgets, reviewer: runner };
    const made = await createPage(deps, ana, {
      workspaceId,
      name: `Tablero ${uuidv7().slice(-6)}`,
      slug: `tablero-${uuidv7().slice(-12)}`,
      document: {
        schemaVersion: 1,
        title: "Ventas del mes",
        datasets: { ventas: { id: main.datasetId } },
        variables: {},
        widgets: [widget],
      },
    });
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(deps, ana, { ...target, versionId: made.version.id });
    const open = await openPageData(deps, who, target, {
      versionId: made.version.id,
      widgets: ["total"],
    });
    const reader = makeDeps();
    const limits = maxRows === undefined ? reader.limits : { ...reader.limits, maxRows };
    const provide = pageDataProvider({ ...reader, limits }, who, workspaceId, {
      parallel: 4,
      registerDenied: () => undefined,
      runner,
    });
    for await (const part of provide(open)) {
      return part.status === "ok" ? part.data : part.status;
    }
    return "nada";
  }

  /** What the widget draws of it. */
  async function received(who: Actor, widget: object, maxRows?: number) {
    const found = await delivered(who, widget, maxRows);
    return typeof found === "string" ? found : found.main;
  }

  it("what a part that is gone was worth is in the whole it was part of (ADR 0404)", async () => {
    // In February only beta sold under 30 (20.00), and in March only alfa did (7.00).
    const small = { field: "monto", op: "lt", value: { kind: "value", value: 30 } };
    const parts = {
      ...total,
      type: "table",
      data: {
        ...total.data,
        shape: { groupBy: ["tienda"], measures: [SUM], filters: [small] },
        slots: { rows: ["tienda"], values: ["total"] },
      },
    };
    const registry = mockRegistry({ table: { all: {} } });
    const data = await delivered(ana, parts, undefined, registry);
    if (typeof data === "string") throw new Error(data);
    const before = (result: WidgetResult | null | undefined) => {
      const comparison = result?.comparison;
      return comparison && "values" in comparison ? comparison.values : null;
    };
    expect(data.main.rows).toEqual([["alfa", "7.00"]]);
    expect(before(data.main)).toEqual([[null]]);
    // It went down 13, and the parts that arrive only know of a new one.
    expect(data.wholes?.all?.rows).toEqual([["7.00"]]);
    expect(before(data.wholes?.all)).toEqual([["20.00"]]);
  });

  async function read(who: Actor, maxRows?: number) {
    const got = await received(who, total, maxRows);
    if (typeof got === "string") return got;
    const { rows, comparison } = got;
    return comparison === undefined || "failed" in comparison
      ? { rows, comparison }
      : { rows, compared: comparison.values.map((row) => row[0]), periods: comparison.periods };
  }

  it.each([
    ["el año anterior", { kind: "previous_year" }, false, "previous_year", ""],
    ["el período anterior", { kind: "previous_period" }, false, "previous_period", ""],
    ["un año justo atrás", { kind: "shift", amount: 1, unit: "year" }, false, "previous_year", ""],
    ["un mes atrás, con fechas", monthBefore, true, "shift", ""],
    ["un mes atrás, sin fechas", monthBefore, false, "before", ""],
    ["otra medida sin rótulo", { kind: "measure", field: "tope" }, false, "measure", "tope"],
  ] as const)(
    "la línea comparada se nombra por lo que es: %s",
    async (_, against, showPeriods, kind, name) => {
      const data = {
        ...total.data,
        shape: { measures: [SUM, { name: "tope", agg: "max", field: "monto" }] },
        compare: { against },
      };
      const found = await received(ana, { ...total, data });
      if (typeof found === "string") throw new Error(found);
      const { comparison } = found;
      if (comparison === undefined || "failed" in comparison) throw new Error("sin comparación");
      expect(comparedName(comparison, found, showPeriods)).toEqual({
        kind,
        name,
        ...(kind === "before" ? { shift: { amount: 1, unit: "month" } } : {}),
      });
    },
  );

  it("con más filas que el tope, la cifra y su comparación se calculan igual", async () => {
    // Both totals are asked of the source, as that of a widget that does not compare (ADR 0312).
    expect(await read(ana, 2)).toEqual(await read(ana));
    expect(await read(ana, 2)).toMatchObject({ rows: [["157.00"]], compared: ["100.00"] });
  });

  describe("con una regla de calendario propio (ADR 0312)", () => {
    const person = async (name: string, role: string) =>
      addMember(
        db,
        workspaceId,
        (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id,
        role,
      );
    /** Each day of March with the one 31 days before: 29 January to 28 February. */
    async function wholeMarch(): Promise<string> {
      const schema = SCHEMAS.main;
      await db.$client.query(
        `create table if not exists ${schema}.marzo as
           select (date '2031-03-01' + n) as dia, (date '2031-01-29' + n) as contra,
                  case when n < 20 then 'norte' else 'sur' end as region
           from generate_series(0, 30) as n`,
      );
      return dataset(
        ana,
        workspaceId,
        main.connectionId,
        `select dia, contra, region from ${schema}.marzo`,
        [],
        calendarColumns(),
      );
    }
    const byRule = { ...total, data: { ...total.data, compare: { against: COMMERCIAL } } };
    const compare = async (who: Actor, maxRows?: number) => {
      const got = await received(who, byRule, maxRows);
      if (typeof got === "string") return got;
      const { rows, comparison } = got;
      return comparison === undefined || "failed" in comparison
        ? { rows, comparison }
        : { rows, compared: comparison.values.map((row) => row[0]) };
    };

    it("quien solo ve la página recibe la comparación, igual que quien la armó", async () => {
      await rule(calendarRule(await wholeMarch()));
      const viewer = await person("vera", "viewer");
      // 31 January, 5; 1 February, 80; the 28th, 20.
      const expected = { rows: [["157.00"]], compared: ["105.00"] };
      expect(await compare(ana)).toEqual(expected);
      expect(await compare(viewer)).toEqual(expected);
      // And also when the source summarizes the periods.
      expect(await compare(viewer, 40)).toEqual(expected);
    });

    it("la página no abre el calendario para nada más: ni sin ella, ni por otra que no lo nombra", async () => {
      const calendar = await wholeMarch();
      await rule(calendarRule(calendar));
      const viewer = await person("vera", "viewer");
      const deps = { db, widgets: mockRegistry(), reviewer: runner };
      const publish = async (widget: object, name: string) => {
        const made = await createPage(deps, ana, {
          workspaceId,
          name,
          slug: `tablero-${uuidv7().slice(-12)}`,
          document: {
            schemaVersion: 1,
            title: name,
            datasets: { ventas: { id: main.datasetId } },
            variables: {},
            widgets: [widget],
          },
        });
        const target = { workspaceId, pageId: made.page.id };
        return { ...target, versionId: made.version.id };
      };
      const named = await publish(byRule, "Con la regla");
      const other = await publish(total, "Sin la regla");
      await publishPageVersion(deps, ana, other);
      const code = async (pageId?: string) => {
        try {
          await runQuery(makeDeps(), viewer, workspaceId, {
            target: { kind: "dataset", datasetId: calendar, source: "published" },
            params: {},
            origin: "page",
            ...(pageId === undefined ? {} : { page: { pageId } }),
          });
          return "ok";
        } catch (error) {
          if (!isAppError(error)) throw error;
          return error.code;
        }
      };
      expect(await code()).toBe("forbidden");
      expect(await code(other.pageId)).toBe("forbidden");
      // A draft gives nobody the data.
      expect(await code(named.pageId)).toBe("forbidden");
      await publishPageVersion(deps, ana, named);
      expect(await code(named.pageId)).toBe("ok");
    });

    it("quien no puede ver parte del calendario recibe la cifra, y por qué no se compara", async () => {
      const calendar = await wholeMarch();
      await rule(calendarRule(calendar));
      const viewer = await person("vera", "viewer");
      const region = await createUserAttribute({ db }, ana, {
        workspaceId,
        key: "region",
        type: "text",
      });
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: region.id,
        subject: { userId: viewer.userId },
        grant: { all: false, values: ["norte"] },
      });
      await setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: calendar,
        rows: [{ column: "region", attributeId: region.id }],
        columns: [],
      });
      expect(await compare(viewer)).toEqual({
        rows: [["157.00"]],
        comparison: { failed: true, cause: "no_access" },
      });
    });

    it("un calendario que no trae todas las fechas lo dice", async () => {
      await rule(calendarRule(await calendarDataset(ana, workspaceId, main.connectionId)));
      expect(await compare(await person("vera", "viewer"))).toEqual({
        rows: [["157.00"]],
        comparison: { failed: true, cause: "calendar" },
      });
    });
  });

  it("quien solo ve recibe el total y el del otro período, cada uno con sus filas", async () => {
    const viewer = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `vera-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
    // March: 157. February: 100. The north: 107 and 80. The dates travel to the widget, with the
    // month not yet over: the screen says so.
    const periods = {
      current: { from: "2031-03-01", to: "2031-03-31" },
      comparison: { from: "2031-02-01", to: "2031-02-28" },
      inProgress: true,
    };
    expect(await read(viewer)).toEqual({ rows: [["157.00"]], compared: ["100.00"], periods });

    const region = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "region",
      type: "text",
    });
    for (const [person, grant] of [
      [ana, { all: true as const }],
      [viewer, { all: false as const, values: ["norte"] }],
    ] as const) {
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: region.id,
        subject: { userId: person.userId },
        grant,
      });
    }
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: main.datasetId,
      rows: [{ column: "region", attributeId: region.id }],
      columns: [],
    });
    // The page's query without parameters uses the default period: this month (March).
    expect(await read(viewer)).toEqual({ rows: [["107.00"]], compared: ["80.00"], periods });

    // And the column they cannot see arrives neither in the current one nor in the comparison.
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: main.datasetId,
      rows: [],
      columns: [{ column: "monto", class: "hidden" }],
    });
    const hidden = await read(viewer);
    expect(JSON.stringify(hidden)).not.toMatch(/157|100|107|80/);
  });
});
