/**
 * Long queries through the queue (task 11 of F1), with the real database and the fake sources. Each
 * task call builds its dependencies from scratch, like a serverless function that is born and dies:
 * the only thing that passes from one call to another is what was left in the database and in the
 * source. The people, sources and values are made up.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AnyConnector, createConnectorRegistry, type Estimate } from "@mixto/connectors";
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
  type DatasetParameter,
  isAppError,
  OWNER_ROLE,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  closeDatabase,
  connection,
  createDatabase,
  type Database,
  queryJob,
  queryJobSignal,
  queryPersonLock,
  queryRun,
  querySlot,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createResultCache,
  type FileStore,
} from "@mixto/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { createConnection, updateConnection } from "./connections";
import { createDataset, saveVersion } from "./datasets";
import { installationPolicyOf } from "./query-cache";
import {
  cancelQueryJob,
  enqueue,
  getQueryJob,
  JOBS_PER_TICK,
  localRunsIdle,
  NO_SLOT_RETRY_MS,
  QUERY_JOB_REQUEST_VERSION,
  type QueryJobDeps,
  type QueryJobRequest,
  REFRESH_LOCK_WAIT_MS,
  readStoredRequest,
  runQueryJobs,
  sealContext,
  submitQueryJob,
  submitRefreshJob,
} from "./query-jobs";
import { fingerprintKey, runQuery } from "./query-run";
import { SIGNAL_LOCK_WAIT_MS } from "./query-signal";
import { acquireSlot, LOCK_WAIT_MS, type Slot, slotCounters, slotPolicyFor } from "./query-slots";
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
/**
 * The cap of a hang (ADR 0158): it cuts it if something never finishes, and does not measure speed.
 * It is carried by the queue group with a full connection, `until` and whoever waits in the direct
 * queue of that group, so that none of the three expires before the others only because the machine
 * is slow.
 */
const HANG_LIMIT_MS = 120_000;

const PORT_ASYNC = 7010;
const PORT_SLOW = 7011;

// ── A source that fails on purpose ──────────────────────────────────────────────

/**
 * How a call to the job source behaves: `"never"` never answers and does not look at the signal,
 * like a connector without deadlines of its own; `{ release }` does the work, but does not answer
 * until the test releases it.
 */
type Fault = "never" | { release: Promise<void> };
type FaultyCall = "estimate" | "start" | "check" | "stop";

const faults: {
  plan: Partial<Record<FaultyCall, Fault>>;
  calls: Record<FaultyCall, number>;
  /** The signals `check` received, to see that the deadline activated them. */
  checkSignals: AbortSignal[];
  /**
   * When the signal of `estimate`, `start` or `check` was first activated, according to
   * `performance.now()`: it is when the driver stopped waiting for that call.
   */
  cutAt: number | undefined;
} = {
  plan: {},
  calls: { estimate: 0, start: 0, check: 0, stop: 0 },
  checkSignals: [],
  cutAt: undefined,
};

/**
 * What the source estimates, if the test sets it: the in-memory source estimates the size of its
 * table, which does not reach a megabyte (the smallest warning threshold).
 */
let estimated: Estimate | null = null;

function resetFaults(): void {
  estimated = null;
  faults.plan = {};
  faults.calls = { estimate: 0, start: 0, check: 0, stop: 0 };
  faults.checkSignals = [];
  faults.cutAt = undefined;
}

/**
 * Notes in `faults.cutAt` when the signal of a call is activated. One that answers does not activate
 * it.
 */
function markCut(signal: AbortSignal): void {
  signal.addEventListener(
    "abort",
    () => {
      faults.cutAt ??= performance.now();
    },
    { once: true },
  );
}

async function behave<T>(name: FaultyCall, run: () => Promise<T>): Promise<T> {
  faults.calls[name] += 1;
  const fault = faults.plan[name];
  if (fault === undefined) return run();
  if (fault === "never") return new Promise<T>(() => {});
  const value = await run();
  await fault.release;
  return value;
}

/** The same connector, with the job source calls that `faults.plan` breaks. */
function withFaults(inner: AnyConnector): AnyConnector {
  return {
    ...inner,
    async open(config, context) {
      const session = await inner.open(config, context);
      const { estimate, start, check, stop } = session;
      return {
        ...session,
        ...(estimate
          ? {
              estimate: (request, call) => {
                markCut(call.signal);
                return behave(
                  "estimate",
                  async () => estimated ?? estimate.call(session, request, call),
                );
              },
            }
          : {}),
        ...(start
          ? {
              start: (request, call) => {
                markCut(call.signal);
                return behave("start", () => start.call(session, request, call));
              },
            }
          : {}),
        ...(check
          ? {
              check: (ticket, call) => {
                faults.checkSignals.push(call.signal);
                markCut(call.signal);
                return behave("check", () => check.call(session, ticket, call));
              },
            }
          : {}),
        ...(stop
          ? { stop: (ticket, call) => behave("stop", () => stop.call(session, ticket, call)) }
          : {}),
      };
    },
  };
}

// ── A gate on the source without jobs ───────────────────────────────────────────

/**
 * Holds in the source the queries of connections without jobs until the test releases them, and
 * counts how many it holds. A held query keeps its slot: what happens to the others stops depending
 * on how long each takes (ADR 0085, review).
 */
const gate: { closed: Promise<void> | null; held: number; each: (() => void)[] } = {
  closed: null,
  held: 0,
  each: [],
};

/** Closes the gate. Returns how to open it; opening it twice is not an error. */
function closeGate(): () => void {
  let open: () => void = () => {};
  gate.each = [];
  gate.closed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return () => {
    gate.closed = null;
    open();
  };
}

/** Lets through the held query that arrived first; the others stay at the gate. */
function letOneThrough(): void {
  gate.each.shift()?.();
}

/** The same connector, with `execute` behind the gate. */
function withGate(inner: AnyConnector): AnyConnector {
  return {
    ...inner,
    async open(config, context) {
      const session = await inner.open(config, context);
      const { execute } = session;
      if (!execute) return session;
      return {
        ...session,
        async execute(request, call) {
          const closed = gate.closed;
          if (closed !== null) {
            gate.held += 1;
            try {
              // Passes when the gate opens, or alone if the test lets it through (`letOneThrough`).
              await Promise.race([closed, new Promise<void>((resolve) => gate.each.push(resolve))]);
            } finally {
              gate.held -= 1;
            }
          }
          return execute.call(session, request, call);
        },
      };
    },
  };
}

let t: TestDatabase;
let db: Database;
let dir: string;
let files: FileStore;
let sample: MemorySource;
let asyncSource: MemorySource;
let slow: MemorySource;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
let viewer: Actor;
let asyncConnection: string;
let inlineConnection: string;
let slowConnection: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-consultas-largas-"));
  files = createDiskFileStore(dir);
  await installSlotWatcher();
});
afterAll(async () => {
  await t?.drop();
  await rm(dir, { recursive: true, force: true });
});

/** The dependencies of a call: all new, except the database, the store and the sources. */
function makeDeps(overrides: Partial<QueryJobDeps> = {}): QueryJobDeps {
  const registry = createConnectorRegistry();
  const memory = createMemorySqlConnector([sample, asyncSource]);
  registry.register(withFaults(memory));
  // The same source without jobs: it estimates, and the whole query runs within a call.
  registry.register(
    withFaults({
      ...memory,
      manifest: {
        ...memory.manifest,
        id: "memory-sql-whole",
        capabilities: memory.manifest.capabilities.filter((c) => c !== "async_jobs"),
      },
    } as unknown as AnyConnector),
  );
  registry.register(withGate(createMemoryInlineConnector([sample, slow])));
  return {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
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

beforeEach(async () => {
  resetFaults();
  gate.closed = null;
  gate.held = 0;
  // The calls an earlier test left running in the process (server mode) finish before emptying the
  // queue: if not, they work over the tables while they are emptied.
  await localRunsIdle();
  // What an earlier test left is not taken in this one: the queue belongs to the whole database.
  await db.execute(sql`truncate query_job, query_slot, query_job_signal, slot_peak`);
  await db.execute(sql`drop trigger if exists slot_release_slow on query_slot`);
  await db.execute(sql`drop trigger if exists slot_release_fails on query_slot`);
  sample = createSampleSource();
  asyncSource = createSampleSource({ port: PORT_ASYNC, checksUntilDone: 3 });
  slow = createSampleSource({ port: PORT_SLOW, batchDelayMs: 4000 });
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const ana = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`, "Ana");
  const beto = await insertUser(db, `beto-${uuidv7()}@ejemplo.test`, "Beto");
  const caro = await insertUser(db, `caro-${uuidv7()}@ejemplo.test`, "Caro");
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
  editor = await addMember(db, workspaceId, beto.id, "editor");
  viewer = await addMember(db, workspaceId, caro.id, "viewer");
  const deps = makeDeps();
  const connect = async (connectorId: string, name: string, port: number) =>
    (
      await createConnection(roomy(deps), owner, {
        workspaceId,
        name,
        connectorId,
        config: { host: SAMPLE_HOST, port, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
  asyncConnection = await connect("memory-sql", "Tienda con trabajos", PORT_ASYNC);
  inlineConnection = await connect("memory-inline", "Tienda en línea", 7000);
  slowConnection = await connect("memory-inline", "Tienda lenta", PORT_SLOW);
});

afterEach(async () => {
  await db.execute(sql`truncate query_slot`);
});

const CUSTOMERS = 'select * from "tienda"."clientes"';
/** The same table in the source without parameters, which quotes with backticks. */
const INLINE_CUSTOMERS = "select * from `tienda`.`clientes`";
const INLINE_ORDERS = "select * from `tienda`.`pedidos`";
const BY_REGION = `${CUSTOMERS} where "region" = {{region}}`;
const REGION: DatasetParameter = {
  name: "region",
  label: null,
  required: true,
  type: "text",
  default: null,
  validation: { minLength: null, maxLength: null },
};

function request(
  connectionId: string,
  text: string,
  extra: Partial<QueryJobRequest> & { parameters?: DatasetParameter[] } = {},
): QueryJobRequest {
  const { parameters, ...rest } = extra;
  return {
    target: { kind: "ad_hoc", connectionId, text, parameters: parameters ?? [] },
    params: {},
    origin: "editor",
    ...rest,
  };
}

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
const slots = () => db.select().from(querySlot);

/**
 * A watcher in the database: each time a slot is taken or changes, it notes how many run at once on
 * that connection and keeps the maximum. That way the cap is checked over what really happened, not
 * over what was seen in a call (which depends on how fast the machine is, ADR 0042).
 *
 * Those that note go in a queue, with their own lock per connection that lasts until their
 * transaction commits. Without that queue, two slots taken at once do not see each other (each
 * transaction sees only what is already committed and its own) and the watcher would undercount
 * exactly when the distribution fails: it cannot trust the lock the code must take, because that is
 * what it watches (ADR 0085, review).
 */
async function installSlotWatcher() {
  await db.execute(sql`create table if not exists slot_peak (
    connection_id uuid primary key, peak int not null)`);
  await db.execute(sql`create or replace function slot_peak_note() returns trigger as $$
    declare n int;
    begin
      perform pg_advisory_xact_lock(hashtextextended('slot_peak:' || new.connection_id::text, 0));
      select count(*) into n from query_slot
        where connection_id = new.connection_id and state = 'running';
      insert into slot_peak (connection_id, peak) values (new.connection_id, n)
        on conflict (connection_id) do update set peak = greatest(slot_peak.peak, n);
      return null;
    end $$ language plpgsql`);
  await db.execute(sql`drop trigger if exists slot_peak_watch on query_slot`);
  await db.execute(sql`create trigger slot_peak_watch after insert or update on query_slot
    for each row execute function slot_peak_note()`);
  await db.execute(sql`create or replace function slot_release_wait() returns trigger as $$
    begin
      perform pg_sleep(0.1);
      return old;
    end $$ language plpgsql`);
}

async function slotPeak(connectionId: string): Promise<number> {
  const rows = await db.execute<{ peak: number }>(
    sql`select peak from slot_peak where connection_id = ${connectionId}`,
  );
  return rows.rows[0]?.peak ?? 0;
}

/**
 * Makes releasing a slot take long, only in the test that asks. Since another change, closing a
 * query and releasing its slot are a single transaction, and with the slow delete the closing is
 * not seen either until it finishes releasing. Before they were two writes, and a test that waited
 * for the closing and right away looked at the slots always failed, instead of failing sometimes
 * (ADR 0085, review). It is left for the cap tests, which look at the race of whoever asks for
 * their slot while another releases it; those that wait for the right fact pass all the same.
 */
const slowRelease = () =>
  db.execute(sql`create trigger slot_release_slow before delete on query_slot
    for each row execute function slot_release_wait()`);

/** How many taken slots the connection has, seen from outside: only what is already committed. */
async function runningSlots(connectionId: string): Promise<number> {
  const rows = await db.select().from(querySlot).where(eq(querySlot.connectionId, connectionId));
  return rows.filter((row) => row.state === "running").length;
}

/**
 * Another watcher: each time the queue puts back a query that found no slot, it notes until when it
 * set it aside, counted by the database. `now()` is the time of that transaction, the same with
 * which the queue builds `run_after`, so the count is exact however long the test takes. Before,
 * `run_after` (database clock) was compared with `Date.now()` (process clock) after reading the
 * row: with the machine loaded, or with the two clocks apart, it failed by itself (ADR 0168).
 */
async function installRetryWatcher() {
  await db.execute(sql`create table queue_retry (wait_ms float8 not null)`);
  await db.execute(sql`create function queue_retry_note() returns trigger as $$
    begin
      insert into queue_retry values (extract(epoch from new.run_after - now()) * 1000);
      return null;
    end $$ language plpgsql`);
  await db.execute(sql`create trigger queue_retry_watch after update on query_job
    for each row when (old.status = 'running' and new.status = 'queued')
    execute function queue_retry_note()`);
}
async function removeRetryWatcher() {
  await db.execute(sql`drop trigger queue_retry_watch on query_job`);
  await db.execute(sql`drop function queue_retry_note()`);
  await db.execute(sql`drop table queue_retry`);
}
const retryWaits = async () =>
  (await db.execute<{ wait_ms: number }>(sql`select wait_ms from queue_retry`)).rows.map(
    (row) => row.wait_ms,
  );

/** Passes the waiting time between calls, without waiting it. */
const expedite = () =>
  db.execute(sql`update query_job set run_after = now() - interval '1 second'`);

/** A task call, with new dependencies. */
const tick = (overrides: Partial<QueryJobDeps> = {}, options = {}) =>
  runQueryJobs(makeDeps(overrides), options);

async function until(check: () => Promise<boolean>, ms = HANG_LIMIT_MS) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("timed out waiting");
}

describe("pedir una consulta larga", () => {
  it("revisa antes de aceptar: permiso, parámetros y solo lectura no dejan nada en la cola", async () => {
    const deps = makeDeps();
    const forbidden = await failure(
      submitQueryJob(deps, viewer, workspaceId, request(inlineConnection, INLINE_CUSTOMERS)),
    );
    expect(forbidden.code).toBe("forbidden");
    const invalid = await failure(
      submitQueryJob(
        deps,
        editor,
        workspaceId,
        request(inlineConnection, "select * from {{tabla}}"),
      ),
    );
    expect(invalid.code).toBe("validation_failed");
    const write = await failure(
      submitQueryJob(
        deps,
        editor,
        workspaceId,
        request(inlineConnection, 'delete from "tienda"."clientes"'),
      ),
    );
    expect(write.details.reason).toBe("not_read_only");
    const limits = await failure(
      submitQueryJob(deps, editor, workspaceId, {
        ...request(inlineConnection, INLINE_CUSTOMERS),
        limits: { maxRows: 0 },
      }),
    );
    expect(limits.details.reason).toBe("invalid_limits");
    expect(await db.select().from(queryJob)).toHaveLength(0);
  });

  it("responde de inmediato y guarda la consulta sellada, sin el texto ni los valores", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    expect(view).toMatchObject({ status: "queued", cancelRequested: false, result: null });
    const withValue = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(asyncConnection, BY_REGION, { parameters: [REGION], params: { region: "norte" } }),
    );
    const row = await rowOf(withValue.jobId);
    expect(row.request).not.toBeNull();
    expect(row.request).not.toContain("norte");
    expect(row.request).not.toContain("clientes");
    expect(row.requestVersion).toBe(QUERY_JOB_REQUEST_VERSION);
  });
});

describe("pedir sin parámetros", () => {
  it("una consulta sin valores (como la manda la ruta) se guarda y corre", async () => {
    const view = await submitQueryJob(makeDeps(), editor, workspaceId, {
      ...request(inlineConnection, INLINE_CUSTOMERS),
      params: undefined,
    });
    expect(await tick()).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await getQueryJob(makeDeps(), editor, workspaceId, view.jobId)).status).toBe(
      "succeeded",
    );
  });
});

describe("una fuente que lanza trabajos, sin proceso residente (serverless)", () => {
  it("termina después de varias llamadas, cada una con dependencias nuevas, y deja un solo registro", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(asyncConnection, BY_REGION, { parameters: [REGION], params: { region: "norte" } }),
    );
    // Nobody takes it until the queue calls: in serverless one does not run after responding.
    expect((await rowOf(view.jobId)).status).toBe("queued");

    // Call 1: launches the job and saves its receipt. The source keeps working.
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    let row = await rowOf(view.jobId);
    expect(row.status).toBe("running");
    expect(row.ticket).not.toBeNull();
    expect(row.leaseUntil).toBeNull();
    expect(await slots()).toHaveLength(1);
    expect(asyncSource.activity.queries).toBe(1);

    // While the source works, each call only asks: it does not launch anything again.
    await expedite();
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    await expedite();
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    expect((await getQueryJob(makeDeps(), editor, workspaceId, view.jobId)).status).toBe("running");

    // When the source finishes, the call that sees it collects the result.
    await expedite();
    expect(await tick()).toMatchObject({ claimed: 1, succeeded: 1 });
    expect(asyncSource.activity.queries).toBe(1);
    row = await rowOf(view.jobId);
    expect(row).toMatchObject({ status: "succeeded", request: null, ticket: null, slotId: null });
    expect(await slots()).toHaveLength(0);

    const done = await getQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(done.status).toBe("succeeded");
    expect(done.result).toMatchObject({
      runId: view.jobId,
      rows: [
        ["Ana Rojas", "norte", 12],
        ["Marta Gil", "norte", 7],
      ],
      truncated: false,
    });
    // A single number for the whole run, and a single history row, without values.
    const runs = await db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ id: view.jobId, status: "succeeded", origin: "editor" });
    expect(JSON.stringify(runs[0])).not.toContain("norte");
  });

  it("se puede cancelar mientras la fuente trabaja: se detiene allá y se suelta el lugar", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    await tick();
    await expedite();
    await tick();
    expect((await rowOf(view.jobId)).status).toBe("running");

    const cancelling = await cancelQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(cancelling).toMatchObject({ status: "running", cancelRequested: true });
    expect(asyncSource.activity.cancelled).toBe(0);

    // The next call sees the mark, stops the job at the source and closes.
    expect(await tick()).toMatchObject({ claimed: 1, cancelled: 1 });
    expect(asyncSource.activity.cancelled).toBe(1);
    expect(await rowOf(view.jobId)).toMatchObject({ status: "cancelled", slotId: null });
    expect(await slots()).toHaveLength(0);
    const [run] = await db.select().from(queryRun).where(eq(queryRun.id, view.jobId));
    expect(run).toMatchObject({ status: "cancelled" });
    expect((await getQueryJob(makeDeps(), editor, workspaceId, view.jobId)).status).toBe(
      "cancelled",
    );
  });

  it("cancelar una que no empezó la cierra al instante, y cancelar una cerrada no cambia nada", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    const cancelled = await cancelQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(cancelled).toMatchObject({ status: "cancelled", cancelRequested: false });
    expect(await tick()).toMatchObject({ claimed: 0 });
    expect(asyncSource.activity.queries).toBe(0);
    const again = await cancelQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(again.status).toBe("cancelled");
  });

  it("pasado su tiempo se detiene en la fuente y queda fallida por tiempo", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    await tick();
    // The query's maximum time is reached.
    await db.execute(sql`update query_job set deadline_at = now() - interval '1 second'`);
    await expedite();
    expect(await tick()).toMatchObject({ claimed: 1, failed: 1 });
    expect(asyncSource.activity.cancelled).toBe(1);
    const row = await rowOf(view.jobId);
    expect(row.status).toBe("failed");
    expect(row.error).toMatchObject({
      code: "source_error",
      details: { errorClass: "timeout", limit: "time" },
    });
    expect(await slots()).toHaveLength(0);
  });

  it("con proceso residente espera a la fuente en el mismo proceso y termina sola", async () => {
    const deps = makeDeps({ resident: true });
    const view = await submitQueryJob(
      deps,
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    // The same process takes it as soon as it is asked, without a task call.
    await until(async () => (await rowOf(view.jobId)).status === "succeeded");
    expect(asyncSource.activity.queries).toBe(1);
    const done = await getQueryJob(deps, editor, workspaceId, view.jobId);
    expect(done.result?.rows).toHaveLength(5);
  });
});

describe("una fuente que no lanza trabajos: la llamada la corre entera", () => {
  it("la toma una llamada, la corre y deja el resultado", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    const out = await tick();
    expect(out).toMatchObject({ claimed: 1, succeeded: 1 });
    const done = await getQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(done.status).toBe("succeeded");
    expect(done.result?.rows).toHaveLength(5);
    expect(await files.get(`query-jobs/${workspaceId}/${view.jobId}.json`)).toBeDefined();
  });

  it("el resultado de un dataset con formato en sus columnas se puede leer (revisión de la tarea 8)", async () => {
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: inlineConnection,
      name: `Clientes con formato ${uuidv7().slice(-6)}`,
      query: INLINE_CUSTOMERS,
      definition: {
        parameters: [],
        columns: [
          plainColumn("nombre", "text"),
          plainColumn("region", "text"),
          { ...plainColumn("compras", "integer"), format: "number", decimals: 0 },
        ],
        references: [],
        summaryOf: null,
      },
    });
    await saveVersion({ db }, owner, { workspaceId, datasetId: created.id, publish: true });
    const view = await submitQueryJob(makeDeps(), editor, workspaceId, {
      target: { kind: "dataset", datasetId: created.id, source: "published" },
      params: {},
      origin: "editor",
    });
    expect(await tick()).toMatchObject({ claimed: 1, succeeded: 1 });
    const done = await getQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(done.status).toBe("succeeded");
    expect(done.result?.rows).toHaveLength(5);
  });

  it("se puede cancelar mientras corre, desde otra instancia, y se corta en la fuente", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(slowConnection, INLINE_ORDERS),
    );
    const running = tick();
    await until(
      async () => (await rowOf(view.jobId)).status === "running" && (await slots()).length === 1,
    );
    await until(async () => slow.activity.running === 1);
    // Another instance asks to cancel: it only leaves the mark.
    const cancelling = await cancelQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(cancelling.cancelRequested).toBe(true);
    expect(await running).toMatchObject({ claimed: 1, cancelled: 1 });
    expect(slow.activity.cancelled).toBe(1);
    expect(await rowOf(view.jobId)).toMatchObject({ status: "cancelled" });
    expect(await slots()).toHaveLength(0);
    const [run] = await db.select().from(queryRun).where(eq(queryRun.id, view.jobId));
    expect(run?.status).toBe("cancelled");
  });

  it("un tiempo máximo corto la corta y queda fallida con el límite", async () => {
    const view = await submitQueryJob(
      makeDeps({ jobTimeoutMs: 300 }),
      editor,
      workspaceId,
      request(slowConnection, INLINE_ORDERS),
    );
    expect(await tick({ jobTimeoutMs: 300 })).toMatchObject({ claimed: 1, failed: 1 });
    expect((await rowOf(view.jobId)).error).toMatchObject({
      code: "source_error",
      details: { errorClass: "timeout", limit: "time" },
    });
    expect(slow.activity.cancelled).toBe(1);
  });

  it("una llamada que se cortó no vuelve a lanzar la consulta: queda fallida como interrumpida", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    // A call that died took it: running, without receipt, with the take expired.
    const slot = await acquireSlot(
      db,
      (await rowOf(view.jobId)).connectionId,
      makeDeps().concurrency,
      {
        userId: editor.userId,
        holdMs: 60_000,
        wait: false,
      },
    );
    await db
      .update(queryJob)
      .set({
        status: "running",
        leaseUntil: sql`now() - interval '1 second'`,
        slotId: slot?.id ?? null,
      })
      .where(eq(queryJob.id, view.jobId));
    const seen = await getQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(seen).toMatchObject({
      status: "failed",
      error: { code: "conflict", details: { reason: "abandoned" } },
    });
    expect(await slots()).toHaveLength(0);
    expect(await tick()).toMatchObject({ claimed: 0 });
    // It passed authorization: the history tells, with the same number.
    const [run] = await db.select().from(queryRun).where(eq(queryRun.id, view.jobId));
    expect(run).toMatchObject({
      status: "failed",
      errorCode: "conflict",
      error: { reason: "abandoned" },
      userId: editor.userId,
      connectionId: inlineConnection,
    });
  });

  it("una llamada viva que pasó su toma no pisa el cierre: queda interrumpida y sin resultado", async () => {
    Object.assign(slow.options, { batchDelayMs: 3000 });
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(slowConnection, INLINE_ORDERS),
    );
    const running = tick();
    await until(async () => slow.activity.running === 1);
    // The take expired even though the call goes on: another takes it as interrupted. (It repeats
    // in case the living call managed to renew its take in between.)
    await until(async () => {
      await db.execute(sql`update query_job set lease_until = now() - interval '1 second'`);
      return (await getQueryJob(makeDeps(), editor, workspaceId, view.jobId)).status === "failed";
    });
    // The original call no longer rewrites what is closed and, on seeing another closed it, cuts it
    // at the source instead of reading on for nobody (review).
    await running;
    expect(await rowOf(view.jobId)).toMatchObject({ status: "failed", resultKey: null });
    expect(await files.get(`query-jobs/${workspaceId}/${view.jobId}.json`)).toBeUndefined();
    expect(slow.activity.cancelled).toBe(1);
  });

  // Review: deleting the connection takes its long queries; the one running does not go on for
  // anybody.
  it("una consulta cuya fila se borró mientras corría se corta en la fuente y suelta su lugar", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(slowConnection, INLINE_ORDERS),
    );
    const running = tick();
    await until(async () => slow.activity.running === 1);
    await db.delete(queryJob).where(eq(queryJob.id, view.jobId));
    expect(await running).toMatchObject({ claimed: 1, cancelled: 1 });
    expect(slow.activity.cancelled).toBe(1);
    expect(await slots()).toHaveLength(0);
  });

  it("la que esperó demasiado un lugar falla con 'demasiadas peticiones' y queda en el historial", async () => {
    await db
      .update(connection)
      .set({ queryMaxConcurrent: 1 })
      .where(eq(connection.id, inlineConnection));
    const held = await acquireSlot(db, inlineConnection, makeDeps().concurrency, {
      userId: editor.userId,
      holdMs: 60_000,
      wait: false,
    });
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    await db.execute(sql`update query_job set created_at = now() - interval '2 hours'`);
    expect(await tick()).toMatchObject({ claimed: 1, failed: 1 });
    expect((await rowOf(view.jobId)).error).toMatchObject({
      code: "rate_limited",
      details: { reason: "connection_busy" },
    });
    const [run] = await db.select().from(queryRun).where(eq(queryRun.id, view.jobId));
    expect(run).toMatchObject({ status: "failed", errorCode: "rate_limited" });
    await held?.release();
  });

  describe("an instance whose clock does not agree with that of the database (issue 13)", () => {
    const HOUR = 60 * 60_000;
    afterEach(() => vi.restoreAllMocks());

    /** From here on this instance believes it is `ms` later (or earlier) than it is. */
    function skew(ms: number) {
      const real = Date.now.bind(Date);
      vi.spyOn(Date, "now").mockImplementation(() => real() + ms);
    }

    async function queuedWithoutPlace() {
      await db
        .update(connection)
        .set({ queryMaxConcurrent: 1 })
        .where(eq(connection.id, inlineConnection));
      const held = await acquireSlot(db, inlineConnection, makeDeps().concurrency, {
        userId: editor.userId,
        holdMs: 60_000,
        wait: false,
      });
      const view = await submitQueryJob(
        makeDeps(),
        editor,
        workspaceId,
        request(inlineConnection, INLINE_CUSTOMERS),
      );
      return { held, view };
    }

    it("ahead, it does not give up a query that just arrived", async () => {
      const { held, view } = await queuedWithoutPlace();
      skew(HOUR);
      expect(await tick()).toMatchObject({ claimed: 1, waiting: 1, failed: 0 });
      expect((await rowOf(view.jobId)).status).toBe("queued");
      await held?.release();
    });

    it("behind, it gives up the one that waited too long, and notes how long by the database", async () => {
      const { held, view } = await queuedWithoutPlace();
      await db.execute(sql`update query_job set created_at = now() - interval '2 minutes'`);
      skew(-HOUR);
      expect(await tick()).toMatchObject({ claimed: 1, failed: 1 });
      const [run] = await db.select().from(queryRun).where(eq(queryRun.id, view.jobId));
      expect(run).toMatchObject({ status: "failed", errorCode: "rate_limited" });
      expect(run?.durationMs).toBeGreaterThanOrEqual(2 * 60_000);
      expect(run?.durationMs).toBeLessThan(HOUR);
      await held?.release();
    });

    it.each([HOUR, -HOUR])(
      "the history of one that ran does not add the difference of %i ms",
      async (ms) => {
        const view = await submitQueryJob(
          makeDeps(),
          editor,
          workspaceId,
          request(inlineConnection, INLINE_CUSTOMERS),
        );
        await db.execute(sql`update query_job set started_at = now() - interval '5 seconds'`);
        skew(ms);
        expect(await tick()).toMatchObject({ claimed: 1, succeeded: 1 });
        const [run] = await db.select().from(queryRun).where(eq(queryRun.id, view.jobId));
        expect(run?.durationMs).toBeGreaterThanOrEqual(5000);
        expect(run?.durationMs).toBeLessThan(60_000);
      },
    );
  });

  it("con la conexión llena espera su turno en la cola sin gastar su tiempo", async () => {
    await db
      .update(connection)
      .set({ queryMaxConcurrent: 1 })
      .where(eq(connection.id, inlineConnection));
    const held = await acquireSlot(db, inlineConnection, makeDeps().concurrency, {
      userId: editor.userId,
      holdMs: 60_000,
      wait: false,
    });
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    await installRetryWatcher();
    // Not in a `finally`: it does not run for a test cut by deadline.
    onTestFinished(removeRetryWatcher);
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1, succeeded: 0 });
    expect(await rowOf(view.jobId)).toMatchObject({
      status: "queued",
      leaseUntil: null,
      deadlineAt: null,
    });
    // It set it aside for later, and exactly what the rule says.
    expect(await retryWaits()).toEqual([NO_SLOT_RETRY_MS]);
    // It keeps waiting, it does not fail.
    await expedite();
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    expect(await retryWaits()).toEqual([NO_SLOT_RETRY_MS, NO_SLOT_RETRY_MS]);
    // The slot is freed and the next call runs it.
    await held?.release();
    await expedite();
    expect(await tick()).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await rowOf(view.jobId)).status).toBe("succeeded");
  });

  it("dos instancias que llaman a la vez no toman la misma consulta", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    const [a, b] = await Promise.all([tick(), tick()]);
    expect(a.claimed + b.claimed).toBe(1);
    expect(a.succeeded + b.succeeded).toBe(1);
    expect(sample.activity.queries).toBe(1);
    expect((await rowOf(view.jobId)).status).toBe("succeeded");
  });

  /** Five queries asked over the connection inline, with cap 2. */
  async function fiveOnTwo(): Promise<string[]> {
    await db
      .update(connection)
      .set({ queryMaxConcurrent: 2 })
      .where(eq(connection.id, inlineConnection));
    const ids: string[] = [];
    for (let n = 0; n < 5; n += 1) {
      ids.push(
        (
          await submitQueryJob(
            makeDeps(),
            editor,
            workspaceId,
            request(inlineConnection, INLINE_CUSTOMERS),
          )
        ).jobId,
      );
    }
    return ids;
  }

  /** The requests of the long queries; the rest of what opens the box passes without touching. */
  const isJobRequest = (args: Parameters<typeof box.open>) =>
    String(args[1]).startsWith("query-job/");

  /**
   * Those that already went through a call and came back to the queue because there was no slot.
   */
  const backInQueue = async () => {
    const rows = await db.select().from(queryJob).where(eq(queryJob.status, "queued"));
    return rows.filter((row) => row.startedAt !== null).length;
  };

  /** The missing ones finish in the following calls, and the maximum at once never passed 2. */
  async function expectAllDoneWithinCap(ids: string[]) {
    for (let round = 0; round < 3; round += 1) {
      await expedite();
      await tick({}, { maxWhole: 5, maxTotal: 5 });
    }
    const states = await Promise.all(ids.map(async (id) => (await rowOf(id)).status));
    expect(states).toEqual(["succeeded", "succeeded", "succeeded", "succeeded", "succeeded"]);
    const peak = await slotPeak(inlineConnection);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(2);
  }

  /**
   * The cap: never more than 2 slots taken at once on the connection. The two that take a slot are
   * held in the source, so the other three find no slot however long they take, and what is
   * asserted is exact and does not depend on the machine: 2 running and 3 back in the queue (ADR
   * 0085). The five ask for their slot together, so that a distribution that does not put them in a
   * queue shows.
   */
  it("varias a la vez sobre una conexión con tope 2 nunca pasan del tope", async () => {
    const ids = await fiveOnTwo();
    let arrived = 0;
    let go: () => void = () => {};
    const together = new Promise<void>((resolve) => {
      go = resolve;
    });
    const sameTimeBox: typeof box = {
      ...box,
      open: async (...args: Parameters<typeof box.open>) => {
        if (isJobRequest(args)) {
          arrived += 1;
          if (arrived === 5) go();
          await together;
        }
        return box.open(...args);
      },
    };
    const openGate = closeGate();
    const running = tick({ box: sameTimeBox }, { maxWhole: 5, maxTotal: 5 });
    let first: Awaited<typeof running>;
    try {
      // A fact, not a deadline: each of the five already took a slot and is held in the source, or
      // already came back to the queue without a slot.
      await until(async () => gate.held + (await backInQueue()) === 5, 4000);
      expect(gate.held).toBe(2);
      expect(await backInQueue()).toBe(3);
      expect(await runningSlots(inlineConnection)).toBe(2);
      expect(await slotPeak(inlineConnection)).toBe(2);
    } finally {
      // Whatever happens everything is released and the call is waited for: nothing stays hanging
      // for the next test.
      go();
      openGate();
      first = await running;
    }
    expect(first).toMatchObject({ claimed: 5, succeeded: 2, waiting: 3 });
    await expectAllDoneWithinCap(ids);
  });

  /**
   * The "3 of 2" of another change, done on purpose: three of the five get to ask for their slot when
   * the first two already closed and released it, which is what happens only on a slow machine. More
   * than two finish in the same call and the maximum at once stays at 2: how many finish in one call is
   * not what the cap promises.
   */
  it("el tope vale aunque unas lleguen tarde a pedir su lugar y otras ya lo hayan soltado", async () => {
    const ids = await fiveOnTwo();
    // Releasing takes long: if the late ones waited only for the closing, they would find the slots
    // taken.
    await slowRelease();
    let opened = 0;
    const lateBox: typeof box = {
      ...box,
      open: async (...args: Parameters<typeof box.open>) => {
        if (isJobRequest(args)) {
          opened += 1;
          // The late ones wait for two facts, not a deadline: the first two closed and, also,
          // released their slot. They are two writes, and the closing goes first.
          if (opened > 2) {
            await until(async () => {
              const done = await db.select().from(queryJob).where(eq(queryJob.status, "succeeded"));
              return done.length >= 2 && (await runningSlots(inlineConnection)) === 0;
            }, 4000);
          }
        }
        return box.open(...args);
      },
    };
    const first = await tick({ box: lateBox }, { maxWhole: 5, maxTotal: 5 });
    expect(first.claimed).toBe(5);
    expect(first.succeeded + first.waiting).toBe(5);
    expect(first.succeeded).toBeGreaterThan(2);
    await expectAllDoneWithinCap(ids);
  });

  /**
   * The watcher itself: two slots taken at once by transactions that do not see each other, which
   * is what a distribution without the connection lock would do. It has to note 2. If it noted 1,
   * the tests above would not see the failure they look after.
   */
  it("el vigilante cuenta dos lugares tomados a la vez, aunque nadie tome el candado", async () => {
    await db.insert(queryPersonLock).values({ userId: editor.userId }).onConflictDoNothing();
    const take = (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) =>
      tx.insert(querySlot).values({
        connectionId: inlineConnection,
        userId: editor.userId,
        maxConcurrent: 4,
        maxPerPerson: 4,
        state: "running",
        expiresAt: sql`now() + interval '1 minute'`,
      });
    let taken: () => void = () => {};
    const firstTaken = new Promise<void>((resolve) => {
      taken = resolve;
    });
    let confirm: () => void = () => {};
    const mayConfirm = new Promise<void>((resolve) => {
      confirm = resolve;
    });
    const one = db.transaction(async (tx) => {
      await take(tx);
      taken();
      await mayConfirm;
    });
    let two: Promise<void> | null = null;
    let twoDone = false;
    try {
      await firstTaken;
      // The second takes its slot while the first is still uncommitted.
      two = db
        .transaction(async (tx) => {
          await take(tx);
        })
        .finally(() => {
          twoDone = true;
        });
      // A fact: the second already noted, or waits for the first (in the watcher's queue).
      await until(async () => {
        if (twoDone) return true;
        const waiting = await db.execute(sql`select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`);
        return waiting.rows.length > 0;
      }, 4000);
    } finally {
      // Whatever happens the two commit: no transaction stays open.
      confirm();
      await Promise.all([one, two]);
    }
    expect(await runningSlots(inlineConnection)).toBe(2);
    expect(await slotPeak(inlineConnection)).toBe(2);
  });
});

describe("quién ve qué", () => {
  it("solo quien la pidió ve su estado y su resultado, y solo él puede cancelarla", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    await tick();
    for (const other of [owner, viewer]) {
      expect((await failure(getQueryJob(makeDeps(), other, workspaceId, view.jobId))).code).toBe(
        "not_found",
      );
      expect((await failure(cancelQueryJob(makeDeps(), other, workspaceId, view.jobId))).code).toBe(
        "not_found",
      );
    }
    expect((await failure(getQueryJob(makeDeps(), editor, workspaceId, "no-es-un-id"))).code).toBe(
      "not_found",
    );
    expect((await getQueryJob(makeDeps(), editor, workspaceId, view.jobId)).status).toBe(
      "succeeded",
    );
  });

  // Review: the saved result is authorized again on asking for it, not only on running.
  it("quien ya no puede editar consultas no vuelve a ver un resultado que pidió", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    await tick();
    expect((await getQueryJob(makeDeps(), editor, workspaceId, view.jobId)).status).toBe(
      "succeeded",
    );
    await db.execute(sql`update member set role = 'viewer' where user_id = ${editor.userId}`);
    expect((await failure(getQueryJob(makeDeps(), editor, workspaceId, view.jobId))).code).toBe(
      "not_found",
    );
  });

  it("quien ya no puede editar consultas tampoco cancela las que pidió", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    await db.execute(sql`update member set role = 'viewer' where user_id = ${editor.userId}`);
    expect((await failure(cancelQueryJob(makeDeps(), editor, workspaceId, view.jobId))).code).toBe(
      "not_found",
    );
    await db.execute(sql`update member set role = 'editor' where user_id = ${editor.userId}`);
    expect((await getQueryJob(makeDeps(), editor, workspaceId, view.jobId)).status).toBe("queued");
  });

  it("quien perdió el permiso antes de que corra no la ejecuta", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    await db.execute(sql`update member set role = 'viewer' where user_id = ${editor.userId}`);
    expect(await tick()).toMatchObject({ claimed: 1, failed: 1 });
    expect((await rowOf(view.jobId)).error).toMatchObject({ code: "forbidden" });
    expect(sample.activity.queries).toBe(0);
  });
});

describe("el resultado y lo que queda", () => {
  it("una consulta guardada con una forma que esta instancia no conoce no se toma", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    await db
      .update(queryJob)
      .set({ requestVersion: QUERY_JOB_REQUEST_VERSION + 1 })
      .where(eq(queryJob.id, view.jobId));
    expect(await tick()).toMatchObject({ claimed: 0 });
    expect((await rowOf(view.jobId)).status).toBe("queued");
  });

  it("lo vencido se borra: la fila y el archivo del resultado", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    await tick();
    const key = `query-jobs/${workspaceId}/${view.jobId}.json`;
    expect(await files.get(key)).toBeDefined();
    await db.update(queryJob).set({ expiresAt: sql`now() - interval '1 second'` });
    // Expired, nobody sees it any more even though the cleanup has not passed yet.
    expect((await failure(getQueryJob(makeDeps(), editor, workspaceId, view.jobId))).code).toBe(
      "not_found",
    );
    expect(await tick()).toMatchObject({ claimed: 0 });
    expect(await db.select().from(queryJob)).toHaveLength(0);
    expect(await files.get(key)).toBeUndefined();
  });

  it("una falla de la fuente queda en la fila con su clase, y en el historial", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, "select * from `tienda`.`no_existe`"),
    );
    expect(await tick()).toMatchObject({ claimed: 1, failed: 1 });
    const done = await getQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(done).toMatchObject({ status: "failed", result: null });
    expect(done.error?.code).toBe("source_error");
    const [run] = await db.select().from(queryRun).where(eq(queryRun.id, view.jobId));
    expect(run).toMatchObject({ status: "failed", errorCode: "source_error" });
  });
});

describe("revisión: lo que la cola tiene que aguantar", () => {
  it("una consulta larga dura más que el tiempo de una petición: la directa se corta y la de la cola termina", async () => {
    Object.assign(slow.options, { batchDelayMs: 800 });
    // The ceiling of the queries that wait for a response, far below what the source takes.
    const deps = { limits: { ...CEILING, timeoutMs: 300 } };
    const direct = await failure(
      runQuery(makeDeps(deps), editor, workspaceId, {
        target: {
          kind: "ad_hoc",
          connectionId: slowConnection,
          text: INLINE_ORDERS,
          parameters: [],
        },
        params: {},
        origin: "editor",
      }),
    );
    expect(direct.details).toMatchObject({ limit: "time" });

    const view = await submitQueryJob(
      makeDeps(deps),
      editor,
      workspaceId,
      request(slowConnection, INLINE_ORDERS),
    );
    expect(await tick(deps)).toMatchObject({ claimed: 1, succeeded: 1 });
    const done = await getQueryJob(makeDeps(deps), editor, workspaceId, view.jobId);
    expect(done.status).toBe("succeeded");
    expect(done.result?.rows.length).toBeGreaterThan(0);
  });

  it("mientras corre renueva una toma corta, y su lugar dura lo que la consulta puede durar en la fuente", async () => {
    Object.assign(slow.options, { batchDelayMs: 4000 });
    const deps = { jobTimeoutMs: 10 * 60_000 };
    const view = await submitQueryJob(
      makeDeps(deps),
      editor,
      workspaceId,
      request(slowConnection, INLINE_ORDERS),
    );
    const running = tick(deps);
    await until(async () => slow.activity.running === 1);
    const seconds = async () => {
      const result = await db.execute<{ lease: number; deadline: number; slot: number }>(
        sql`select extract(epoch from j.lease_until - now())::float8 as lease,
                   extract(epoch from j.deadline_at - now())::float8 as deadline,
                   extract(epoch from s.expires_at - now())::float8 as slot
            from query_job j join query_slot s on s.id = j.slot_id
            where j.id = ${view.jobId}`,
      );
      const [row] = result.rows;
      if (!row) throw new Error("the job has no slot");
      return row;
    };
    const first = await seconds();
    // If the call dies, it is known in a minute, not at the end of its ten minutes.
    expect(first.deadline).toBeGreaterThan(500);
    expect(first.lease).toBeLessThanOrEqual(61);
    // The slot stays as long as the source could keep running it, and not much more.
    expect(first.slot).toBeGreaterThanOrEqual(first.deadline);
    expect(first.slot).toBeLessThan(first.deadline + 120);

    // Alive, the call renews its take before it expires.
    await db.execute(
      sql`update query_job set lease_until = now() + interval '2 seconds' where id = ${view.jobId}`,
    );
    await until(async () => (await seconds()).lease > 30, 5000);

    await cancelQueryJob(makeDeps(deps), editor, workspaceId, view.jobId);
    expect(await running).toMatchObject({ cancelled: 1 });
  });

  it("interrumpida a mitad de su tiempo, su lugar se suelta cuando la fuente ya no puede estar corriéndola", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    const slot = await acquireSlot(db, inlineConnection, makeDeps().concurrency, {
      userId: editor.userId,
      holdMs: 30 * 60_000,
      wait: false,
    });
    await db
      .update(queryJob)
      .set({
        status: "running",
        leaseUntil: sql`now() - interval '1 second'`,
        deadlineAt: sql`now() + interval '5 minutes'`,
        slotId: slot?.id ?? null,
      })
      .where(eq(queryJob.id, view.jobId));
    const seen = await getQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(seen).toMatchObject({ status: "failed", error: { details: { reason: "abandoned" } } });
    // The source may go on with it until its maximum time: the slot stays occupied until then.
    const left = await db.execute<{ seconds: number }>(
      sql`select extract(epoch from expires_at - now())::float8 as seconds from query_slot`,
    );
    expect(left.rows).toHaveLength(1);
    expect(left.rows[0]?.seconds).toBeGreaterThan(240);
    expect(left.rows[0]?.seconds).toBeLessThan(400);
  });

  it("una falla de la base después de tomar el lugar lo suelta y cierra la consulta", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    let armed = true;
    const flaky = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "update") {
          return (table: typeof queryJob) => {
            if (armed && table === queryJob) {
              armed = false;
              throw new Error("the database went away");
            }
            return target.update(table);
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    await tick({ db: flaky });
    expect(armed).toBe(false);
    expect(await slots()).toHaveLength(0);
    expect(await rowOf(view.jobId)).toMatchObject({ status: "failed", slotId: null });
  });

  /**
   * The database of a task call that, as soon as it takes a query, sees another take it as
   * interrupted (its take expired): what it does afterwards must not reopen it or leave anything
   * running.
   */
  function closedRightAfterClaim(jobId: string) {
    let armed = true;
    const closing = new Proxy(db, {
      get(target, property, receiver) {
        if (property !== "transaction") return Reflect.get(target, property, receiver);
        return async (...args: Parameters<typeof target.transaction>) => {
          const result = await target.transaction(...args);
          if (armed && (await rowOf(jobId)).status === "running") {
            armed = false;
            await target
              .update(queryJob)
              .set({ leaseUntil: sql`now() - interval '1 second'` })
              .where(eq(queryJob.id, jobId));
            await getQueryJob(makeDeps(), editor, workspaceId, jobId);
          }
          return result;
        };
      },
    });
    return { db: closing, fired: () => !armed };
  }

  it("sin lugar en la conexión, volver a la cola no reabre una consulta que otra llamada cerró", async () => {
    await db
      .update(connection)
      .set({ queryMaxConcurrent: 1 })
      .where(eq(connection.id, inlineConnection));
    const held = await acquireSlot(db, inlineConnection, makeDeps().concurrency, {
      userId: editor.userId,
      holdMs: 60_000,
      wait: false,
    });
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    const hook = closedRightAfterClaim(view.jobId);
    expect(await tick({ db: hook.db })).toMatchObject({ claimed: 1, waiting: 1 });
    expect(hook.fired()).toBe(true);
    expect(await rowOf(view.jobId)).toMatchObject({
      status: "failed",
      error: { details: { reason: "abandoned" } },
    });
    expect(await tick()).toMatchObject({ claimed: 0 });
    await held?.release();
  });

  it("un trabajo que la fuente lanzó para una consulta ya cerrada se detiene en la fuente", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    const hook = closedRightAfterClaim(view.jobId);
    expect(await tick({ db: hook.db })).toMatchObject({ claimed: 1, cancelled: 1 });
    expect(hook.fired()).toBe(true);
    expect(asyncSource.activity.cancelled).toBe(1);
    expect(await rowOf(view.jobId)).toMatchObject({ status: "failed", ticket: null });
    expect(await slots()).toHaveLength(0);
    expect(await tick()).toMatchObject({ claimed: 0 });
  });

  it("muchas consultas enteras en espera no dejan sin turno a las de una fuente que lanza trabajos", async () => {
    // More whole ones waiting than the jobs of one call, all before that of the source with jobs.
    // One is asked through the app and copied in the database, in a single insert, each copy sealed
    // for itself: asking the twenty-five through the app was almost all the test took, and with the
    // machine loaded it passed its 5 s (ADR 0168). What is tested is the take, not the request.
    const waiting = 25;
    expect(waiting).toBeGreaterThan(JOBS_PER_TICK);
    const first = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    const original = await rowOf(first.jobId);
    if (original.request === null) throw new Error("the job has no request");
    const plain = await box.open(original.request, sealContext(workspaceId, original.id));
    const copies = await Promise.all(
      Array.from({ length: waiting - 1 }, async () => {
        const id = uuidv7();
        return { ...original, id, request: await box.seal(plain, sealContext(workspaceId, id)) };
      }),
    );
    await db.insert(queryJob).values(copies);
    const later = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    const queued = await db
      .select({ id: queryJob.id })
      .from(queryJob)
      .where(eq(queryJob.status, "queued"));
    expect(queued).toHaveLength(waiting + 1);
    expect(await tick()).toMatchObject({ claimed: 2, succeeded: 1, waiting: 1 });
    expect((await rowOf(later.jobId)).ticket).not.toBeNull();
  });

  it("si dos llamadas recogen el mismo trabajo, el resultado de la que cerró no se pierde", async () => {
    Object.assign(asyncSource.options, { checksUntilDone: 0, batchDelayMs: 1500 });
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    const first = tick();
    await until(async () => asyncSource.activity.running === 1);
    // The take of the first expires while it collects (a long pause): another call takes it again.
    await db.execute(sql`update query_job set lease_until = now() - interval '1 second'`);
    const second = tick();
    await Promise.all([first, second]);
    const done = await getQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(done.status).toBe("succeeded");
    expect(done.result?.rows.length).toBeGreaterThan(0);
  });
});

// Without a deadline of its own: the 1 s deadline belongs to the product, and the cap of how long
// one of these tests may take to close is Vitest's (5 s). Alone they take 1.1 s and with 60
// processes occupying the machine, 1.3 s (ADR 0085, review).
describe("el plazo del conductor asíncrono", () => {
  /** The job deadline in these tests: short, but what is measured is the cause, not the clock. */
  const SHORT = { jobTimeoutMs: 1000 };
  const timedOut = { code: "source_error", details: { errorClass: "timeout", limit: "time" } };

  /**
   * The deadline is measured with a single clock: Node's monotonic one, the same with which the
   * driver counts it (ADR 0153). `finished_at` minus `deadline_at` is not subtracted: both times are
   * of the database wall clock, and that clock may be corrected while the query runs.
   *
   * What is measured stays inside what those two times measured, so it is no looser:
   * - `grantedAt` (start): when the queue already has the response of the `update` that sets
   *   `deadlineAt`. It is after the database set the deadline and before the driver builds its own.
   * - the end is whichever happens first of these two: `faults.cutAt`, when the signal of the
   *   hung call is activated (the driver timer expires, before stopping the source and closing),
   *   or `closingAt`, when the transaction that closes the query is asked, before the database sets
   *   `finished_at`. In today's product it is the first; the second is there so that a closing by
   *   another path does not slip by.
   */
  let grantedAt: number | undefined;
  let closingAt: number | undefined;
  beforeEach(() => {
    grantedAt = undefined;
    closingAt = undefined;
  });
  /**
   * `tx`, noting in `closingAt` when its transaction was asked if it is the one that closes the
   * query.
   */
  const closing = <T extends Pick<Database, "update">>(tx: T, openedAt: number): T =>
    new Proxy(tx, {
      get(target, property, receiver) {
        if (property !== "update") return Reflect.get(target, property, receiver);
        return (table: Parameters<Database["update"]>[0]) => {
          const builder = target.update(table);
          const set = builder.set.bind(builder);
          builder.set = (values) => {
            if ("finishedAt" in values) closingAt ??= openedAt;
            return set(values);
          };
          return builder;
        };
      },
    });
  /** The usual database, noting those moments. The call that runs the query uses it. */
  const timed = (base: Database = db) => ({
    db: new Proxy(base, {
      get(target, property, receiver) {
        if (property === "transaction") {
          const transaction: Database["transaction"] = (work, config) => {
            const openedAt = performance.now();
            return target.transaction((tx) => work(closing(tx, openedAt)), config);
          };
          return transaction;
        }
        if (property !== "update") return Reflect.get(target, property, receiver);
        return (table: Parameters<Database["update"]>[0]) => {
          const builder = target.update(table);
          const set = builder.set.bind(builder);
          builder.set = (values) => {
            const query = set(values);
            if ("deadlineAt" in values) {
              // Awaiting the query calls `execute`; `where` and `returning` return this object.
              const execute = query.execute;
              query.execute = async (placeholders) => {
                const rows = await execute(placeholders);
                grantedAt = performance.now();
                return rows;
              };
            }
            return query;
          };
          return builder;
        };
      },
    }),
  });

  /**
   * The query ended by its deadline: it failed by time, without slot or take, and not before time.
   */
  async function expectEndedByDeadline(jobId: string, max: number) {
    const row = await rowOf(jobId);
    expect(row.status).toBe("failed");
    expect(row.error).toMatchObject({ ...timedOut, details: { ...timedOut.details, max } });
    expect(row.slotId).toBeNull();
    expect(row.leaseUntil).toBeNull();
    expect(row.ticket).toBeNull();
    expect(await slots()).toHaveLength(0);
    // It did not stop waiting or close before the deadline was reached (a few milliseconds of margin:
    // Node's timer counts in whole milliseconds). The cap above is Vitest's. Without one of the two marks
    // the subtraction is not a number and the assertion fails.
    expect(row.deadlineAt).not.toBeNull();
    const endedAt = Math.min(faults.cutAt ?? Number.NaN, closingAt ?? Number.NaN);
    const waitedMs = endedAt - (grantedAt ?? Number.NaN);
    expect(waitedMs).toBeGreaterThanOrEqual(max - 5);
    const [run] = await db.select().from(queryRun).where(eq(queryRun.id, jobId));
    expect(run).toMatchObject({ status: "failed", errorCode: "source_error" });
  }

  it("un `check` que nunca responde: termina por el plazo, detiene el trabajo y suelta su lugar", async () => {
    faults.plan.check = "never";
    const view = await submitQueryJob(
      makeDeps(SHORT),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    expect(await tick({ ...SHORT, ...timed() })).toMatchObject({ claimed: 1, failed: 1 });
    await expectEndedByDeadline(view.jobId, 1000);
    expect(faults.calls.check).toBe(1);
    // The deadline activated the signal the hung call received: a connector that looks at it cuts
    // it.
    expect(faults.checkSignals[0]?.aborted).toBe(true);
    // And the source was asked to stop spending.
    expect(asyncSource.activity.cancelled).toBe(1);
  });

  it("con proceso residente también: no se queda esperando para siempre", async () => {
    faults.plan.check = "never";
    const deps = { ...SHORT, resident: true, ...timed() };
    // Nobody awaits the call that runs in the process, so its facts are waited for, and there are
    // two: the query closed and, afterwards, released its slot. With releasing slow on purpose,
    // waiting only for the closing always fails (ADR 0085, review).
    await slowRelease();
    const view = await submitQueryJob(
      makeDeps(deps),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    await until(
      async () => (await rowOf(view.jobId)).status === "failed" && (await slots()).length === 0,
    );
    await expectEndedByDeadline(view.jobId, 1000);
    expect(asyncSource.activity.cancelled).toBe(1);
  });

  /** What the row times say, in milliseconds of `finished_at` minus `deadline_at`. */
  type ByDatabase = (byDatabase: number) => void;
  it.each<{ moved: string; move: string; hours: ByDatabase }>([
    {
      moved: "atrasa",
      move: "ms = -20000",
      // The shift did reach the queue: according to the database times, it closed seconds earlier.
      hours: (byDatabase) => expect(byDatabase).toBeLessThan(-10_000),
    },
    {
      moved: "adelanta",
      move: "ms = 20000",
      hours: (byDatabase) => expect(byDatabase).toBeGreaterThan(10_000),
    },
    {
      // With the database clock still at the deadline, the time the closing saves is compared
      // without any clock correcting itself in between: it has to be the database's on closing,
      // which is the deadline itself. The other tests of the group measure the wait with Node's
      // clock and do not read that time (review: a closing that saved a time 100 ms earlier passed
      // in all of them).
      moved: "detiene en el plazo",
      move: "fijo = new.deadline_at",
      hours: (byDatabase) => expect(byDatabase).toBe(0),
    },
  ])(
    "el reloj de la base se $moved mientras la consulta corre: la espera es la del plazo (#583)",
    async ({ move, hours }) => {
      // A `now()` of its own ahead of the database's, only for the connections that put it first in
      // their `search_path`: the database time plus a shift, or a fixed time. The shift is greater
      // than all the test can take (Vitest cuts at 5 s) and less than what the connection slot lives.
      await db.execute(sql`create schema reloj_corrido`);
      await db.execute(
        sql`create table reloj_corrido.corrimiento (ms integer not null, fijo timestamptz)`,
      );
      await db.execute(sql`insert into reloj_corrido.corrimiento values (0, null)`);
      await db.execute(sql`
      create function reloj_corrido.now() returns timestamptz language sql stable as
      'select coalesce(fijo, pg_catalog.now() + ms * interval ''1 millisecond'') from reloj_corrido.corrimiento'
    `);
      // The database itself moves the clock, in the statement that sets the deadline: that
      // statement still reads the clock without the shift, and all that comes after, the shifted
      // one. It does not depend on the test managing to move it before the deadline expires.
      await db.execute(
        sql.raw(`create function reloj_corrido.correr() returns trigger language plpgsql as $$
          begin
            update reloj_corrido.corrimiento set ${move};
            return null;
          end $$`),
      );
      await db.execute(sql`
        create trigger correr_el_reloj after update of deadline_at on query_job for each row
        when (old.deadline_at is null and new.deadline_at is not null)
        execute function reloj_corrido.correr()
      `);
      const url = new URL(t.url);
      url.searchParams.set("options", "-c search_path=reloj_corrido,public,pg_catalog");
      const shifted = createDatabase(url.toString(), { poolMax: 4 });
      try {
        faults.plan.check = "never";
        const view = await submitQueryJob(
          makeDeps(SHORT),
          editor,
          workspaceId,
          request(asyncConnection, CUSTOMERS),
        );
        expect(await tick({ ...SHORT, ...timed(shifted) })).toMatchObject({
          claimed: 1,
          failed: 1,
        });
        await expectEndedByDeadline(view.jobId, 1000);
        const row = await rowOf(view.jobId);
        expect(row.finishedAt).not.toBeNull();
        hours((row.finishedAt?.getTime() ?? 0) - (row.deadlineAt?.getTime() ?? 0));
      } finally {
        await closeDatabase(shifted);
        await db.execute(sql`drop schema reloj_corrido cascade`);
      }
    },
  );

  it("el plazo que bajó quien pidió también vale para el conductor", async () => {
    faults.plan.check = "never";
    const view = await submitQueryJob(
      makeDeps({ jobTimeoutMs: 60_000 }),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS, { limits: { timeoutMs: 1000 } }),
    );
    expect(await tick({ jobTimeoutMs: 60_000, ...timed() })).toMatchObject({
      claimed: 1,
      failed: 1,
    });
    await expectEndedByDeadline(view.jobId, 1000);
  });

  it("cancelar sigue cortando un `check` colgado: se detiene allá y queda cancelada", async () => {
    faults.plan.check = "never";
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    const running = tick();
    await until(async () => faults.calls.check === 1);
    await cancelQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(await running).toMatchObject({ claimed: 1, cancelled: 1 });
    expect(await rowOf(view.jobId)).toMatchObject({ status: "cancelled", slotId: null });
    expect(await slots()).toHaveLength(0);
    expect(asyncSource.activity.cancelled).toBe(1);
  });

  it("si la fuente tampoco contesta al detener, el trabajo termina igual y suelta su lugar", async () => {
    faults.plan.check = "never";
    faults.plan.stop = "never";
    const deps = { ...SHORT, stopGraceMs: 200, ...timed() };
    const view = await submitQueryJob(
      makeDeps(deps),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    expect(await tick(deps)).toMatchObject({ claimed: 1, failed: 1 });
    await expectEndedByDeadline(view.jobId, 1000);
    // It was asked; the source did not answer. The only thing left is its own deadline over there.
    expect(faults.calls.stop).toBe(1);
    expect(asyncSource.activity.cancelled).toBe(0);
  });

  it("un `start` que nunca responde: termina por el plazo y no deja nada tomado", async () => {
    faults.plan.start = "never";
    const view = await submitQueryJob(
      makeDeps(SHORT),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    expect(await tick({ ...SHORT, ...timed() })).toMatchObject({ claimed: 1, failed: 1 });
    await expectEndedByDeadline(view.jobId, 1000);
    expect(faults.calls.stop).toBe(0);
  });

  it("un `start` que contesta tarde: el trabajo que lanzó se detiene en la fuente igual", async () => {
    // The source launches the job, but its response does not arrive until the test releases it.
    let answer: () => void = () => {};
    faults.plan.start = { release: new Promise<void>((resolve) => (answer = resolve)) };
    const view = await submitQueryJob(
      makeDeps(SHORT),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    // The query ends by its deadline without waiting for the `start` response.
    expect(await tick({ ...SHORT, ...timed() })).toMatchObject({ claimed: 1, failed: 1 });
    await expectEndedByDeadline(view.jobId, 1000);
    expect(asyncSource.activity.cancelled).toBe(0);
    // The receipt arrives late: nobody saved it, so whoever receives it stops it, with a new
    // session (the query's already closed).
    answer();
    await until(async () => asyncSource.activity.cancelled === 1);
  });

  it("un `estimate` que nunca responde: termina por el plazo, sin lanzar nada en la fuente", async () => {
    faults.plan.estimate = "never";
    const view = await submitQueryJob(
      makeDeps(SHORT),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    expect(await tick({ ...SHORT, ...timed() })).toMatchObject({ claimed: 1, failed: 1 });
    await expectEndedByDeadline(view.jobId, 1000);
    expect(faults.calls.start).toBe(0);
    expect(asyncSource.activity.queries).toBe(0);
  });
});

describe("el umbral de aviso de la conexión, por la cola (ADR 0090)", () => {
  const MB = 1024 * 1024;
  /** A connection of the source that estimates and runs whole within a call. */
  let wholeConnection: string;

  beforeEach(async () => {
    const deps = makeDeps();
    wholeConnection = (
      await createConnection(roomy(deps), owner, {
        workspaceId,
        name: "Tienda que estima",
        connectorId: "memory-sql-whole",
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
    for (const connectionId of [asyncConnection, wholeConnection]) {
      await updateConnection(roomy(deps), owner, {
        workspaceId,
        connectionId,
        queryLimits: { confirmReadMb: 100 },
      });
    }
    estimated = { bytesRead: 300 * MB };
  });

  const history = () => db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));

  /** Calls the queue until the query ends. */
  async function drain(jobId: string) {
    for (let call = 0; call < 12; call += 1) {
      await expedite();
      await tick();
      const { status } = await rowOf(jobId);
      if (status !== "queued" && status !== "running") return;
    }
    throw new Error("the job did not finish");
  }

  for (const kind of ["trabajos", "entera"] as const) {
    const connectionOf = () => (kind === "trabajos" ? asyncConnection : wholeConnection);
    const source = () => (kind === "trabajos" ? asyncSource : sample);

    it(`sin confirmación termina rechazada y nada llega a la fuente (${kind})`, async () => {
      const view = await submitQueryJob(
        makeDeps(),
        editor,
        workspaceId,
        request(connectionOf(), CUSTOMERS),
      );
      expect(await tick()).toMatchObject({ claimed: 1, failed: 1 });
      const done = await getQueryJob(makeDeps(), editor, workspaceId, view.jobId);
      expect(done).toMatchObject({
        status: "failed",
        result: null,
        error: {
          code: "conflict",
          details: {
            reason: "read_confirmation_required",
            estimatedBytesRead: 300 * MB,
            confirmReadBytes: 100 * MB,
            withheld: false,
          },
        },
      });
      // The source only estimated: not one query, not one job launched, not one history row, and
      // the connection slot was left free.
      expect(faults.calls.estimate).toBe(1);
      expect(faults.calls.start).toBe(0);
      expect(source().activity.queries).toBe(0);
      expect(await history()).toHaveLength(0);
      expect(await slots()).toHaveLength(0);
    });

    it(`con lo aceptado corre y deja su fila en el historial (${kind})`, async () => {
      const view = await submitQueryJob(
        makeDeps(),
        editor,
        workspaceId,
        request(connectionOf(), CUSTOMERS, { confirmRead: { bytesRead: 300 * MB } }),
      );
      await drain(view.jobId);
      expect((await rowOf(view.jobId)).status).toBe("succeeded");
      expect(source().activity.queries).toBe(1);
      expect(await history()).toMatchObject([
        { id: view.jobId, status: "succeeded", readUnconfirmed: false },
      ]);
    });

    it(`lo aceptado no cubre una estimación mayor (${kind})`, async () => {
      const view = await submitQueryJob(
        makeDeps(),
        editor,
        workspaceId,
        request(connectionOf(), CUSTOMERS, { confirmRead: { bytesRead: 200 * MB } }),
      );
      await drain(view.jobId);
      expect((await rowOf(view.jobId)).error).toMatchObject({
        details: { reason: "read_confirmation_required", estimatedBytesRead: 300 * MB },
      });
      expect(source().activity.queries).toBe(0);
    });
  }

  it("la forma 4 de la consulta guardada puede ser un refresco; la 3 lleva lo aceptado; la 2 se lee sin confirmación", () => {
    const target = {
      connectionId: asyncConnection,
      text: CUSTOMERS,
      parameters: [],
      dataset: null,
    };
    // It went up from 3 to 4 with the refresh of the expired (task 31, ADR 0111), and from 4 to 5
    // with the page it is asked through (ADR 0183), and from 5 to 6 with the calculated columns (ADR 0520).
    expect(QUERY_JOB_REQUEST_VERSION).toBe(6);
    const now = readStoredRequest({
      schemaVersion: 3,
      target,
      params: {},
      confirmRead: { bytesRead: null },
    });
    expect(now.confirmRead).toEqual({ bytesRead: null });
    // A form 3 is read in today's and is not a refresh.
    expect(now.schemaVersion).toBe(6);
    expect(now).not.toHaveProperty("refresh");
    // Form 3 did not admit `refresh`: it does not slip in with the old number.
    expect(() =>
      readStoredRequest({
        schemaVersion: 3,
        target,
        params: {},
        refresh: {
          key: "a".repeat(64),
          keyLimits: { maxRows: 1, timeoutMs: 1, maxResultBytes: 1, maxBytesRead: 1 },
        },
      }),
    ).toThrow();
    const refreshing = readStoredRequest({
      schemaVersion: 4,
      target,
      params: {},
      refresh: {
        key: "a".repeat(64),
        keyLimits: { maxRows: 10, timeoutMs: 5000, maxResultBytes: 100, maxBytesRead: 1000 },
      },
    });
    expect(refreshing.refresh?.keyLimits.maxRows).toBe(10);
    // A key that is not a cache digest is rejected.
    expect(() =>
      readStoredRequest({
        schemaVersion: 4,
        target,
        params: {},
        refresh: {
          key: "no",
          keyLimits: { maxRows: 1, timeoutMs: 1, maxResultBytes: 1, maxBytesRead: 1 },
        },
      }),
    ).toThrow();
    const before = readStoredRequest({
      schemaVersion: 2,
      target,
      params: {},
      limits: { maxRows: 5 },
    });
    expect(before).toEqual({ schemaVersion: 6, target, params: {}, limits: { maxRows: 5 } });
    expect(before).not.toHaveProperty("confirmRead");
    // Form 2 did not admit the field: it does not slip in with the old number.
    expect(() =>
      readStoredRequest({ schemaVersion: 2, target, confirmRead: { bytesRead: 1 } }),
    ).toThrow();
  });

  it("la forma 5 puede llevar la página por la que se pidió; la 4 se lee sin página (ADR 0183)", () => {
    const target = {
      connectionId: asyncConnection,
      text: CUSTOMERS,
      parameters: [],
      dataset: null,
    };
    const refresh = {
      key: "b".repeat(64),
      keyLimits: { maxRows: 10, timeoutMs: 5000, maxResultBytes: 100, maxBytesRead: 1000 },
    };
    const pageId = uuidv7();
    const withPage = readStoredRequest({
      schemaVersion: 5,
      target,
      params: {},
      refresh,
      page: { pageId },
    });
    expect(withPage).toEqual({ schemaVersion: 6, target, params: {}, refresh, page: { pageId } });
    // A form 4 is read in today's, without a page: the most closed, the refresh asks for
    // `query.edit`.
    const four = readStoredRequest({ schemaVersion: 4, target, params: {}, refresh });
    expect(four).toEqual({ schemaVersion: 6, target, params: {}, refresh });
    expect(four).not.toHaveProperty("page");
    // Form 4 did not admit the page: it does not slip in with the old number.
    expect(() =>
      readStoredRequest({ schemaVersion: 4, target, params: {}, page: { pageId } }),
    ).toThrow();
    // The page is an object with its id and nothing else.
    expect(() =>
      readStoredRequest({ schemaVersion: 5, target, params: {}, page: { pageId, extra: 1 } }),
    ).toThrow();
  });

  it("la forma 6 lleva las columnas calculadas; la 5 no las admite (ADR 0520)", () => {
    const target = {
      connectionId: asyncConnection,
      text: CUSTOMERS,
      parameters: [],
      dataset: null,
    };
    const { dateUnit: _unit, ...id } = plainColumn("id", "integer");
    const { dateUnit: _none, ...twice } = plainColumn("doble", "decimal");
    const formula = {
      kind: "call",
      fn: "multiply",
      args: [
        { kind: "column", name: "id" },
        { kind: "value", type: "integer", value: "2" },
      ],
    };
    const whole = { ...target, columns: [id, { ...twice, formula }] };
    expect(readStoredRequest({ schemaVersion: 6, target: whole, params: {} }).target).toEqual(
      whole,
    );
    expect(readStoredRequest({ schemaVersion: 5, target, params: {} }).target).toEqual(target);
    // Without what adds them, its rows would arrive without the calculated ones and nobody would say so.
    expect(() => readStoredRequest({ schemaVersion: 5, target: whole, params: {} })).toThrow();
  });

  it("una consulta guardada con la forma 2 no corre sobre el umbral: nadie la confirmó", async () => {
    const id = uuidv7();
    const body = {
      schemaVersion: 2,
      target: { connectionId: wholeConnection, text: CUSTOMERS, parameters: [], dataset: null },
      params: {},
    };
    await db.insert(queryJob).values({
      id,
      workspaceId,
      userId: editor.userId,
      origin: "editor",
      connectionId: wholeConnection,
      request: await box.seal(JSON.stringify(body), `query-job/${workspaceId}/${id}`),
      requestVersion: 2,
    });
    await drain(id);
    expect((await rowOf(id)).error).toMatchObject({
      code: "conflict",
      details: { reason: "read_confirmation_required" },
    });
    expect(sample.activity.queries).toBe(0);
    // Under the threshold, the same saved query runs as always.
    estimated = { bytesRead: 5 * MB };
    const small = uuidv7();
    await db.insert(queryJob).values({
      id: small,
      workspaceId,
      userId: editor.userId,
      origin: "editor",
      connectionId: wholeConnection,
      request: await box.seal(JSON.stringify(body), `query-job/${workspaceId}/${small}`),
      requestVersion: 2,
    });
    await drain(small);
    expect((await rowOf(small)).status).toBe("succeeded");
  });

  it("una consulta guardada con la forma 3, tal como la escribía main, corre igual con la forma 4: con lo aceptado, deja su resultado y no es un refresco", async () => {
    // The body and the row, as `submitQueryJob` left them before task 31 (review): form 3, with
    // what whoever asked accepted to read, and without a refresh key.
    const id = uuidv7();
    const body = {
      schemaVersion: 3,
      target: { connectionId: wholeConnection, text: CUSTOMERS, parameters: [], dataset: null },
      params: {},
      limits: { maxRows: 2 },
      confirmRead: { bytesRead: 300 * MB },
    };
    await db.insert(queryJob).values({
      id,
      workspaceId,
      userId: editor.userId,
      origin: "editor",
      connectionId: wholeConnection,
      request: await box.seal(JSON.stringify(body), `query-job/${workspaceId}/${id}`),
      requestVersion: 3,
    });
    await drain(id);
    const row = await rowOf(id);
    // It ran over the threshold because it brings what was accepted, and was left as a common long
    // query.
    expect(row).toMatchObject({ status: "succeeded", error: null, refreshKey: null });
    expect(row.resultKey).not.toBeNull();
    expect(sample.activity.queries).toBe(1);
    const view = await getQueryJob(makeDeps(), editor, workspaceId, id);
    expect(view.result).toMatchObject({ truncated: true, stale: false, refresh: null });
    expect(view.result?.rows).toHaveLength(2);
  });
});

describe("cerrar la consulta y soltar su lugar van juntos", () => {
  /** Releasing a slot fails, as if the process died between closing the query and releasing it. */
  async function failReleases(event: "delete" | "update" = "delete") {
    await db.execute(sql`create or replace function slot_release_fail() returns trigger as $$
      begin
        raise exception 'el proceso murió al soltar el lugar';
      end $$ language plpgsql`);
    await db.execute(
      sql.raw(`create trigger slot_release_fails before ${event} on query_slot
        for each row execute function slot_release_fail()`),
    );
  }
  const restoreReleases = () =>
    db.execute(sql`drop trigger if exists slot_release_fails on query_slot`);

  /** Slots no query has noted: nobody is going to release them, they only expire. */
  async function ownerlessSlots(): Promise<number> {
    const found = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from query_slot s
          where not exists (select 1 from query_job j where j.slot_id = s.id)`,
    );
    return found.rows[0]?.n ?? 0;
  }

  it("si soltar el lugar falla al terminar, la consulta no queda cerrada con un lugar sin dueño", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    await failReleases();
    try {
      await tick().catch(() => {});
    } finally {
      await restoreReleases();
    }
    expect(await ownerlessSlots()).toBe(0);
    // It is still open, with its slot noted: the cleanup of the interrupted collects it.
    expect((await rowOf(view.jobId)).status).toBe("running");
    expect(await slots()).toHaveLength(1);
  });

  it("si soltar el lugar falla al dar una consulta por interrumpida, no queda cerrada con su lugar sin dueño", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    const slot = await acquireSlot(db, inlineConnection, makeDeps().concurrency, {
      userId: editor.userId,
      holdMs: 30 * 60_000,
      wait: false,
    });
    await db
      .update(queryJob)
      .set({
        status: "running",
        leaseUntil: sql`now() - interval '1 second'`,
        slotId: slot?.id ?? null,
      })
      .where(eq(queryJob.id, view.jobId));
    await failReleases();
    try {
      await getQueryJob(makeDeps(), editor, workspaceId, view.jobId).catch(() => {});
    } finally {
      await restoreReleases();
    }
    expect(await ownerlessSlots()).toBe(0);
    expect((await rowOf(view.jobId)).status).toBe("running");
    // With the database back, the next call closes it and releases the slot, both things.
    const seen = await getQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(seen).toMatchObject({ status: "failed", error: { details: { reason: "abandoned" } } });
    expect(await slots()).toHaveLength(0);
  });

  it("si acortar el lugar falla al dar una consulta por interrumpida (ya tenía su tiempo fijado), tampoco queda cerrada", async () => {
    const view = await submitQueryJob(
      makeDeps(),
      editor,
      workspaceId,
      request(inlineConnection, INLINE_CUSTOMERS),
    );
    const slot = await acquireSlot(db, inlineConnection, makeDeps().concurrency, {
      userId: editor.userId,
      holdMs: 30 * 60_000,
      wait: false,
    });
    await db
      .update(queryJob)
      .set({
        status: "running",
        leaseUntil: sql`now() - interval '1 second'`,
        deadlineAt: sql`now() + interval '5 minutes'`,
        slotId: slot?.id ?? null,
      })
      .where(eq(queryJob.id, view.jobId));
    await failReleases("update");
    try {
      await getQueryJob(makeDeps(), editor, workspaceId, view.jobId).catch(() => {});
    } finally {
      await restoreReleases();
    }
    expect(await ownerlessSlots()).toBe(0);
    expect((await rowOf(view.jobId)).status).toBe("running");
    // With the database back, the next call closes it and shortens the slot, both things.
    const seen = await getQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(seen).toMatchObject({ status: "failed", error: { details: { reason: "abandoned" } } });
    const left = await db.execute<{ seconds: number }>(
      sql`select extract(epoch from expires_at - now())::float8 as seconds from query_slot`,
    );
    expect(left.rows).toHaveLength(1);
    expect(left.rows[0]?.seconds).toBeLessThan(400);
  });
});

describe("los topes por persona en la cola de consultas largas (tarea 24, ADR 0114)", () => {
  const submit = (who: Actor, deps = makeDeps(), origin: QueryJobRequest["origin"] = "editor") =>
    submitQueryJob(deps, who, workspaceId, request(inlineConnection, INLINE_CUSTOMERS, { origin }));

  it("una persona no puede tener más consultas largas pendientes que su tope: se rechaza con su razón", async () => {
    const deps = makeDeps({ maxJobsPerPerson: 2 });
    await submit(editor, deps);
    await submit(editor, deps);
    const error = await failure(submit(editor, deps));
    expect(error.code).toBe("rate_limited");
    expect(error.details).toMatchObject({ reason: "person_jobs_limit", maxJobsPerPerson: 2 });
    // Another person is not affected.
    await submit(owner, deps);
    // On finishing their own, they can again.
    await tick(deps, { maxWhole: 5, maxTotal: 5 });
    await submit(editor, deps);
  });

  it("los refrescos y el precalentado no cuentan para el tope de la consulta larga", async () => {
    const deps = makeDeps({ maxJobsPerPerson: 1 });
    // The prewarming asked through the queue (origin `prewarm`) and a refresh (with its key).
    await submit(editor, deps, "prewarm");
    await submit(editor, deps, "prewarm");
    await db.execute(sql`
      insert into query_job (id, workspace_id, user_id, origin, connection_id, status, request, request_version, refresh_key)
      select ${uuidv7()}, workspace_id, user_id, 'editor', connection_id, 'queued', 'sellado', 3, 'llave-1'
      from query_job limit 1`);
    // Theirs still fits, once.
    await submit(editor, deps);
    const error = await failure(submit(editor, deps));
    expect(error.details).toMatchObject({ reason: "person_jobs_limit" });
  });

  it("en el borde, con muchos pedidos a la vez, el tope no se pasa nunca", async () => {
    const deps = makeDeps({ maxJobsPerPerson: 3 });
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => submit(editor, deps)),
    );
    const accepted = results.filter((r) => r.status === "fulfilled");
    expect(accepted).toHaveLength(3);
    for (const result of results) {
      if (result.status === "fulfilled") continue;
      expect(isAppError(result.reason) && result.reason.details).toMatchObject({
        reason: "person_jobs_limit",
      });
    }
    const open = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from query_job where user_id = ${editor.userId}`,
    );
    expect(open.rows[0]?.n).toBe(3);
  });

  it("la cola se toma por turnos entre personas: quien tiene muchos no pone a los demás detrás", async () => {
    const deps = makeDeps();
    const mine = [];
    for (let i = 0; i < 4; i++) mine.push((await submit(editor, deps)).jobId);
    const theirs = (await submit(owner, deps)).jobId;
    // Two slots in the call: the first of each person, although Ana's arrived after Beto's four.
    expect(await tick(deps, { maxWhole: 2, maxTotal: 2 })).toMatchObject({ claimed: 2 });
    expect((await rowOf(theirs)).status).toBe("succeeded");
    expect((await rowOf(mine[0] as string)).status).toBe("succeeded");
    expect((await rowOf(mine[1] as string)).status).toBe("queued");
  });

  it("una consulta con un lugar que ya no existe no corre sin lugar: pide uno, y si no hay, espera", async () => {
    await db
      .update(connection)
      .set({ queryMaxConcurrent: 1 })
      .where(eq(connection.id, inlineConnection));
    const deps = makeDeps();
    const held = await acquireSlot(db, inlineConnection, deps.concurrency, {
      userId: owner.userId,
      holdMs: 60_000,
      wait: false,
    });
    expect(held).not.toBeNull();
    const view = await submit(editor, deps);
    // It was left pointing to a slot that is no longer there (migration 0034 empties the slots).
    await db.update(queryJob).set({ slotId: uuidv7() }).where(eq(queryJob.id, view.jobId));
    expect(await tick(deps)).toMatchObject({ claimed: 1, waiting: 1, succeeded: 0 });
    expect(await runningSlots(inlineConnection)).toBe(1);
    expect((await rowOf(view.jobId)).slotId).toBeNull();
    await held?.release();
    await expedite();
    expect(await tick(deps)).toMatchObject({ claimed: 1, succeeded: 1 });
  });

  it("el tope por persona vale también para la cola: una persona no corre más que su tope a la vez", async () => {
    const deps = makeDeps({ concurrency: { ...makeDeps().concurrency, maxPerPerson: 1 } });
    const a = (await submit(editor, deps)).jobId;
    const b = (await submit(editor, deps)).jobId;
    const open = closeGate();
    const running = tick(deps, { maxWhole: 2, maxTotal: 2 });
    try {
      // One runs (held in the source) and the other goes back to the queue: its person is at their
      // cap.
      await until(async () => {
        const rows = await Promise.all([rowOf(a), rowOf(b)]);
        return gate.held === 1 && rows.filter((row) => row.status === "queued").length === 1;
      });
      expect(await runningSlots(inlineConnection)).toBe(1);
    } finally {
      open();
    }
    expect(await running).toMatchObject({ claimed: 2, succeeded: 1, waiting: 1 });
  });

  it("una consulta larga de segundo plano no se pone delante de una persona en la cola de lugares", async () => {
    const deps = makeDeps({ concurrency: { ...makeDeps().concurrency, maxConcurrent: 2 } });
    // With cap 2, the background has 1 slot.
    const first = (await submit(editor, deps, "prewarm")).jobId;
    const second = (await submit(owner, deps, "prewarm")).jobId;
    const open = closeGate();
    const running = tick(deps, { maxWhole: 2, maxTotal: 2 });
    try {
      await until(async () => {
        const rows = await Promise.all([rowOf(first), rowOf(second)]);
        return gate.held === 1 && rows.filter((row) => row.status === "queued").length === 1;
      });
      expect(await runningSlots(inlineConnection)).toBe(1);
    } finally {
      open();
    }
    await running;
  });
});

describe("revisión de la tarea 24: una consulta larga sin lugar no frena a las de otras conexiones", () => {
  it("con una conexión llena, la consulta larga de otra persona en otra conexión se toma igual", async () => {
    // The slow connection has a single slot, and someone occupies it for a long while.
    await db
      .update(connection)
      .set({ queryMaxConcurrent: 1 })
      .where(eq(connection.id, slowConnection));
    const deps = makeDeps();
    const held = await acquireSlot(db, slowConnection, deps.concurrency, {
      userId: viewer.userId,
      holdMs: 60 * 60_000,
      wait: false,
    });
    expect(held).not.toBeNull();
    // Beto asks for a long query there: it is taken, finds no slot and goes back to the queue.
    const blocked = (
      await submitQueryJob(deps, editor, workspaceId, request(slowConnection, INLINE_CUSTOMERS))
    ).jobId;
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    // Ana asks for one on another connection, free: it runs.
    const first = (
      await submitQueryJob(deps, owner, workspaceId, request(inlineConnection, INLINE_CUSTOMERS))
    ).jobId;
    expect(await tick()).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await rowOf(first)).status).toBe("succeeded");
    // Ana asks for another on the free connection. Beto's still has no slot. Each task call takes
    // one whole query (`WHOLE_RUNS_PER_TICK`), and between one call and the next a minute passes:
    // more than the wait of the one that found no slot (`NO_SLOT_RETRY_MS`), so on each call both
    // can be taken. The minute is moved forward with SQL, the same for all: the order they arrived
    // in does not change. Ana's has to be taken all the same.
    const second = (
      await submitQueryJob(deps, owner, workspaceId, request(inlineConnection, INLINE_CUSTOMERS))
    ).jobId;
    const aMinuteLater = () =>
      db.execute(
        sql`update query_job set run_after = run_after - interval '1 minute' where status = 'queued'`,
      );
    for (let i = 0; i < 6 && (await rowOf(second)).status !== "succeeded"; i++) {
      await aMinuteLater();
      await tick();
    }
    expect((await rowOf(second)).status).toBe("succeeded");
    expect((await rowOf(blocked)).status).toBe("queued");
    await held?.release();
  });

  it("los turnos de las consultas enteras no cuentan las tomas de una fuente que lanza trabajos", async () => {
    const deps = makeDeps();
    // Ana has already had a whole query taken.
    const before = (
      await submitQueryJob(deps, owner, workspaceId, request(inlineConnection, INLINE_CUSTOMERS))
    ).jobId;
    expect(await tick({}, { maxWhole: 1, maxTotal: 1 })).toMatchObject({ succeeded: 1 });
    expect((await rowOf(before)).claimedAt).not.toBeNull();
    // Beto, afterwards, a job on the source that launches them: it keeps running and is taken on
    // each call, but a whole query was never taken from them.
    const launched = (
      await submitQueryJob(deps, editor, workspaceId, request(asyncConnection, CUSTOMERS))
    ).jobId;
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    expect((await rowOf(launched)).status).toBe("running");
    // Both ask for a whole one, Ana first. It is Beto's turn: of the whole ones, it is who has gone
    // longest without one taken (never).
    const hers = (
      await submitQueryJob(deps, owner, workspaceId, request(inlineConnection, INLINE_CUSTOMERS))
    ).jobId;
    const his = (
      await submitQueryJob(deps, editor, workspaceId, request(inlineConnection, INLINE_CUSTOMERS))
    ).jobId;
    expect(await tick({}, { maxWhole: 1, maxTotal: 1 })).toMatchObject({ claimed: 1 });
    expect((await rowOf(his)).status).toBe("succeeded");
    expect((await rowOf(hers)).status).toBe("queued");
  });

  it("una llamada que está tomando una consulta no deja a otra llamada sin tomar la siguiente", async ({
    signal,
  }) => {
    const deps = makeDeps();
    const first = (
      await submitQueryJob(deps, editor, workspaceId, request(inlineConnection, INLINE_CUSTOMERS))
    ).jobId;
    const second = (
      await submitQueryJob(deps, owner, workspaceId, request(inlineConnection, INLINE_CUSTOMERS))
    ).jobId;
    // The first call is left stopped just on taking the first query, with its transaction open: a
    // trigger makes it wait for a row the test has taken. No time is measured: the fact is waited
    // for (the database says that write waits for a lock).
    await db.execute(sql`create table if not exists claim_gate (job_id uuid primary key)`);
    await db.execute(sql`truncate claim_gate`);
    await db.execute(sql`insert into claim_gate (job_id) values (${first})`);
    await db.execute(sql`create or replace function claim_hold() returns trigger as $$
      begin
        if new.status = 'running' and old.status = 'queued' then
          perform 1 from claim_gate where job_id = new.id for update;
        end if;
        return new;
      end $$ language plpgsql`);
    await db.execute(sql`create trigger claim_hold_watch before update on query_job
      for each row execute function claim_hold()`);
    let open: () => void = () => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    let holding: () => void = () => {};
    const isHolding = new Promise<void>((resolve) => {
      holding = resolve;
    });
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from claim_gate where job_id = ${first} for update`);
      holding();
      await opened;
    });
    try {
      await isHolding;
      const stuck = tick({}, { maxWhole: 1, maxTotal: 1 });
      stuck.catch(() => {});
      for (;;) {
        signal.throwIfAborted();
        const waiting = await db.execute<{ n: number }>(sql`
          select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and query ilike 'update "query_job"%'`);
        if ((waiting.rows[0]?.n ?? 0) > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      // Another call, at once (another instance, or the one that starts on asking a query): it takes
      // the next one. Before it took nothing: the first call had all the candidates locked.
      expect(await tick({}, { maxWhole: 1, maxTotal: 1 })).toMatchObject({
        claimed: 1,
        succeeded: 1,
      });
      expect((await rowOf(second)).status).toBe("succeeded");
      expect((await rowOf(first)).status).toBe("queued");
      open();
      expect(await stuck).toMatchObject({ claimed: 1, succeeded: 1 });
      expect((await rowOf(first)).status).toBe("succeeded");
    } finally {
      open();
      await holder;
      await db.execute(sql`drop trigger if exists claim_hold_watch on query_job`);
    }
  });
});

// Each test of the group chains hundreds or thousands of statements, one after another, and none
// measures how long it takes: they count task calls, not time. With Vitest's 5 s, whether they passed
// depended on how fast the machine was. The group deadline only catches a hang (ADR 0158).
describe("la cola con una conexión llena (ADR 0118, segunda ronda)", {
  timeout: HANG_LIMIT_MS,
}, () => {
  /**
   * The block's dependencies: the usual ones, with cache. A refresh of the expired belongs to a
   * dataset, and without cache it does not go to the source (`no_cache`, ADR 0111): here it has to
   * occupy its slot and run like any query. Inline queries do not look at the cache, so nothing changes
   * for them.
   */
  const cachedDeps = (overrides: Partial<QueryJobDeps> = {}): QueryJobDeps => {
    const cache = createPostgresCache(db);
    const now = () => new Date();
    return makeDeps({
      queryCache: {
        results: createResultCache({
          cache,
          files,
          inlineMaxBytes: 256 * 1024,
          maxAgeMs: 60 * 60_000,
          now,
          pollMs: { min: 10, max: 50 },
        }),
        cache,
        installation: installationPolicyOf(60),
        maxAgeMs: 60 * 60_000,
        now,
      },
      ...overrides,
    });
  };
  const cachedTick = (overrides: Partial<QueryJobDeps> = {}, options = {}) =>
    runQueryJobs(cachedDeps(overrides), options);

  // They count task calls, not time. The rule: the slots long queries hold are never more than
  // those that are going to run before the next chance.
  const newEditor = async (): Promise<Actor> => {
    const created = await insertUser(db, `e-${uuidv7()}@ejemplo.test`);
    return addMember(db, workspaceId, created.id, "editor");
  };

  /** A new inline connection, with its cap if asked. */
  async function conn(name: string, cap: number | null): Promise<string> {
    const created = await createConnection(roomy(makeDeps()), owner, {
      workspaceId,
      name: `${name} ${uuidv7().slice(-6)}`,
      connectorId: "memory-inline",
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
    });
    if (cap !== null) {
      await db
        .update(connection)
        .set({ queryMaxConcurrent: cap })
        .where(eq(connection.id, created.id));
    }
    return created.id;
  }

  /** Occupies a slot of the connection, like someone with a heavy query running. */
  async function holdOne(
    connectionId: string,
    cap: number,
    concurrency = cachedDeps().concurrency,
  ): Promise<Slot> {
    // Each time, a different person: what is occupied is the connection slot, not anyone's cap.
    const held = await acquireSlot(db, connectionId, slotPolicyFor(concurrency, cap), {
      userId: (await newEditor()).userId,
      holdMs: 60 * 60_000,
      wait: false,
    });
    if (held === null) throw new Error("the slot was not taken");
    return held;
  }

  /** The cache key of a refresh: a digest of 64 hexadecimal digits. */
  const digestOf = (name: string) => createHash("sha256").update(name).digest("hex");

  /** The published dataset of each connection, whose refreshes are asked. */
  const datasets = new Map<string, string>();
  async function datasetOn(connectionId: string): Promise<string> {
    const known = datasets.get(connectionId);
    if (known !== undefined) return known;
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId,
      name: `Clientes ${uuidv7().slice(-6)}`,
      query: INLINE_CUSTOMERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, owner, { workspaceId, datasetId: created.id, publish: true });
    datasets.set(connectionId, created.id);
    return created.id;
  }

  /**
   * A refresh of the expired, asked as whoever receives the expired asks it (`submitRefreshJob`,
   * the same path in main, in the first round and here: red with any of them comes from how the
   * queue behaves, not from a missing function). Returns its number.
   */
  const refreshOf = async (
    who: Actor,
    connectionId: string,
    name: string,
    deps = cachedDeps(),
  ): Promise<string> => {
    const key = digestOf(name);
    const state = await submitRefreshJob(deps, {
      actor: who,
      workspaceId,
      datasetId: await datasetOn(connectionId),
      key,
      params: {},
      limits: CEILING,
      origin: "editor",
    });
    if (state !== "started") throw new Error(`the refresh was not queued: ${state}`);
    const [row] = await db
      .select({ id: queryJob.id })
      .from(queryJob)
      .where(and(eq(queryJob.workspaceId, workspaceId), eq(queryJob.refreshKey, key)));
    if (row === undefined) throw new Error("the refresh was not saved");
    return row.id;
  };

  /**
   * Someone asks through the direct queue, without waiting: do they get in? If they do, they
   * release right away.
   */
  const directEnters = async (
    c: string,
    cap: number,
    who: Actor,
    concurrency = cachedDeps().concurrency,
  ): Promise<boolean> => {
    const slot = await acquireSlot(db, c, slotPolicyFor(concurrency, cap), {
      userId: who.userId,
      holdMs: 60_000,
      wait: false,
    });
    await slot?.release();
    return slot !== null;
  };

  const submitTo = async (c: string, deps = cachedDeps(), who?: Actor): Promise<string> =>
    (
      await submitQueryJob(
        deps,
        who ?? (await newEditor()),
        workspaceId,
        request(c, INLINE_CUSTOMERS),
      )
    ).jobId;

  /** A wait that only returns when the test wakes it; it remembers the notices. */
  function waker() {
    let generation = 0;
    let seen = 0;
    const listeners = new Set<() => void>();
    return {
      wake: () => {
        generation += 1;
        for (const listener of [...listeners]) listener();
      },
      sleep: (_ms: number, signal: AbortSignal | undefined) =>
        new Promise<void>((resolve) => {
          if (signal?.aborted) return resolve();
          if (generation !== seen) {
            seen = generation;
            return resolve();
          }
          const done = () => {
            seen = generation;
            listeners.delete(done);
            signal?.removeEventListener("abort", done);
            resolve();
          };
          listeners.add(done);
          signal?.addEventListener("abort", done, { once: true });
        }),
    };
  }

  /**
   * Whoever arrives at the direct queue and waits, waking only when the test says so. Their maximum
   * wait is the cap of a hang and not the 2 s of the dependencies: the product counts it with its
   * clock since they arrive, and between one wake-up and another whole task calls run. With 2 s, a
   * slow machine rejected them with `connection_busy` (ADR 0158).
   */
  async function directWaiter(c: string, cap: number, signal: AbortSignal) {
    const w = waker();
    const stop = new AbortController();
    const who = await newEditor();
    const before = (await db.select().from(querySlot).where(eq(querySlot.connectionId, c))).filter(
      (row) => row.state === "waiting",
    ).length;
    const concurrency = { ...cachedDeps().concurrency, maxWaitMs: HANG_LIMIT_MS };
    const slot = acquireSlot(db, c, slotPolicyFor(concurrency, cap), {
      userId: who.userId,
      holdMs: 60 * 60_000,
      wait: true,
      signal: AbortSignal.any([signal, stop.signal]),
      sleep: w.sleep,
    });
    await until(
      async () =>
        (await db.select().from(querySlot).where(eq(querySlot.connectionId, c))).filter(
          (row) => row.state === "waiting",
        ).length ===
        before + 1,
    );
    return { wake: w.wake, stop, slot, who };
  }

  it("E1: ocho personas con una consulta larga en una conexión vacía de tope 4 (serverless): la cola directa entra antes y después de cada llamada", async () => {
    const x = await conn("x", 4);
    for (let i = 0; i < 8; i++) await submitTo(x);
    const d = await newEditor();
    expect(await directEnters(x, 4, d)).toBe(true);
    for (let n = 1; n <= 6; n++) {
      await expedite();
      const res = await cachedTick();
      // One whole query per call, and the connection's direct queue stays open.
      expect(res.succeeded).toBe(1);
      expect(await runningSlots(x)).toBe(0);
      expect(await directEnters(x, 4, d)).toBe(true);
    }
  });

  it("E1s: lo mismo en modo servidor: las ocho corren sin ninguna llamada de tareas", async () => {
    const x = await conn("x", 4);
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) ids.push(await submitTo(x, cachedDeps({ resident: true })));
    await until(async () => {
      const rows = await Promise.all(ids.map(rowOf));
      return rows.every((row) => row.status === "succeeded");
    });
    expect(await directEnters(x, 4, await newEditor())).toBe(true);
  });

  it("E1s con las ocho corredoras ocupadas en otra conexión: la cola directa entra, y al soltarse corren las ocho sin llamada de tareas", async () => {
    const open = closeGate();
    const x = await conn("x", 4);
    const xs: string[] = [];
    const busy: string[] = [];
    try {
      // The eight runners of the process are left occupied with queries held in the source.
      const [y1, y2] = [await conn("ocupada-1", 4), await conn("ocupada-2", 4)];
      for (let i = 0; i < 8; i++) {
        busy.push(await submitTo(i < 4 ? y1 : y2, cachedDeps({ resident: true })));
      }
      await until(async () => gate.held === 8);
      // The eight of X are asked with all runners occupied: the wake-up stays pending.
      for (let i = 0; i < 8; i++) xs.push(await submitTo(x, cachedDeps({ resident: true })));
      for (const id of xs) expect((await rowOf(id)).status).toBe("queued");
      // Nobody runs in X, and at most one of the eight holds a slot: the direct queue gets in.
      expect(await runningSlots(x)).toBe(0);
      expect(await directEnters(x, 4, await newEditor())).toBe(true);
    } finally {
      open();
    }
    // The runners are released: the first one that finishes attends the pending wake-up, and the
    // eight of X run without anyone calling the tasks.
    await until(async () => {
      const rows = await Promise.all([...xs, ...busy].map(rowOf));
      return rows.every((row) => row.status === "succeeded");
    });
    expect(await directEnters(x, 4, await newEditor())).toBe(true);
  });

  it("con las ocho corredoras ocupadas, la primera que termina atiende el despertar pendiente aunque las otras siete sigan ocupadas", async () => {
    // Without the pending wake-up, what was asked with the eight occupied only ran if another runner
    // finished later and woke on its own: here only one finishes, and the other seven stay held in
    // the source until the end.
    const open = closeGate();
    const busy: string[] = [];
    let waiting = "";
    try {
      const [y1, y2] = [await conn("ocupada-1", 4), await conn("ocupada-2", 4)];
      for (let i = 0; i < 8; i++) {
        busy.push(await submitTo(i < 4 ? y1 : y2, cachedDeps({ resident: true })));
      }
      await until(async () => gate.held === 8);
      // It is asked with the eight occupied: the wake-up stays pending.
      waiting = await submitTo(await conn("x", 4), cachedDeps({ resident: true }));
      expect((await rowOf(waiting)).status).toBe("queued");
      // Only one of the eight finishes.
      letOneThrough();
      // The one that finished attends the wake-up: X's reaches the source, next to the seven still
      // there.
      await until(async () => (await rowOf(waiting)).status === "running" && gate.held === 8);
      expect(
        (await Promise.all(busy.map(rowOf))).filter((row) => row.status === "succeeded"),
      ).toHaveLength(1);
    } finally {
      open();
    }
    await until(async () => {
      const rows = await Promise.all([...busy, waiting].map(rowOf));
      return rows.every((row) => row.status === "succeeded");
    });
  });

  it("E3: un refresco pendiente en X (tope 1) y consultas de primer plano llegando a Y: X sigue abierta, y el refresco corre en cuanto paran las llegadas", async () => {
    const x = await conn("x", 1);
    const y = await conn("y", 4);
    const refresh = await refreshOf(await newEditor(), x, "e3");
    const d = await newEditor();
    expect(await directEnters(x, 1, d)).toBe(true);
    for (let n = 1; n <= 10; n++) {
      await submitTo(y);
      await expedite();
      const res = await cachedTick();
      expect(res.succeeded).toBe(1);
      // The foreground goes first (ADR 0111): the refresh does not run, and does not hold X either.
      expect((await rowOf(refresh)).status).toBe("queued");
      expect(await runningSlots(x)).toBe(0);
      expect(await directEnters(x, 1, d)).toBe(true);
    }
    // Arrivals stop: the refresh runs in the next call.
    await expedite();
    expect(await cachedTick()).toMatchObject({ succeeded: 1 });
    expect((await rowOf(refresh)).status).toBe("succeeded");
    expect(await directEnters(x, 1, d)).toBe(true);
  });

  it("E5b: 25 conexiones con una consulta vieja que no puede tomar lugar y consultas nuevas llegando; la 26 corre en la primera llamada y su cola directa entra", async () => {
    const concurrency = { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000, maxPerPerson: 1 };
    const deps = () => cachedDeps({ concurrency });
    const flow: string[] = [];
    for (let i = 0; i < 25; i++) {
      const c = await conn(`vieja-${i}`, 2);
      flow.push(c);
      // Its person already occupies their only slot on another connection: their query cannot take
      // a slot.
      const p = await newEditor();
      const held = await acquireSlot(db, await conn(`de-${i}`, 4), slotPolicyFor(concurrency, 4), {
        userId: p.userId,
        holdMs: 60 * 60_000,
        wait: false,
      });
      expect(held).not.toBeNull();
      await submitTo(c, deps(), p);
    }
    const free = await conn("libre-26", 1);
    const j26 = await submitTo(free, deps());
    const d = await newEditor();
    for (let n = 1; n <= 12; n++) {
      await submitTo(flow[n % 25] as string, deps());
      await expedite();
      const res = await runQueryJobs(deps(), {});
      expect(res.succeeded).toBe(1);
      expect((await rowOf(j26)).status).toBe("succeeded");
      expect(await directEnters(free, 1, d, concurrency)).toBe(true);
    }
  });

  it("cabeza de fila: con 25 conexiones llenas y consultas más viejas, la de la 26, con lugar, corre en la primera llamada (con diez intentos o con uno)", async () => {
    for (const total of [undefined, 1] as const) {
      await db.execute(sql`truncate query_job, query_slot, query_job_signal`);
      for (let i = 0; i < 25; i++) {
        const c = await conn(`llena-${i}`, 1);
        await holdOne(c, 1);
        await submitTo(c);
      }
      const free = await conn("libre-26", 1);
      const j26 = await submitTo(free);
      await expedite();
      const res = await cachedTick({}, total === undefined ? {} : { maxWhole: 1, maxTotal: 1 });
      expect(res.succeeded).toBe(1);
      expect((await rowOf(j26)).status).toBe("succeeded");
    }
  });

  it("cabeza de fila: si se libera la conexión de una más vieja, quien llega después a su cola directa no le pasa por delante", async ({
    signal,
  }) => {
    const x1 = await conn("x1", 1);
    const x2 = await conn("x2", 1);
    const holder = await holdOne(x1, 1);
    const older = await submitTo(x1);
    const newer = await submitTo(x2);
    // X2's runs first: X1's has no slot and does not stop it.
    await expedite();
    expect(await cachedTick()).toMatchObject({ succeeded: 1 });
    expect((await rowOf(newer)).status).toBe("succeeded");
    // Someone waits in X1 and the slot is released: it belongs to the oldest.
    const waiting = await directWaiter(x1, 1, signal);
    await holder.release();
    waiting.wake();
    waiting.wake();
    expect(await directEnters(x1, 1, await newEditor())).toBe(false);
    expect(await runningSlots(x1)).toBe(0);
    await expedite();
    expect(await cachedTick()).toMatchObject({ succeeded: 1 });
    expect((await rowOf(older)).status).toBe("succeeded");
    waiting.wake();
    const slot = await waiting.slot;
    waiting.stop.abort();
    expect(slot).not.toBeNull();
    await slot?.release();
  });

  it("un refresco de una conexión libre se toma aunque haya una consulta larga sin lugar en otra (reproducción 2 de otro cambio)", async () => {
    await db
      .update(connection)
      .set({ queryMaxConcurrent: 1 })
      .where(eq(connection.id, slowConnection));
    await holdOne(slowConnection, 1);
    const blocked = await submitTo(slowConnection, cachedDeps(), editor);
    const refresh = await refreshOf(owner, inlineConnection, "llave-libre");
    const out = await cachedTick();
    // The refresh is the active one (the query without a slot does not stop it) and is tried first.
    expect(out).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await rowOf(refresh)).status).toBe("succeeded");
    expect((await rowOf(blocked)).status).toBe("queued");
  });

  it("una consulta larga más vieja entra antes que quienes llegan después a la cola directa: seis rondas (reproducción 1 de otro cambio)", async ({
    signal,
  }) => {
    const c = await conn("de la cola", 1);
    let current: Slot | null = await holdOne(c, 1);
    // The task call runs often: the signal is current (only whoever runs renews it).
    await cachedTick();
    for (let round = 0; round < 6; round++) {
      // The long query is asked with the connection full; no call runs yet.
      const jobId = await submitTo(c);
      // Someone arrives later at the direct queue, the slot is released and they look (twice).
      const waiting = await directWaiter(c, 1, signal);
      await current?.release();
      waiting.wake();
      waiting.wake();
      // The slot was left free and whoever arrived later did not take it: it belongs to the long
      // query.
      expect(await directEnters(c, 1, await newEditor())).toBe(false);
      expect(await runningSlots(c)).toBe(0);
      // The call takes it and runs.
      await expedite();
      expect(await cachedTick()).toMatchObject({ succeeded: 1 });
      expect((await rowOf(jobId)).status).toBe("succeeded");
      // And on finishing, whoever was waiting gets in.
      waiting.wake();
      current = await waiting.slot;
      waiting.stop.abort();
      expect(current).not.toBeNull();
    }
    await current?.release();
  });

  it("sin una llamada de tareas dentro de la vigencia nada retiene: la cola directa entra aunque haya una consulta larga más vieja, y retiene desde que una llamada renueva la señal", async () => {
    const c = await conn("sin llamada", 1);
    let holder = await holdOne(c, 1);
    const jobId = await submitTo(c);
    await holder.release();
    // The request writes the list and does not renew it (ADR 0118, second round): without anyone to
    // run the long query before the next chance, holding the slot for it serves nobody.
    expect(await directEnters(c, 1, await newEditor())).toBe(true);
    // A call tries it without a slot and renews the signal: from there on, the slot that is released
    // is its own.
    holder = await holdOne(c, 1);
    await expedite();
    expect(await cachedTick()).toMatchObject({ claimed: 1, waiting: 1 });
    await holder.release();
    expect(await directEnters(c, 1, await newEditor())).toBe(false);
    expect(await cachedTick()).toMatchObject({ succeeded: 1 });
    expect((await rowOf(jobId)).status).toBe("succeeded");
  });

  it("lo de primer plano se honra: la activa corre en la llamada siguiente aunque lleguen personas nuevas, que esperan a lo más una llamada (ADR 0118, excepción a P4)", async () => {
    const x = await conn("x", 1);
    const y = await conn("y", 4);
    // A person already served: the new ones go before them in the order of the take (ADR 0114).
    const served = await newEditor();
    await submitTo(y, cachedDeps(), served);
    expect(await cachedTick()).toMatchObject({ succeeded: 1 });
    const l = await submitTo(x, cachedDeps(), served);
    const d = await newEditor();
    const arrivals: string[] = [];
    const closed: number[] = [];
    let ranAt: number | null = null;
    for (let n = 1; n <= 6; n++) {
      arrivals.push(await submitTo(y));
      await expedite();
      expect(await cachedTick()).toMatchObject({ succeeded: 1 });
      if (ranAt === null && (await rowOf(l)).status === "succeeded") ranAt = n;
      if (!(await directEnters(x, 1, d))) closed.push(n);
      // Each person that arrived waits at most one call.
      for (const [k, id] of arrivals.entries()) {
        if (k + 1 < n) expect((await rowOf(id)).status).toBe("succeeded");
      }
    }
    // The active one ran in the call after the one that left it at the head, and X was closed at
    // most one call: what it held, ran.
    expect(ranAt).toBe(2);
    expect(closed.length).toBeLessThanOrEqual(1);
  });

  it("un refresco con su conexión llena y la cola directa siempre con gente corre en la llamada siguiente a la que lo vio lleno", async ({
    signal,
  }) => {
    const x = await conn("x", 1);
    let holder: Slot | null = await holdOne(x, 1);
    for (let round = 1; round <= 3; round++) {
      const refresh = await refreshOf(await newEditor(), x, `llave-llena-${round}`);
      // The call tries it and has no slot: it is granted.
      await expedite();
      expect(await cachedTick()).toMatchObject({ claimed: 1, waiting: 1 });
      expect((await rowOf(refresh)).status).toBe("queued");
      // Someone arrives at the direct queue and the slot is released: it belongs to the refresh.
      const waiting = await directWaiter(x, 1, signal);
      await holder?.release();
      waiting.wake();
      waiting.wake();
      expect(await directEnters(x, 1, await newEditor())).toBe(false);
      expect(await runningSlots(x)).toBe(0);
      // The next call runs it.
      await expedite();
      expect(await cachedTick()).toMatchObject({ succeeded: 1 });
      expect((await rowOf(refresh)).status).toBe("succeeded");
      waiting.wake();
      holder = await waiting.slot;
      waiting.stop.abort();
      expect(holder).not.toBeNull();
    }
    await holder?.release();
  });

  it("un refresco sin lugar por la mitad del segundo plano de su conexión, que tiene lugares libres, no le quita la retención al refresco de otra conexión llena (revisión de la segunda ronda)", async ({
    signal,
  }) => {
    // X, with cap 2: its background half (1) is taken and it has one free slot left. Its refresh
    // cannot take it: it is not because of the full connection, it is because of the half. Y, with
    // cap 1, is full and with people in the direct queue. X's refresh goes first in the order of the
    // take.
    const x = await conn("x con la mitad tomada", 2);
    const y = await conn("y llena", 1);
    const half = await acquireSlot(db, x, slotPolicyFor(cachedDeps().concurrency, 2), {
      userId: (await newEditor()).userId,
      holdMs: 60 * 60_000,
      wait: false,
      background: true,
    });
    expect(half).not.toBeNull();
    let holder: Slot | null = await holdOne(y, 1);
    const ahead = await refreshOf(await newEditor(), x, "llave-mitad-tomada");
    for (let round = 1; round <= 3; round++) {
      const refresh = await refreshOf(await newEditor(), y, `llave-detras-${round}`);
      // The call tries both and neither has a slot.
      await expedite();
      expect(await cachedTick()).toMatchObject({ claimed: 2, waiting: 2 });
      // Someone arrives at Y's direct queue and the slot is released: it belongs to Y's refresh. X's
      // still cannot take its own and does not count as the active one.
      const waiting = await directWaiter(y, 1, signal);
      await holder?.release();
      waiting.wake();
      waiting.wake();
      expect(await runningSlots(y)).toBe(0);
      expect(await directEnters(y, 1, await newEditor())).toBe(false);
      // The next call runs it, and X's stays in the queue.
      await expedite();
      expect(await cachedTick()).toMatchObject({ succeeded: 1 });
      expect((await rowOf(refresh)).status).toBe("succeeded");
      expect((await rowOf(ahead)).status).toBe("queued");
      waiting.wake();
      holder = await waiting.slot;
      waiting.stop.abort();
      expect(holder).not.toBeNull();
    }
    // X's half is released: its refresh runs in the next call.
    await half?.release();
    await expedite();
    expect(await cachedTick()).toMatchObject({ succeeded: 1 });
    expect((await rowOf(ahead)).status).toBe("succeeded");
    await holder?.release();
  });

  it("un intento sin lugar no gasta la llamada: la consulta de otra conexión corre en la misma", async () => {
    const full = await conn("llena", 1);
    await holdOne(full, 1);
    const stuck: string[] = [];
    for (let i = 0; i < 3; i++) stuck.push(await submitTo(full));
    const free = await submitTo(inlineConnection);
    const out = await cachedTick();
    expect((await rowOf(free)).status).toBe("succeeded");
    expect(out.succeeded).toBe(1);
    for (const id of stuck) expect((await rowOf(id)).status).toBe("queued");
  });

  it("una activa que no encuentra lugar no vuelve a ir primero en la misma llamada: las tandas siguientes siguen con las demás, en su turno", async () => {
    // X is free when the call writes the signal: its query is the active one. In the same transaction
    // in which the call writes the signal, a trigger of the test fills X, like someone who gets in at
    // once through the direct queue. On trying it, the active one has no slot and goes back to the
    // queue. Without a clock or waits: the slot is occupied between the write and the attempt,
    // always.
    const x = await conn("la activa sin lugar", 1);
    const y = await conn("la otra", 1);
    const active = await submitTo(x);
    const other = await submitTo(y);
    const filler = await newEditor();
    await db.insert(queryPersonLock).values({ userId: filler.userId }).onConflictDoNothing();
    const maxPerPerson = slotPolicyFor(cachedDeps().concurrency, 1).maxPerPerson ?? 1;
    const statements = [
      `create table zz_fill_once (connection_id uuid not null, user_id uuid not null,
         max_per_person int not null)`,
      `create function zz_fill_once() returns trigger as $$
       begin
         insert into query_slot (id, connection_id, user_id, background, max_concurrent,
           max_per_person, state, expires_at)
         select gen_random_uuid(), connection_id, user_id, false, 1, max_per_person, 'running',
           now() + interval '1 hour'
         from zz_fill_once;
         delete from zz_fill_once;
         return null;
       end $$ language plpgsql`,
      `create trigger zz_fill_once after update on query_job_signal
         for each row execute function zz_fill_once()`,
    ];
    for (const statement of statements) await db.execute(sql.raw(statement));
    try {
      // After the requests, which also write the signal: the trigger fills X only once.
      await db.execute(
        sql`insert into zz_fill_once values (${x}, ${filler.userId}, ${maxPerPerson})`,
      );
      // Four attempts, one at a time. Without the fix, the active one skipped its `run_after` in each
      // batch and took the three foreground attempts: the other was not tried.
      const out = await cachedTick({}, { maxWhole: 1, maxTotal: 4 });
      expect(out).toMatchObject({ claimed: 2, succeeded: 1, waiting: 1 });
      expect((await rowOf(other)).status).toBe("succeeded");
      expect((await rowOf(active)).status).toBe("queued");
      // The trigger filled X: the slot the active one found occupied is its own.
      const onX = await db.select().from(querySlot).where(eq(querySlot.connectionId, x));
      expect(onX.map((slot) => [slot.userId, slot.state])).toEqual([[filler.userId, "running"]]);
    } finally {
      await db.execute(sql.raw("drop trigger if exists zz_fill_once on query_job_signal"));
      await db.execute(sql.raw("drop function if exists zz_fill_once()"));
      await db.execute(sql.raw("drop table if exists zz_fill_once"));
    }
  });

  it("una activa que la llamada ya tomó y todavía pide su lugar lo sigue reteniendo: ni quien llega por la cola directa ni un pedido nuevo se lo quitan", async () => {
    const c = await conn("la activa en curso", 1);
    const y = await conn("la de un pedido nuevo", 1);
    const held = await holdOne(c, 1);
    const active = await submitTo(c);
    // A call with the connection full: leaves it in the list and renews the signal.
    expect(await cachedTick()).toMatchObject({ claimed: 1, waiting: 1 });
    await held.release();
    // With the connection free, it is the active one and holds: whoever arrives through the direct
    // queue does not get in.
    expect(await directEnters(c, 1, await newEditor())).toBe(false);
    // The next call takes it: the same that `claim` writes. Between the take and the step with which
    // it asks for its slot there is no lock protecting it; here that while is left open, without
    // deadlines.
    await db
      .update(queryJob)
      .set({
        status: "running",
        leaseUntil: sql`now() + interval '1 minute'`,
        startedAt: sql`coalesce(${queryJob.startedAt}, now())`,
        claimedAt: sql`greatest(now(), ${queryJob.claimedAt} + interval '1 microsecond')`,
      })
      .where(eq(queryJob.id, active));
    // In that while it keeps holding: before the fix, whoever arrived got in and the active one, on
    // asking for its slot, no longer had it.
    expect(await directEnters(c, 1, await newEditor())).toBe(false);
    // A new request of another person rewrites the signal: the active one in progress stays at the
    // head.
    await submitTo(y);
    expect(await directEnters(c, 1, await newEditor())).toBe(false);
    // The while ends: it takes its slot, which was waiting for it.
    const slot = await acquireSlot(db, c, slotPolicyFor(cachedDeps().concurrency, 1), {
      userId: (await rowOf(active)).userId,
      holdMs: 60_000,
      wait: false,
      turn: { id: active, arrivedAt: (await rowOf(active)).createdAt },
    });
    expect(slot?.id).toBe(active);
    await slot?.release();
  });

  it("cada toma deja la hora de la toma mayor que la anterior, aunque el reloj diga otra cosa: la elegida que se vuelve a tomar nunca se confunde con la que se eligió", async () => {
    // The condition of the chosen one compares the take time seen on choosing it. If a new take could
    // leave the same, the chosen one would go first again. Without a clock: the previous one is left
    // an hour ahead of the database's, as if two takes had started in the same microsecond or the
    // clock had gone back; with plain `now()`, the new take left it lower.
    const c = await conn("la toma creciente", 1);
    const jobId = await submitTo(c);
    const [ahead] = await db
      .update(queryJob)
      .set({ claimedAt: sql`now() + interval '1 hour'` })
      .where(eq(queryJob.id, jobId))
      .returning({
        at: sql<string>`(extract(epoch from ${queryJob.claimedAt}) * 1000000)::bigint::text`,
      });
    expect(await cachedTick()).toMatchObject({ claimed: 1, succeeded: 1 });
    const [after] = await db
      .select({
        at: sql<string>`(extract(epoch from ${queryJob.claimedAt}) * 1000000)::bigint::text`,
      })
      .from(queryJob)
      .where(eq(queryJob.id, jobId));
    expect(BigInt(after?.at ?? "0") - BigInt(ahead?.at ?? "0")).toBe(1n);
  });

  /**
   * The longest wait for a lock seen while `call` ran, looked at from another session with the
   * database times: `clock_timestamp() - query_start` of the statement waiting for a lock. It counts
   * only that wait and not what the other statements take, so it does not grow because the machine is
   * slow. It is a lower bound: between two looks the wait could have lasted a bit more.
   */
  async function longestLockWait<T>(
    call: Promise<T>,
    holderPid: number,
  ): Promise<{ result: T; longestMs: number }> {
    let settled = false;
    const tracked = call.finally(() => {
      settled = true;
    });
    // If `call` fails, the error comes out below, in the `await`: meanwhile it is looked at it is
    // not left loose.
    tracked.catch(() => {});
    let longestMs = 0;
    await until(async () => {
      const rows = await db.execute<{ ms: number | null }>(sql`
        select max(extract(epoch from clock_timestamp() - query_start) * 1000)::float8 as ms
        from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock' and pid <> ${holderPid}`);
      longestMs = Math.max(longestMs, rows.rows[0]?.ms ?? 0);
      return settled;
    });
    return { result: await tracked, longestMs };
  }

  /**
   * How much longer whoever promises a short stretch may wait for another's lock: eight times the
   * stretch. The task call promises `LOCK_WAIT_MS` and the refresh `REFRESH_LOCK_WAIT_MS` (250 ms
   * both). The two tests that leave a lock taken from end to end measure it, with their own clock: the
   * group deadline only catches a hang and does not see a wait of seconds (ADR 0158, review). Eight
   * times leaves slack for a slow database and stays under half the signal wait
   * (`SIGNAL_LOCK_WAIT_MS`, 5 s): it catches a stretch that grew or one that waits like the
   * foreground.
   */
  const lockWaitBound = (stretchMs: number) => {
    const bound = stretchMs * 8;
    expect(bound, "la cota tiene que quedar bajo la espera de la señal").toBeLessThan(
      SIGNAL_LOCK_WAIT_MS / 2,
    );
    return bound;
  };

  it("una activa sin `last_granted` no va primero: nadie le retiene lugar, así que la llamada sigue los turnos", async () => {
    // B (in Y, full) goes before A (in X, free) by turns: the list is [B, A] and A, the last, is the
    // active one only if whoever writes has X's lock. A's request does not take it, and the call does
    // not get it because another transaction has it during the whole call: whoever reads sees no active
    // one, and X is left open for the direct queue. Without a clock: the lock is taken from end to end.
    const x = await conn("la activa sin candado", 1);
    const y = await conn("la llena de delante", 1);
    const held = await holdOne(y, 1);
    const first = await submitTo(y);
    const last = await submitTo(x);
    const client = await db.$client.connect();
    try {
      await client.query("begin");
      await client.query("select id from connection where id = $1 for no key update", [x]);
      const holderPid = Number((await client.query("select pg_backend_pid() as pid")).rows[0]?.pid);
      const { result: out, longestMs } = await longestLockWait(
        cachedTick({}, { maxWhole: 1, maxTotal: 1 }),
        holderPid,
      );
      expect(out).toMatchObject({ claimed: 1, waiting: 1 });
      // The call did not wait for X's lock longer than its stretch (with slack).
      expect(longestMs, "lo que la llamada esperó el candado de X, en ms").toBeLessThan(
        lockWaitBound(LOCK_WAIT_MS),
      );
      const [signalRow] = await db
        .select({ members: queryJobSignal.members, lastGranted: queryJobSignal.lastGranted })
        .from(queryJobSignal)
        .where(eq(queryJobSignal.family, "whole"));
      // After B's attempt, A goes first by turns (B's person already had one taken), and is still
      // without `last_granted`: X's lock is still taken, so whoever reads sees no active one.
      expect(signalRow).toEqual({ members: [last], lastGranted: false });
      // B was tried, by its turn; A was not taken. Before the fix, the call preferred it all the
      // same.
      expect((await rowOf(first)).claimedAt).not.toBeNull();
      expect((await rowOf(last)).claimedAt).toBeNull();
    } finally {
      await client.query("rollback");
      client.release();
    }
    await held.release();
  });

  it("el lugar de la consulta lleva su número mientras corre", async () => {
    const c = await conn("del número", 1);
    const jobId = await submitTo(c, cachedDeps(), editor);
    const open = closeGate();
    const running = cachedTick();
    try {
      await until(async () => gate.held === 1);
      const rows = await db.select().from(querySlot).where(eq(querySlot.connectionId, c));
      expect(rows.map((row) => [row.id, row.state])).toEqual([[jobId, "running"]]);
      expect((await rowOf(jobId)).slotId).toBe(jobId);
    } finally {
      open();
    }
    expect(await running).toMatchObject({ claimed: 1, succeeded: 1 });
    expect(await slots()).toHaveLength(0);
  });

  it("cancelar una consulta en cola mientras toma su lugar: consulta → lugar, y ninguna espera a la otra", async () => {
    const c = await conn("del cierre a la vez", 4);
    const deps = cachedDeps();
    const jobId = await submitTo(c, deps, editor);
    const row = await rowOf(jobId);
    let proceed: () => void = () => {};
    const paused = new Promise<void>((resolve) => {
      proceed = resolve;
    });
    let reached: () => void = () => {};
    const inside = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const contendedBefore = slotCounters.contended;
    const taking = acquireSlot(db, c, slotPolicyFor(deps.concurrency, 4), {
      userId: editor.userId,
      holdMs: 60_000,
      wait: false,
      turn: { id: jobId, arrivedAt: row.createdAt },
      onTaken: async (tx, slotId) => {
        await tx.update(queryJob).set({ slotId }).where(eq(queryJob.id, jobId));
        reached();
        await paused;
      },
    });
    await inside;
    const cancelling = cancelQueryJob(cachedDeps(), editor, workspaceId, jobId);
    await until(async () => {
      const waiting = await db.execute<{ n: number }>(sql`
        select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`);
      return (waiting.rows[0]?.n ?? 0) > 0;
    });
    proceed();
    const [slot, view] = await Promise.all([taking, cancelling]);
    expect(slotCounters.contended).toBe(contendedBefore);
    expect(slot).not.toBeNull();
    expect(view.status).toBe("cancelled");
    expect(await slots()).toHaveLength(0);
  });

  it("nunca para siempre: con llegadas directas sin pausa, cada consulta larga y cada refresco corre en el orden de su llegada, en llamadas seguidas", async ({
    signal,
  }) => {
    const c = await conn("de las llegadas", 1);
    const held = await holdOne(c, 1);
    const deps = cachedDeps();
    const policy = slotPolicyFor(deps.concurrency, 1);
    // The task call runs often: the signal is current (only whoever runs renews it).
    await runQueryJobs(deps, { maxWhole: 1, maxTotal: 1 });
    const pending: string[] = [];
    for (let i = 0; i < 3; i++) pending.push(await submitTo(c, deps));
    const refreshes = [
      await refreshOf(await newEditor(), c, "llave-a"),
      await refreshOf(await newEditor(), c, "llave-b"),
    ];
    pending.push(...refreshes);
    // Someone has been waiting in the direct queue from before, and looks each time the slot is
    // released.
    const waiting = await directWaiter(c, 1, signal);
    await held.release();
    const signalRow = async () => {
      const rows = await db.execute<{ members: string[]; granted: string[] }>(
        sql`select members, granted from query_job_signal where family = 'whole'`,
      );
      return rows.rows[0] ?? { members: [], granted: [] };
    };
    const finished: string[] = [];
    const entered: number[] = [];
    let calls = 0;
    while (finished.length < pending.length && calls < 3 * pending.length) {
      calls += 1;
      waiting.wake();
      // And someone else arrives just before each call: gets in if the slot is not held for anyone.
      // Theirs runs during the call and finishes afterwards.
      const direct = await acquireSlot(db, c, policy, {
        userId: (await newEditor()).userId,
        holdMs: 60_000,
        wait: false,
      });
      if (direct !== null) entered.push(calls);
      // The query that runs is held in the source until the call wrote the signal of the next
      // chance: the next one sees it with the connection full. Without the gate, whether the query
      // finishes before or after that write is a race (both outcomes are covered by this test and
      // that of the full refresh in three rounds).
      const open = closeGate();
      let settled = false;
      const running = runQueryJobs(deps, { maxWhole: 1, maxTotal: 1 }).finally(() => {
        settled = true;
      });
      try {
        await until(async () => gate.held === 1 || settled);
        if (gate.held === 1) {
          const next = pending.filter((id) => !finished.includes(id))[1];
          await until(async () => {
            const row = await signalRow();
            if (next === undefined) return row.members.length === 0;
            return (
              row.members[0] === next && (!refreshes.includes(next) || row.granted.includes(next))
            );
          });
        }
      } finally {
        open();
      }
      await running;
      await direct?.release();
      for (const id of pending) {
        if (!finished.includes(id) && (await rowOf(id)).status === "succeeded") finished.push(id);
      }
    }
    // All ran, in the order of their arrival, one per call.
    const states = await Promise.all(pending.map(async (id) => (await rowOf(id)).status));
    const onC = (await db.select().from(querySlot).where(eq(querySlot.connectionId, c))).map(
      (slot) => `${slot.userId === waiting.who.userId ? "quien esperaba" : "otro"}:${slot.state}`,
    );
    expect(
      finished,
      `estados: ${states.join(", ")}; llamadas: ${calls}; lugares de la conexión: ${onC.join(", ")}`,
    ).toEqual(pending);
    expect(calls).toBe(pending.length);
    // No arrival got in: each one of the queue held the slot and ran in the next call. A refresh
    // behind another of its connection is granted by the call that started that one (it writes it
    // with the connection full: ADR 0118, second round).
    expect(entered).toEqual([]);
    // The queue finished, whoever was waiting gets in.
    waiting.wake();
    const slot = await waiting.slot;
    waiting.stop.abort();
    expect(slot).not.toBeNull();
    await slot?.release();
  });

  it("después de soltarse un lugar, una sola toma corre a la activa y no a otra que no tiene lugar", async () => {
    // More than nine queries without a slot on another connection, older: without the active one
    // first, the take (only one) would be one of them, would come out without a slot and the slot
    // would be held for nobody.
    const other = await conn("otra llena", 1);
    const target = await conn("con lugar", 1);
    await holdOne(other, 1);
    const holdTarget = await holdOne(target, 1);
    for (let i = 0; i < 11; i++) await submitTo(other);
    const chosen: string[] = [];
    for (let i = 0; i < 3; i++) chosen.push(await submitTo(target));
    await holdTarget.release();
    const out = await runQueryJobs(cachedDeps(), { maxWhole: 1, maxTotal: 1 });
    expect(out).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await rowOf(chosen[0] as string)).status).toBe("succeeded");
    expect((await rowOf(chosen[1] as string)).status).toBe("queued");
  });

  it("un refresco con su conexión llena termina corriendo cuando se libera un lugar", async () => {
    const c = await conn("del refresco lleno", 1);
    const held = await holdOne(c, 1);
    const refresh = await refreshOf(editor, c, "llave-lleno");
    expect(await cachedTick()).toMatchObject({ claimed: 1, waiting: 1, succeeded: 0 });
    expect((await rowOf(refresh)).status).toBe("queued");
    await held.release();
    expect(await cachedTick()).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await rowOf(refresh)).status).toBe("succeeded");
  });

  it("la corredora de una sola toma corre al refresco que tiene el lugar esperándolo, aunque haya consultas de primer plano sin lugar", async () => {
    const full = await conn("llena", 1);
    await holdOne(full, 1);
    for (let i = 0; i < 3; i++) await submitTo(full);
    const refresh = await refreshOf(owner, inlineConnection, "llave-elegida");
    const out = await runQueryJobs(cachedDeps(), { maxWhole: 1, maxTotal: 1 });
    expect(out).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await rowOf(refresh)).status).toBe("succeeded");
  });

  it("si una de primer plano corrió, los refrescos esperan a la llamada siguiente (ADR 0111)", async () => {
    const first = await submitTo(inlineConnection, cachedDeps(), editor);
    const refresh = await refreshOf(owner, inlineConnection, "llave-espera");
    expect(await cachedTick()).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await rowOf(first)).status).toBe("succeeded");
    expect((await rowOf(refresh)).claimedAt).toBeNull();
    expect(await cachedTick()).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await rowOf(refresh)).status).toBe("succeeded");
  });

  it("quien pide un refresco con una persona nueva no choca con el reparto de esa persona (persona → conexión)", async ({
    signal,
  }) => {
    const c = await conn("del orden", 1);
    const fresh = await newEditor();
    // Another transaction is creating the person's row, like the first step of its distribution.
    const client = await db.$client.connect();
    try {
      await client.query("begin");
      await client.query("insert into query_person_lock (user_id) values ($1)", [fresh.userId]);
      signal.addEventListener("abort", () => void client.query("rollback").catch(() => {}), {
        once: true,
      });
      // The dataset exists before: what is looked at is the refresh request.
      await datasetOn(c);
      // The refresh request waits for the person's row: it has no lock of the connection.
      const queued = refreshOf(fresh, c, "llave-orden");
      await until(async () => {
        const waiting = await db.execute<{ n: number }>(sql`
          select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and query ilike '%query_person_lock%'`);
        return (waiting.rows[0]?.n ?? 0) > 0;
      });
      // The other step goes on with the connection, which is free: one does not wait with the
      // request.
      await client.query("select id from connection where id = $1 for no key update", [c]);
      await client.query("commit");
      const done = await queued;
      const [row] = await db
        .select({ status: queryJob.status })
        .from(queryJob)
        .where(eq(queryJob.id, done));
      expect(row?.status).toBe("queued");
    } finally {
      client.release();
    }
  });
  it("un refresco que no consigue a tiempo el candado de la persona, de su conexión o de la señal responde `busy` y no deja nada: un candado esperado de más nunca llega como otro error", async () => {
    const c = await conn("el refresco sin candado", 1);
    const datasetId = await datasetOn(c);
    await db.insert(queryJobSignal).values({ family: "whole" }).onConflictDoNothing();
    for (const lock of ["persona", "conexión", "señal"] as const) {
      const who = await newEditor();
      await db.insert(queryPersonLock).values({ userId: who.userId }).onConflictDoNothing();
      // Another transaction has the lock during the whole request: without clock or luck.
      const client = await db.$client.connect();
      try {
        await client.query("begin");
        if (lock === "persona") {
          await client.query(
            "select 1 from query_person_lock where user_id = $1 for no key update",
            [who.userId],
          );
        } else if (lock === "conexión") {
          await client.query("select 1 from connection where id = $1 for no key update", [c]);
        } else {
          await client.query("select 1 from query_job_signal where family = 'whole' for update");
        }
        const holderPid = Number(
          (await client.query("select pg_backend_pid() as pid")).rows[0]?.pid,
        );
        const direct = digestOf(`sin candado, directo, ${lock}`);
        const asked = await longestLockWait(
          enqueue(cachedDeps(), who, workspaceId, request(c, INLINE_CUSTOMERS), {
            key: direct,
            keyLimits: CEILING,
          }),
          holderPid,
        );
        expect(asked.result, lock).toEqual({ kind: "busy" });
        // It did not wait for the lock longer than its stretch (with slack): `REFRESH_LOCK_WAIT_MS`
        // promises it.
        expect(asked.longestMs, `${lock}: lo que esperó el candado, en ms`).toBeLessThan(
          lockWaitBound(REFRESH_LOCK_WAIT_MS),
        );
        // Through the cache path: `unavailable`, and the expired keeps being delivered.
        const cached = digestOf(`sin candado, por la caché, ${lock}`);
        const refreshed = await longestLockWait(
          submitRefreshJob(cachedDeps(), {
            actor: who,
            workspaceId,
            datasetId,
            key: cached,
            params: {},
            limits: CEILING,
            origin: "editor",
          }),
          holderPid,
        );
        expect(refreshed.result, lock).toBe("unavailable");
        expect(refreshed.longestMs, `${lock}: lo que esperó el candado, en ms`).toBeLessThan(
          lockWaitBound(REFRESH_LOCK_WAIT_MS),
        );
        // The whole transaction was undone: nothing was left in the queue.
        const left = await db
          .select({ id: queryJob.id })
          .from(queryJob)
          .where(inArray(queryJob.refreshKey, [direct, cached]));
        expect(left, lock).toEqual([]);
      } finally {
        await client.query("rollback");
        client.release();
      }
    }
  });

  describe("el pedido y la señal (ADR 0118, segunda ronda): la señal se escribe después de guardar la consulta, fuera del candado de la persona", () => {
    /**
     * Takes the signal row of both families in another transaction, without releasing it until `release`.
     */
    async function holdSignal() {
      await db
        .insert(queryJobSignal)
        .values([{ family: "whole" }, { family: "async" }])
        .onConflictDoNothing();
      const client = await db.$client.connect();
      await client.query("begin");
      await client.query("select 1 from query_job_signal for update");
      return {
        release: async () => {
          await client.query("rollback");
          client.release();
        },
      };
    }

    /**
     * Looks at the database until `ready` is met, or until the request ends: with the earlier request,
     * the query is not committed while the signal is taken, and the request ends in `person_busy`.
     */
    async function untilOrSettled<T>(
      ready: () => Promise<T | null>,
      settled: Promise<unknown>,
    ): Promise<T | "el pedido terminó antes"> {
      let done = false;
      const ended = settled.then(() => {
        done = true;
        return "el pedido terminó antes" as const;
      });
      const look = async (): Promise<T | "el pedido terminó antes"> => {
        while (!done) {
          const found = await ready();
          if (found !== null) return found;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        return "el pedido terminó antes";
      };
      return Promise.race([look(), ended]);
    }

    /** What a request that should not have ended yet ended with: for the red message. */
    const endedWith = async (asked: Promise<unknown>): Promise<string> => {
      const outcome = await asked;
      const what = isAppError(outcome)
        ? `${outcome.code} ${JSON.stringify(outcome.details)}`
        : JSON.stringify(outcome);
      return `el pedido terminó antes de guardar la consulta, con ${what}`;
    };

    /** The notes of a signal the request did not write, with its level and the error class. */
    const notWritten = (lines: readonly string[]) =>
      lines
        .map((line) => JSON.parse(line) as { msg?: string; level?: string; errorClass?: string })
        .filter((entry) => entry.msg === "query.job.signal_not_written")
        .map(({ level, errorClass }) => ({ level, errorClass }));

    const savedOf = async (who: Actor): Promise<string | null> => {
      const [row] = await db
        .select({ id: queryJob.id })
        .from(queryJob)
        .where(eq(queryJob.userId, who.userId));
      return row?.id ?? null;
    };

    const membersOf = async (): Promise<string[]> => {
      const [row] = await db
        .select({ members: queryJobSignal.members })
        .from(queryJobSignal)
        .where(eq(queryJobSignal.family, "whole"));
      return row?.members ?? [];
    };

    // The red from before the fix takes what the budget of the person's lock does (5 s), and the
    // test shows it as `person_busy` and not as an expired deadline of the test.
    it("con la fila de la señal tomada por otra transacción, una persona con cupo libre recibe su consulta guardada, no `person_busy`", async () => {
      const c = await conn("la señal tomada", 1);
      const who = await newEditor();
      const deps = cachedDeps({ maxJobsPerPerson: 2 });
      const held = await holdSignal();
      let asked: Promise<unknown> | undefined;
      try {
        asked = enqueue(deps, who, workspaceId, request(c, INLINE_CUSTOMERS)).then(
          (queued) => queued,
          (error: unknown) => error,
        );
        // Without load or luck: the query is seen committed with the signal row still taken.
        const saved = await untilOrSettled(() => savedOf(who), asked);
        expect(saved, saved === "el pedido terminó antes" ? await endedWith(asked) : "").not.toBe(
          "el pedido terminó antes",
        );
      } finally {
        await held.release();
      }
      // With the row released, the request writes the signal and finishes with its query.
      const queued = await asked;
      expect(queued).toMatchObject({ kind: "queued" });
      expect(await membersOf()).toContain(await savedOf(who));
    }, 15_000);

    it("si la señal no se escribe, la consulta queda guardada y la escritura siguiente la incluye, sin que nadie la vuelva a pedir", async () => {
      const c = await conn("la señal sin escribir", 1);
      const who = await newEditor();
      const lines: string[] = [];
      const deps = cachedDeps({
        maxJobsPerPerson: 2,
        logger: createLogger({ level: "warn", sink: (line) => lines.push(line) }),
      });
      const held = await holdSignal();
      let asked: Promise<unknown> | undefined;
      try {
        asked = enqueue(deps, who, workspaceId, request(c, INLINE_CUSTOMERS)).then(
          (queued) => queued,
          (error: unknown) => error,
        );
        // The request already saved the query and waits for the signal row: that wait is cut, and
        // writing the signal fails without a clock (an expired deadline is the same).
        const waiting = await untilOrSettled(async () => {
          if ((await savedOf(who)) === null) return null;
          const found = await db.execute<{ pid: number }>(sql`
            select pid from pg_stat_activity
            where datname = current_database() and pid <> pg_backend_pid()
              and wait_event_type = 'Lock' and query ilike '%query_job_signal%'`);
          return found.rows[0]?.pid ?? null;
        }, asked);
        expect(
          waiting,
          waiting === "el pedido terminó antes" ? await endedWith(asked) : "",
        ).not.toBe("el pedido terminó antes");
        await db.execute(sql`select pg_cancel_backend(${waiting})`);
        expect(await asked).toMatchObject({ kind: "queued" });
      } finally {
        await held.release();
      }
      const first = await savedOf(who);
      expect(first).not.toBeNull();
      // Cut like that it is not an expired deadline: it goes as error, with its class.
      expect(notWritten(lines)).toEqual([{ level: "error", errorClass: "unexpected" }]);
      // And with the error code in its chain (57014, the statement cancelled): an error without a
      // class says what it was without its message (the log hides that of classes that repeat
      // values).
      const annotated = lines
        .map((line) => JSON.parse(line) as { msg?: string; error?: unknown })
        .find((entry) => entry.msg === "query.job.signal_not_written");
      expect(JSON.stringify(annotated?.error)).toContain('"code":"57014"');
      // The signal does not see it: the request did not write it.
      expect(await membersOf()).not.toContain(first);
      // The next write builds the whole list from the queue: another person's request, on the same
      // connection, includes her (she goes first in the order of the take) and not their own.
      const other = await newEditor();
      expect(await enqueue(deps, other, workspaceId, request(c, INLINE_CUSTOMERS))).toMatchObject({
        kind: "queued",
      });
      expect(await membersOf()).toEqual([first]);
    }, 15_000);

    // It takes as long as the signal wait (`SIGNAL_LOCK_WAIT_MS`, 5 s): the row stays taken during
    // the whole request, so the deadline always expires, without luck.
    it("si la espera de la señal vence, la consulta queda guardada y se anota como aviso con la clase `lock_timeout`", async () => {
      const c = await conn("la señal que no se suelta", 1);
      const who = await newEditor();
      const lines: string[] = [];
      const deps = cachedDeps({
        maxJobsPerPerson: 2,
        logger: createLogger({ level: "warn", sink: (line) => lines.push(line) }),
      });
      const held = await holdSignal();
      try {
        expect(await enqueue(deps, who, workspaceId, request(c, INLINE_CUSTOMERS))).toMatchObject({
          kind: "queued",
        });
      } finally {
        await held.release();
      }
      expect(await savedOf(who)).not.toBeNull();
      expect(notWritten(lines)).toEqual([{ level: "warn", errorClass: "lock_timeout" }]);
    }, 15_000);
  });

  describe('el orden de los candados y el nivel de las transacciones de la cola (ADR 0118, "El orden de los candados")', () => {
    /**
     * The same database with session options (`-c name=value`), as an installation would set them.
     */
    const withSessionOptions = (url: string, options: string): string => {
      const parsed = new URL(url);
      parsed.searchParams.set("options", options);
      return parsed.toString();
    };
    // Sessions that check deadlocks at 20 ms (less than the request's lock wait), and sessions with
    // `serializable` by default: two legal configurations of an installation.
    let quick: Database;
    let serial: Database;
    beforeAll(async () => {
      quick = createDatabase(withSessionOptions(t.url, "-c deadlock_timeout=20ms"), { poolMax: 3 });
      serial = createDatabase(
        withSessionOptions(t.url, "-c default_transaction_isolation=serializable"),
        { poolMax: 4 },
      );
    });
    afterAll(async () => {
      await closeDatabase(quick);
      await closeDatabase(serial);
    });

    /**
     * Waits, without a deadline of its own, for some process of this database to wait for a lock in that
     * statement.
     */
    async function untilWaiting(signal: AbortSignal, statement: string, except = 0): Promise<void> {
      for (;;) {
        signal.throwIfAborted();
        const waiting = await db.execute(sql`
          select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and pid <> ${except} and query ilike ${`${statement}%`}`);
        if (waiting.rows.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }

    /** Another transaction, open until the test closes it. */
    async function openTransaction(signal: AbortSignal) {
      const client = await db.$client.connect();
      let closed = false;
      const close = async (commit: boolean) => {
        if (closed) return;
        closed = true;
        try {
          await client.query(commit ? "commit" : "rollback");
        } finally {
          client.release();
        }
      };
      signal.addEventListener("abort", () => void close(false).catch(() => {}), { once: true });
      await client.query("begin");
      const pid = Number((await client.query("select pg_backend_pid() as pid")).rows[0]?.pid);
      return { client, pid, close };
    }

    /** A lost long query: running, without receipt and with the take expired. */
    async function lostJob(c: string, who: Actor): Promise<string> {
      const view = await submitQueryJob(
        cachedDeps(),
        who,
        workspaceId,
        request(c, INLINE_CUSTOMERS),
      );
      await db.execute(sql`
        update query_job set status = 'running', lease_until = now() - interval '1 second'
        where id = ${view.jobId}`);
      return view.jobId;
    }

    it("un pedido de refresco que se cruza con otra transacción (40P01) responde `busy` y no deja nada", async ({
      signal,
    }) => {
      const c = await conn("el refresco que se cruza", 1);
      const who = await newEditor();
      await db.insert(queryPersonLock).values({ userId: who.userId }).onConflictDoNothing();
      await db.insert(queryJobSignal).values({ family: "whole" }).onConflictDoNothing();
      // A pause of the test, without a deadline: the request stops on inserting its query, with the
      // person and the connection taken. It leaves the transaction without a lock deadline: the wait
      // that follows is cut by the deadlock check (20 ms in those sessions), not by `lock_timeout`.
      await db.execute(sql`create table if not exists zz_pause (id int primary key)`);
      await db.execute(sql`insert into zz_pause values (1) on conflict do nothing`);
      await db.execute(sql`create or replace function zz_pause_job() returns trigger as $$
        begin
          perform set_config('lock_timeout', '0', true);
          perform 1 from zz_pause where id = 1 for update;
          return new;
        end $$ language plpgsql`);
      await db.execute(sql`create trigger zz_pause_job before insert on query_job
        for each row execute function zz_pause_job()`);
      const pause = await openTransaction(signal);
      const rival = await openTransaction(signal);
      try {
        await pause.client.query("select 1 from zz_pause where id = 1 for update");
        // The rival does not check deadlocks while the test lasts: the one that checks is the
        // request.
        await rival.client.query("set local deadlock_timeout = '1h'");
        await rival.client.query(
          "select 1 from query_job_signal where family = 'whole' for update",
        );
        const key = digestOf("el refresco que se cruza con la señal");
        const asking = enqueue(
          cachedDeps({ db: quick }),
          who,
          workspaceId,
          request(c, INLINE_CUSTOMERS),
          { key, keyLimits: CEILING },
        );
        await untilWaiting(signal, 'insert into "query_job"');
        // The request has the person and the connection: the rival asks for the connection and
        // waits for it.
        const rivalWaits = rival.client.query(
          "select 1 from connection where id = $1 for no key update",
          [c],
        );
        await untilWaiting(signal, "select 1 from connection");
        // The pause is released: the request goes on up to the signal, which the rival has. The
        // crossing is set.
        await pause.close(false);
        expect(await asking).toEqual({ kind: "busy" });
        await rivalWaits;
        await rival.close(true);
        const left = await db
          .select({ id: queryJob.id })
          .from(queryJob)
          .where(eq(queryJob.refreshKey, key));
        expect(left).toEqual([]);
      } finally {
        await pause.close(false);
        await rival.close(false);
        await db.execute(sql`drop trigger if exists zz_pause_job on query_job`);
      }
    });

    it("dar por perdidas las consultas salta la que otro tiene tomada: no la espera, y la cierra en la llamada siguiente", async ({
      signal,
    }) => {
      const c = await conn("las perdidas", null);
      const who = await newEditor();
      const taken = await lostJob(c, who);
      const free = await lostJob(c, who);
      const holder = await openTransaction(signal);
      try {
        await holder.client.query("select 1 from query_job where id = $1 for update", [taken]);
        let settled = false;
        const calling = cachedTick().finally(() => {
          settled = true;
        });
        let waited = false;
        while (!settled && !waited) {
          signal.throwIfAborted();
          const waiting = await db.execute(sql`
            select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and pid <> ${holder.pid}`);
          waited = waiting.rows.length > 0;
          if (!waited) await new Promise((resolve) => setTimeout(resolve, 5));
        }
        await holder.close(false);
        const result = await calling;
        expect(waited, "la llamada esperó a la consulta que otro tiene tomada").toBe(false);
        expect(result.abandoned).toBe(1);
        expect((await rowOf(free)).status).toBe("failed");
        expect((await rowOf(taken)).status).toBe("running");
      } finally {
        await holder.close(false);
      }
      expect((await cachedTick()).abandoned).toBe(1);
      expect((await rowOf(taken)).status).toBe("failed");
    });

    it("con `serializable` por omisión en la base, la toma, el cierre, la cancelación y las perdidas corren en `read committed`", async () => {
      const c = await conn("el nivel de la cola", null);
      const who = await newEditor();
      // What the test looks at: the transaction level of each take (changes `claimed_at`) and of each
      // closing (sets `finished_at`), noted by the database itself.
      await db.execute(
        sql`create table if not exists zz_isolation (kind text not null, level text not null)`,
      );
      await db.execute(sql`truncate zz_isolation`);
      await db.execute(sql`create or replace function zz_isolation_note() returns trigger as $$
        declare kind text := case
          when old.claimed_at is distinct from new.claimed_at then 'claim'
          when old.finished_at is null and new.finished_at is not null then 'close'
        end;
        begin
          if kind is not null then
            insert into zz_isolation values (kind, current_setting('transaction_isolation'));
          end if;
          return null;
        end $$ language plpgsql`);
      await db.execute(sql`create trigger zz_isolation_note after update on query_job
        for each row execute function zz_isolation_note()`);
      try {
        const deps = cachedDeps({ db: serial });
        const ran = await submitQueryJob(deps, who, workspaceId, request(c, INLINE_CUSTOMERS));
        const cancelled = await submitQueryJob(
          deps,
          who,
          workspaceId,
          request(c, INLINE_CUSTOMERS),
        );
        const lost = await lostJob(c, who);
        expect((await cancelQueryJob(deps, who, workspaceId, cancelled.jobId)).status).toBe(
          "cancelled",
        );
        const result = await runQueryJobs(deps);
        expect(result).toMatchObject({ abandoned: 1, claimed: 1, succeeded: 1 });
        expect((await rowOf(ran.jobId)).status).toBe("succeeded");
        expect((await rowOf(lost)).status).toBe("failed");
        const levels = await db.execute<{ kind: string; level: string; n: number }>(sql`
          select kind, level, count(*)::int as n from zz_isolation group by kind, level order by kind, level`);
        expect(levels.rows).toEqual([
          { kind: "claim", level: "read committed", n: 1 },
          { kind: "close", level: "read committed", n: 3 },
        ]);
      } finally {
        await db.execute(sql`drop trigger if exists zz_isolation_note on query_job`);
      }
    });

    it("con `serializable` por omisión, cancelar una consulta que otra transacción está cambiando la cancela igual, sin 40001", async ({
      signal,
    }) => {
      const c = await conn("la cancelación a la vez", null);
      const who = await newEditor();
      const deps = cachedDeps({ db: serial });
      const view = await submitQueryJob(deps, who, workspaceId, request(c, INLINE_CUSTOMERS));
      const holder = await openTransaction(signal);
      try {
        // Another transaction changes the query and does not commit yet (like someone who moves
        // their turn forward).
        await holder.client.query("update query_job set run_after = now() where id = $1", [
          view.jobId,
        ]);
        const cancelling = cancelQueryJob(deps, who, workspaceId, view.jobId);
        await untilWaiting(signal, 'update "query_job"', holder.pid);
        await holder.close(true);
        // In `serializable`, the row changed after its snapshot: 40001. In `read committed`, the row
        // is looked at again and is still in the queue: it is cancelled.
        expect((await cancelling).status).toBe("cancelled");
      } finally {
        await holder.close(false);
      }
    });
  });
});
