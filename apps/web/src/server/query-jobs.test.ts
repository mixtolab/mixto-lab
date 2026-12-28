/**
 * Consultas largas por la cola (tarea 11 de F1), con la base de verdad y las fuentes de mentira.
 * Cada llamada de tareas arma sus dependencias desde cero, como una función de serverless que
 * nace y muere: lo único que pasa de una llamada a otra es lo que quedó en la base y en la
 * fuente. Las personas, fuentes y valores son inventados.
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
 * El tope de un cuelgue (ADR 0158): lo corta si algo no termina nunca, y no mide velocidad. Lo llevan
 * el grupo de la cola con una conexión llena, `until` y quien espera en la cola directa de ese grupo,
 * para que ninguno de los tres venza antes que los otros solo porque la máquina va lenta.
 */
const HANG_LIMIT_MS = 120_000;

const PORT_ASYNC = 7010;
const PORT_SLOW = 7011;

// ── Una fuente que falla a propósito ────────────────────────────────────────────

/**
 * Cómo se porta una llamada a la fuente de trabajos: `"never"` no contesta jamás y no mira la
 * señal, como un conector sin plazos propios; `{ release }` hace el trabajo, pero no contesta
 * hasta que la prueba lo suelta.
 */
type Fault = "never" | { release: Promise<void> };
type FaultyCall = "estimate" | "start" | "check" | "stop";

const faults: {
  plan: Partial<Record<FaultyCall, Fault>>;
  calls: Record<FaultyCall, number>;
  /** Las señales que recibió `check`, para ver que el plazo las activó. */
  checkSignals: AbortSignal[];
  /**
   * Cuándo se activó por primera vez la señal de `estimate`, `start` o `check`, según
   * `performance.now()`: es cuando el conductor dejó de esperar a esa llamada.
   */
  cutAt: number | undefined;
} = {
  plan: {},
  calls: { estimate: 0, start: 0, check: 0, stop: 0 },
  checkSignals: [],
  cutAt: undefined,
};

/**
 * Lo que la fuente estima, si la prueba lo fija: la fuente en memoria estima el tamaño de su
 * tabla, que no llega a un megabyte (el umbral de aviso más chico).
 */
let estimated: Estimate | null = null;

function resetFaults(): void {
  estimated = null;
  faults.plan = {};
  faults.calls = { estimate: 0, start: 0, check: 0, stop: 0 };
  faults.checkSignals = [];
  faults.cutAt = undefined;
}

/** Anota en `faults.cutAt` cuándo se activa la señal de una llamada. Una que contesta no la activa. */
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

/** El mismo conector, con las llamadas de la fuente de trabajos que `faults.plan` estropea. */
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

// ── Una compuerta en la fuente sin trabajos ─────────────────────────────────────

/**
 * Retiene en la fuente las consultas de las conexiones sin trabajos hasta que la prueba las
 * suelta, y cuenta cuántas tiene retenidas. Una consulta retenida conserva su lugar: lo que les
 * pasa a las demás deja de depender de cuánto tarde cada una (ADR 0085, revisión).
 */
const gate: { closed: Promise<void> | null; held: number; each: (() => void)[] } = {
  closed: null,
  held: 0,
  each: [],
};

/** Cierra la compuerta. Devuelve cómo abrirla; abrirla dos veces no es un error. */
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

/** Deja pasar a la consulta retenida que llegó primero; las demás siguen en la compuerta. */
function letOneThrough(): void {
  gate.each.shift()?.();
}

/** El mismo conector, con `execute` detrás de la compuerta. */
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
              // Pasa cuando se abre la compuerta, o sola si la prueba la deja pasar (`letOneThrough`).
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

/** Las dependencias de una llamada: todo nuevo, menos la base, el almacén y las fuentes. */
function makeDeps(overrides: Partial<QueryJobDeps> = {}): QueryJobDeps {
  const registry = createConnectorRegistry();
  const memory = createMemorySqlConnector([sample, asyncSource]);
  registry.register(withFaults(memory));
  // La misma fuente sin trabajos: estima, y la consulta entera corre dentro de una llamada.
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
  // Las llamadas que una prueba anterior dejó corriendo en el proceso (modo servidor) terminan antes
  // de vaciar la cola: si no, trabajan sobre las tablas mientras se vacían.
  await localRunsIdle();
  // Lo que dejó una prueba anterior no se toma en esta: la cola es de toda la base.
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
/** La misma tabla en la fuente sin parámetros, que cita con comillas invertidas. */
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
 * Un vigilante en la base: cada vez que un lugar se toma o cambia, anota cuántos corren a la
 * vez en esa conexión y se queda con el máximo. Así el tope se comprueba sobre lo que de verdad
 * pasó, no sobre lo que alcanzó a verse en una llamada (que depende de lo rápida que sea la
 * máquina, ADR 0042).
 *
 * Los que anotan van en fila, con un candado propio por conexión que dura hasta que su
 * transacción confirma. Sin esa fila, dos lugares tomados a la vez no se ven entre sí (cada
 * transacción ve solo lo ya confirmado y lo suyo) y el vigilante anotaría de menos justo cuando
 * el reparto falla: no puede fiarse del candado que el código debe tomar, porque eso es lo que
 * vigila (ADR 0085, revisión).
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
 * Hace que soltar un lugar tarde, solo en la prueba que lo pide. Desde otro cambio, cerrar una
 * consulta y soltar su lugar son una sola transacción, y con el borrado lento el cierre tampoco se
 * ve hasta que termina de soltar. Antes eran dos escrituras, y una prueba que esperaba el cierre
 * y enseguida miraba los lugares fallaba siempre, en vez de fallar a veces (ADR 0085, revisión).
 * Se deja para las pruebas del tope, que miran la carrera de quien pide su lugar mientras otro lo
 * suelta; las que esperan el hecho correcto pasan igual.
 */
const slowRelease = () =>
  db.execute(sql`create trigger slot_release_slow before delete on query_slot
    for each row execute function slot_release_wait()`);

/** Cuántos lugares tomados tiene la conexión, visto desde afuera: solo lo ya confirmado. */
async function runningSlots(connectionId: string): Promise<number> {
  const rows = await db.select().from(querySlot).where(eq(querySlot.connectionId, connectionId));
  return rows.filter((row) => row.state === "running").length;
}

/**
 * Otro vigilante: cada vez que la cola deja de vuelta una consulta que no encontró lugar, anota
 * para cuándo la apartó, contado por la base. `now()` es la hora de esa transacción, la misma con
 * que la cola arma `run_after`, así que la cuenta es exacta tarde lo que tarde la prueba. Antes se
 * comparaba `run_after` (reloj de la base) con `Date.now()` (reloj del proceso) después de leer la
 * fila: con la máquina cargada, o con los dos relojes separados, fallaba sola (ADR 0168).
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

/** Pasa el tiempo de espera entre llamadas, sin esperarlo. */
const expedite = () =>
  db.execute(sql`update query_job set run_after = now() - interval '1 second'`);

/** Una llamada de tareas, con dependencias nuevas. */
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
    // Nadie la toma hasta que llame la cola: en serverless no se corre después de responder.
    expect((await rowOf(view.jobId)).status).toBe("queued");

    // Llamada 1: lanza el trabajo y guarda su comprobante. La fuente sigue trabajando.
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    let row = await rowOf(view.jobId);
    expect(row.status).toBe("running");
    expect(row.ticket).not.toBeNull();
    expect(row.leaseUntil).toBeNull();
    expect(await slots()).toHaveLength(1);
    expect(asyncSource.activity.queries).toBe(1);

    // Mientras la fuente trabaja, cada llamada solo pregunta: no vuelve a lanzar nada.
    await expedite();
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    await expedite();
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    expect((await getQueryJob(makeDeps(), editor, workspaceId, view.jobId)).status).toBe("running");

    // Cuando la fuente termina, la llamada que lo ve recoge el resultado.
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
    // Un solo número para toda la ejecución, y una sola fila en el historial, sin valores.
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

    // La llamada siguiente ve la marca, detiene el trabajo en la fuente y cierra.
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
    // Se cumple el tiempo máximo de la consulta.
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
    // El mismo proceso la toma apenas se pide, sin llamada de tareas.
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
    // Otra instancia pide cancelar: solo deja la marca.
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
    // Se la tomó una llamada que murió: corriendo, sin comprobante, con la toma vencida.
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
    // Pasó la autorización: el historial lo cuenta, con el mismo número.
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
    // La toma venció aunque la llamada sigue: otra la da por interrumpida. (Se repite por si la
    // llamada viva alcanzó a renovar su toma entre medio.)
    await until(async () => {
      await db.execute(sql`update query_job set lease_until = now() - interval '1 second'`);
      return (await getQueryJob(makeDeps(), editor, workspaceId, view.jobId)).status === "failed";
    });
    // La llamada original ya no reescribe lo cerrado y, al ver que otra la cerró, la corta en la
    // fuente en vez de seguir leyendo para nadie (revisión).
    await running;
    expect(await rowOf(view.jobId)).toMatchObject({ status: "failed", resultKey: null });
    expect(await files.get(`query-jobs/${workspaceId}/${view.jobId}.json`)).toBeUndefined();
    expect(slow.activity.cancelled).toBe(1);
  });

  // Revisión: borrar la conexión se lleva sus consultas largas; la que corría no sigue para nadie.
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
    // No en un `finally`: a una prueba cortada por plazo no le corre.
    onTestFinished(removeRetryWatcher);
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1, succeeded: 0 });
    expect(await rowOf(view.jobId)).toMatchObject({
      status: "queued",
      leaseUntil: null,
      deadlineAt: null,
    });
    // La apartó para más adelante, y justo lo que dice la regla.
    expect(await retryWaits()).toEqual([NO_SLOT_RETRY_MS]);
    // Sigue esperando, no falla.
    await expedite();
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    expect(await retryWaits()).toEqual([NO_SLOT_RETRY_MS, NO_SLOT_RETRY_MS]);
    // Se libera el lugar y la próxima llamada la corre.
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

  /** Cinco consultas pedidas sobre la conexión en línea, con tope 2. */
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

  /** Los pedidos de las consultas largas; lo demás que abre la caja pasa sin tocar. */
  const isJobRequest = (args: Parameters<typeof box.open>) =>
    String(args[1]).startsWith("query-job/");

  /** Las que ya pasaron por una llamada y volvieron a la cola porque no había lugar. */
  const backInQueue = async () => {
    const rows = await db.select().from(queryJob).where(eq(queryJob.status, "queued"));
    return rows.filter((row) => row.startedAt !== null).length;
  };

  /** Las que faltan terminan en las llamadas siguientes, y el máximo a la vez nunca pasó de 2. */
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
   * El tope: nunca más de 2 lugares tomados a la vez en la conexión. Las dos que toman lugar
   * quedan retenidas en la fuente, así las otras tres no encuentran lugar por más que tarden, y
   * lo que se afirma es exacto y no depende de la máquina: 2 corriendo y 3 de vuelta en la cola
   * (ADR 0085). Las cinco piden su lugar juntas, para que un reparto que no las pone en
   * fila se note.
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
      // Un hecho, no un plazo: cada una de las cinco ya tomó lugar y está retenida en la fuente,
      // o ya volvió a la cola sin lugar.
      await until(async () => gate.held + (await backInQueue()) === 5, 4000);
      expect(gate.held).toBe(2);
      expect(await backInQueue()).toBe(3);
      expect(await runningSlots(inlineConnection)).toBe(2);
      expect(await slotPeak(inlineConnection)).toBe(2);
    } finally {
      // Pase lo que pase se suelta todo y se espera la llamada: nada queda colgado para la
      // prueba que sigue.
      go();
      openGate();
      first = await running;
    }
    expect(first).toMatchObject({ claimed: 5, succeeded: 2, waiting: 3 });
    await expectAllDoneWithinCap(ids);
  });

  /**
   * El "3 de 2" de otro cambio, hecho a propósito: tres de las cinco llegan a pedir su lugar cuando las
   * dos primeras ya cerraron y lo soltaron, que es lo que pasa solo en una máquina lenta. Más de
   * dos terminan en la misma llamada y el máximo a la vez sigue en 2: cuántas terminan en una
   * llamada no es lo que promete el tope.
   */
  it("el tope vale aunque unas lleguen tarde a pedir su lugar y otras ya lo hayan soltado", async () => {
    const ids = await fiveOnTwo();
    // Soltar tarda: si las tardías esperaran solo el cierre, encontrarían los lugares tomados.
    await slowRelease();
    let opened = 0;
    const lateBox: typeof box = {
      ...box,
      open: async (...args: Parameters<typeof box.open>) => {
        if (isJobRequest(args)) {
          opened += 1;
          // Las tardías esperan dos hechos, no un plazo: las dos primeras cerraron y, además,
          // soltaron su lugar. Son dos escrituras, y el cierre va primero.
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
   * El vigilante mismo: dos lugares tomados a la vez por transacciones que no se ven entre sí, que
   * es lo que haría un reparto sin el candado de la conexión. Tiene que anotar 2. Si anotara 1,
   * las pruebas de arriba no verían la falla que cuidan.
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
      // La segunda toma su lugar mientras la primera sigue sin confirmar.
      two = db
        .transaction(async (tx) => {
          await take(tx);
        })
        .finally(() => {
          twoDone = true;
        });
      // Un hecho: la segunda ya anotó, o espera a la primera (en la fila del vigilante).
      await until(async () => {
        if (twoDone) return true;
        const waiting = await db.execute(sql`select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`);
        return waiting.rows.length > 0;
      }, 4000);
    } finally {
      // Pase lo que pase las dos confirman: ninguna transacción queda abierta.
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

  // Revisión: el resultado guardado se vuelve a autorizar al pedirlo, no solo al correr.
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
    // Vencido, ya nadie lo ve aunque la limpieza todavía no haya pasado.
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
    // El techo de las consultas que esperan respuesta, muy por debajo de lo que tarda la fuente.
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
    // Si la llamada muere, se sabe en un minuto, no al final de sus diez minutos.
    expect(first.deadline).toBeGreaterThan(500);
    expect(first.lease).toBeLessThanOrEqual(61);
    // El lugar se queda lo que la fuente pudo seguir corriéndola, y no mucho más.
    expect(first.slot).toBeGreaterThanOrEqual(first.deadline);
    expect(first.slot).toBeLessThan(first.deadline + 120);

    // Viva, la llamada renueva su toma antes de que venza.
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
    // La fuente puede seguir con ella hasta su tiempo máximo: el lugar sigue ocupado hasta ahí.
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
   * La base de una llamada de tareas que, apenas toma una consulta, ve cómo otra la da por
   * interrumpida (su toma venció): lo que hace después no debe reabrirla ni dejar nada corriendo.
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
    // Más enteras en espera que los trabajos de una llamada, todas antes que la de la fuente con
    // trabajos. Se pide una por la app y se copia en la base, en una sola inserción, cada copia
    // sellada para sí: pedir las veinticinco por la app era casi todo lo que tardaba la prueba, y
    // con la máquina cargada pasaba de sus 5 s (ADR 0168). Lo que se prueba es la toma, no
    // el pedido.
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
    // La toma de la primera vence mientras recoge (una pausa larga): otra llamada la retoma.
    await db.execute(sql`update query_job set lease_until = now() - interval '1 second'`);
    const second = tick();
    await Promise.all([first, second]);
    const done = await getQueryJob(makeDeps(), editor, workspaceId, view.jobId);
    expect(done.status).toBe("succeeded");
    expect(done.result?.rows.length).toBeGreaterThan(0);
  });
});

// Sin plazo propio: el plazo de 1 s es del producto, y el tope de cuánto puede tardar una de
// estas pruebas en cerrar es el de Vitest (5 s). Solas tardan 1,1 s y con 60 procesos ocupando
// la máquina, 1,3 s (ADR 0085, revisión).
describe("el plazo del conductor asíncrono", () => {
  /** El plazo del trabajo en estas pruebas: corto, pero lo que se mide es la causa, no el reloj. */
  const SHORT = { jobTimeoutMs: 1000 };
  const timedOut = { code: "source_error", details: { errorClass: "timeout", limit: "time" } };

  /**
   * El plazo se mide con un solo reloj: el monótono de Node, el mismo con que el conductor lo cuenta
   * (ADR 0153). No se resta `finished_at` menos `deadline_at`: las dos horas son del reloj de
   * pared de la base, y ese reloj puede corregirse mientras la consulta corre.
   *
   * Lo que se mide queda por dentro de lo que medían esas dos horas, así que no es más flojo:
   * - `grantedAt` (inicio): cuando la cola ya tiene la respuesta del `update` que fija
   *   `deadlineAt`. Es después de que la base fijó el plazo y antes de que el conductor arme el suyo.
   * - el final es lo que pase primero de estos dos: `faults.cutAt`, cuando se activa la señal de la
   *   llamada colgada (vence el temporizador del conductor, antes de detener la fuente y de cerrar),
   *   o `closingAt`, cuando se pide la transacción que cierra la consulta, antes de que la base ponga
   *   `finished_at`. En el producto de hoy es el primero; el segundo está para que un cierre por
   *   otro camino no se escape.
   */
  let grantedAt: number | undefined;
  let closingAt: number | undefined;
  beforeEach(() => {
    grantedAt = undefined;
    closingAt = undefined;
  });
  /** `tx`, anotando en `closingAt` cuándo se pidió su transacción si es la que cierra la consulta. */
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
  /** La base de siempre, anotando esos momentos. La llamada que corre la consulta la usa. */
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
              // Esperar la consulta llama a `execute`; `where` y `returning` devuelven este objeto.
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

  /** La consulta terminó por su plazo: falló por tiempo, sin lugar ni toma, y no antes de tiempo. */
  async function expectEndedByDeadline(jobId: string, max: number) {
    const row = await rowOf(jobId);
    expect(row.status).toBe("failed");
    expect(row.error).toMatchObject({ ...timedOut, details: { ...timedOut.details, max } });
    expect(row.slotId).toBeNull();
    expect(row.leaseUntil).toBeNull();
    expect(row.ticket).toBeNull();
    expect(await slots()).toHaveLength(0);
    // No se dejó de esperar ni se cerró antes de que se cumpliera el plazo (unos milisegundos de margen: el
    // temporizador de Node cuenta en milisegundos enteros). El tope de arriba es el de Vitest. Sin
    // alguna de las dos marcas la resta no es un número y la aserción falla.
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
    // El plazo activó la señal que recibió la llamada colgada: un conector que la mira la corta.
    expect(faults.checkSignals[0]?.aborted).toBe(true);
    // Y se le pidió a la fuente que dejara de gastar.
    expect(asyncSource.activity.cancelled).toBe(1);
  });

  it("con proceso residente también: no se queda esperando para siempre", async () => {
    faults.plan.check = "never";
    const deps = { ...SHORT, resident: true, ...timed() };
    // Nadie espera la llamada que corre en el proceso, así que se esperan sus hechos, y son dos:
    // la consulta se cerró y, después, soltó su lugar. Con soltar lento a propósito, esperar solo
    // el cierre falla siempre (ADR 0085, revisión).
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

  /** Lo que dicen las horas de la fila, en milisegundos de `finished_at` menos `deadline_at`. */
  type ByDatabase = (byDatabase: number) => void;
  it.each<{ moved: string; move: string; hours: ByDatabase }>([
    {
      moved: "atrasa",
      move: "ms = -20000",
      // El corrimiento sí le llegó a la cola: según las horas de la base, cerró segundos antes.
      hours: (byDatabase) => expect(byDatabase).toBeLessThan(-10_000),
    },
    {
      moved: "adelanta",
      move: "ms = 20000",
      hours: (byDatabase) => expect(byDatabase).toBeGreaterThan(10_000),
    },
    {
      // Con el reloj de la base quieto en el plazo, la hora que guarda el cierre se compara sin que
      // ningún reloj se corrija en medio: tiene que ser la de la base al cerrar, que es el plazo
      // mismo. Las otras pruebas del grupo miden la espera con el reloj de Node y no leen esa hora
      // (revisión: un cierre que guardara una hora 100 ms antes pasaba en todas).
      moved: "detiene en el plazo",
      move: "fijo = new.deadline_at",
      hours: (byDatabase) => expect(byDatabase).toBe(0),
    },
  ])(
    "el reloj de la base se $moved mientras la consulta corre: la espera es la del plazo (#583)",
    async ({ move, hours }) => {
      // Un `now()` propio delante del de la base, solo para las conexiones que lo ponen primero en su
      // `search_path`: la hora de la base más un corrimiento, o una hora fija. El corrimiento es
      // mayor que todo lo que la prueba puede tardar (Vitest corta a los 5 s) y menor que lo que vive
      // el lugar de la conexión.
      await db.execute(sql`create schema reloj_corrido`);
      await db.execute(
        sql`create table reloj_corrido.corrimiento (ms integer not null, fijo timestamptz)`,
      );
      await db.execute(sql`insert into reloj_corrido.corrimiento values (0, null)`);
      await db.execute(sql`
      create function reloj_corrido.now() returns timestamptz language sql stable as
      'select coalesce(fijo, pg_catalog.now() + ms * interval ''1 millisecond'') from reloj_corrido.corrimiento'
    `);
      // El reloj lo mueve la propia base, en la sentencia que fija el plazo: esa sentencia todavía
      // lee el reloj sin correr, y todo lo que viene después, el corrido. No depende de que la
      // prueba alcance a moverlo antes de que el plazo venza.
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
    // Se le pidió; la fuente no contestó. Lo único que queda es su propio plazo allá.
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
    // La fuente lanza el trabajo, pero su respuesta no llega hasta que la prueba la suelta.
    let answer: () => void = () => {};
    faults.plan.start = { release: new Promise<void>((resolve) => (answer = resolve)) };
    const view = await submitQueryJob(
      makeDeps(SHORT),
      editor,
      workspaceId,
      request(asyncConnection, CUSTOMERS),
    );
    // La consulta termina por su plazo sin esperar la respuesta de `start`.
    expect(await tick({ ...SHORT, ...timed() })).toMatchObject({ claimed: 1, failed: 1 });
    await expectEndedByDeadline(view.jobId, 1000);
    expect(asyncSource.activity.cancelled).toBe(0);
    // El comprobante llega tarde: nadie lo guardó, así que lo detiene quien lo recibe, con una
    // sesión nueva (la de la consulta ya se cerró).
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
  /** Una conexión de la fuente que estima y corre entera dentro de una llamada. */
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

  /** Llama a la cola hasta que la consulta termina. */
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
      // La fuente solo estimó: ni una consulta, ni un trabajo lanzado, ni una fila en el
      // historial, y el lugar de la conexión quedó libre.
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
    // Subió de 3 a 4 con el refresco de lo vencido (tarea 31, ADR 0111), y de 4 a 5 con la página
    // por la que se pide (ADR 0183).
    expect(QUERY_JOB_REQUEST_VERSION).toBe(5);
    const now = readStoredRequest({
      schemaVersion: 3,
      target,
      params: {},
      confirmRead: { bytesRead: null },
    });
    expect(now.confirmRead).toEqual({ bytesRead: null });
    // Una forma 3 se lee en la de hoy y no es un refresco.
    expect(now.schemaVersion).toBe(5);
    expect(now).not.toHaveProperty("refresh");
    // La forma 3 no admitía `refresh`: no se cuela con el número viejo.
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
    // Una llave que no es un resumen de la caché se rechaza.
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
    expect(before).toEqual({ schemaVersion: 5, target, params: {}, limits: { maxRows: 5 } });
    expect(before).not.toHaveProperty("confirmRead");
    // La forma 2 no admitía el campo: no se cuela con el número viejo.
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
    expect(withPage).toEqual({ schemaVersion: 5, target, params: {}, refresh, page: { pageId } });
    // Una forma 4 se lee en la de hoy, sin página: lo más cerrado, el refresco pide `query.edit`.
    const four = readStoredRequest({ schemaVersion: 4, target, params: {}, refresh });
    expect(four).toEqual({ schemaVersion: 5, target, params: {}, refresh });
    expect(four).not.toHaveProperty("page");
    // La forma 4 no admitía la página: no se cuela con el número viejo.
    expect(() =>
      readStoredRequest({ schemaVersion: 4, target, params: {}, page: { pageId } }),
    ).toThrow();
    // La página es un objeto con su id y nada más.
    expect(() =>
      readStoredRequest({ schemaVersion: 5, target, params: {}, page: { pageId, extra: 1 } }),
    ).toThrow();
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
    // Bajo el umbral, la misma consulta guardada corre como siempre.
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
    // El cuerpo y la fila, como los dejaba `submitQueryJob` antes de la tarea 31 (revisión): la
    // forma 3, con lo que quien pidió aceptó leer, y sin llave de refresco.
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
    // Corrió sobre el umbral porque trae lo aceptado, y quedó como una consulta larga común.
    expect(row).toMatchObject({ status: "succeeded", error: null, refreshKey: null });
    expect(row.resultKey).not.toBeNull();
    expect(sample.activity.queries).toBe(1);
    const view = await getQueryJob(makeDeps(), editor, workspaceId, id);
    expect(view.result).toMatchObject({ truncated: true, stale: false, refresh: null });
    expect(view.result?.rows).toHaveLength(2);
  });
});

describe("cerrar la consulta y soltar su lugar van juntos", () => {
  /** Soltar un lugar falla, como si el proceso muriera entre cerrar la consulta y soltarlo. */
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

  /** Lugares que ninguna consulta tiene anotados: nadie los va a soltar, solo vencen. */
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
    // Sigue abierta, con su lugar anotado: la recoge la limpieza de las interrumpidas.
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
    // Con la base de vuelta, la siguiente llamada la cierra y suelta el lugar, las dos cosas.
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
    // Con la base de vuelta, la siguiente llamada la cierra y acorta el lugar, las dos cosas.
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
    // Otra persona no se ve afectada.
    await submit(owner, deps);
    // Al terminar las suyas, vuelve a poder.
    await tick(deps, { maxWhole: 5, maxTotal: 5 });
    await submit(editor, deps);
  });

  it("los refrescos y el precalentado no cuentan para el tope de la consulta larga", async () => {
    const deps = makeDeps({ maxJobsPerPerson: 1 });
    // El precalentado pedido por la cola (origen `prewarm`) y un refresco (con su llave).
    await submit(editor, deps, "prewarm");
    await submit(editor, deps, "prewarm");
    await db.execute(sql`
      insert into query_job (id, workspace_id, user_id, origin, connection_id, status, request, request_version, refresh_key)
      select ${uuidv7()}, workspace_id, user_id, 'editor', connection_id, 'queued', 'sellado', 3, 'llave-1'
      from query_job limit 1`);
    // La suya sigue cabiendo, una vez.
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
    // Dos lugares en la llamada: el primero de cada persona, aunque el de Ana llegó después de los
    // cuatro de Beto.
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
    // Quedó apuntando a un lugar que ya no está (la migración 0034 vacía los lugares).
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
      // Uno corre (retenido en la fuente) y el otro vuelve a la cola: su persona está en su tope.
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
    // Con tope 2, el segundo plano tiene 1 lugar.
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
    // La conexión lenta tiene un solo lugar, y alguien lo ocupa por mucho rato.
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
    // Beto pide una consulta larga ahí: se toma, no encuentra lugar y vuelve a la cola.
    const blocked = (
      await submitQueryJob(deps, editor, workspaceId, request(slowConnection, INLINE_CUSTOMERS))
    ).jobId;
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    // Ana pide una en otra conexión, libre: corre.
    const first = (
      await submitQueryJob(deps, owner, workspaceId, request(inlineConnection, INLINE_CUSTOMERS))
    ).jobId;
    expect(await tick()).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await rowOf(first)).status).toBe("succeeded");
    // Ana pide otra en la conexión libre. La de Beto sigue sin lugar. Cada llamada de tareas toma
    // una consulta entera (`WHOLE_RUNS_PER_TICK`), y entre una llamada y la siguiente pasa un
    // minuto: más que la espera de la que no encontró lugar (`NO_SLOT_RETRY_MS`), así que en cada
    // llamada las dos se pueden tomar. El minuto se adelanta con SQL, igual para todas: el orden en
    // que llegaron no cambia. La de Ana tiene que tomarse igual.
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
    // A Ana ya se le tomó una consulta entera.
    const before = (
      await submitQueryJob(deps, owner, workspaceId, request(inlineConnection, INLINE_CUSTOMERS))
    ).jobId;
    expect(await tick({}, { maxWhole: 1, maxTotal: 1 })).toMatchObject({ succeeded: 1 });
    expect((await rowOf(before)).claimedAt).not.toBeNull();
    // A Beto, después, un trabajo en la fuente que los lanza: sigue corriendo y se toma en cada
    // llamada, pero nunca se le tomó una consulta entera.
    const launched = (
      await submitQueryJob(deps, editor, workspaceId, request(asyncConnection, CUSTOMERS))
    ).jobId;
    expect(await tick()).toMatchObject({ claimed: 1, waiting: 1 });
    expect((await rowOf(launched)).status).toBe("running");
    // Los dos piden una entera, Ana primero. Le toca a Beto: de las enteras, es a quien hace más
    // que no se le toma una (nunca).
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
    // La primera llamada se queda detenida justo al tomar la primera consulta, con su transacción
    // abierta: un disparador la hace esperar una fila que la prueba tiene tomada. No se mide
    // tiempo: se espera el hecho (la base dice que esa escritura espera un candado).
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
      // Otra llamada, a la vez (otra instancia, o la que parte al pedirse una consulta): toma la
      // que sigue. Antes no tomaba nada: la primera llamada tenía con candado a todos los candidatos.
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

// Cada prueba del grupo encadena cientos o miles de sentencias, una detrás de otra, y ninguna mide
// cuánto tarda: cuentan llamadas de tareas, no tiempo. Con los 5 s de Vitest, que pasaran dependía de
// lo rápida que fuera la máquina. El plazo del grupo solo ataja un cuelgue (ADR 0158).
describe("la cola con una conexión llena (ADR 0118, segunda ronda)", {
  timeout: HANG_LIMIT_MS,
}, () => {
  /**
   * Las dependencias del bloque: las de siempre, con caché. Un refresco de lo vencido es de un dataset,
   * y sin caché no va a la fuente (`no_cache`, ADR 0111): aquí tiene que ocupar su lugar y correr como
   * cualquier consulta. Las consultas en línea no miran la caché, así que para ellas nada cambia.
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

  // Cuentan llamadas de tareas, no tiempo. La regla: los lugares que retienen las consultas largas
  // nunca son más que las que van a correr antes de la próxima oportunidad.
  const newEditor = async (): Promise<Actor> => {
    const created = await insertUser(db, `e-${uuidv7()}@ejemplo.test`);
    return addMember(db, workspaceId, created.id, "editor");
  };

  /** Una conexión en línea nueva, con su tope si se pide. */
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

  /** Ocupa un lugar de la conexión, como quien tiene una consulta pesada corriendo. */
  async function holdOne(
    connectionId: string,
    cap: number,
    concurrency = cachedDeps().concurrency,
  ): Promise<Slot> {
    // Cada vez, una persona distinta: lo que se ocupa es el lugar de la conexión, no el tope de nadie.
    const held = await acquireSlot(db, connectionId, slotPolicyFor(concurrency, cap), {
      userId: (await newEditor()).userId,
      holdMs: 60 * 60_000,
      wait: false,
    });
    if (held === null) throw new Error("the slot was not taken");
    return held;
  }

  /** La llave de la caché de un refresco: un resumen de 64 dígitos hexadecimales. */
  const digestOf = (name: string) => createHash("sha256").update(name).digest("hex");

  /** El dataset publicado de cada conexión, del que se piden sus refrescos. */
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
   * Un refresco de lo vencido, pedido como lo pide quien recibe lo vencido (`submitRefreshJob`, el
   * mismo camino en main, en la primera ronda y aquí: el rojo con cualquiera de ellos viene de cómo
   * se comporta la cola, no de que falte una función). Devuelve su número.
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

  /** Alguien pide por la cola directa, sin esperar: ¿entra? Si entra, suelta enseguida. */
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

  /** Una espera que solo vuelve cuando la prueba la despierta; recuerda los avisos. */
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
   * Quien llega a la cola directa y espera, despertando solo cuando la prueba lo dice. Su espera
   * máxima es el tope de un cuelgue y no los 2 s de las dependencias: el producto la cuenta con su
   * reloj desde que llega, y entre un despertar y otro corren llamadas de tareas enteras. Con 2 s, una
   * máquina lenta lo rechazaba con `connection_busy` (ADR 0158).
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
      // Una consulta entera por llamada, y la cola directa de la conexión sigue abierta.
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
      // Las ocho corredoras del proceso quedan ocupadas con consultas retenidas en la fuente.
      const [y1, y2] = [await conn("ocupada-1", 4), await conn("ocupada-2", 4)];
      for (let i = 0; i < 8; i++) {
        busy.push(await submitTo(i < 4 ? y1 : y2, cachedDeps({ resident: true })));
      }
      await until(async () => gate.held === 8);
      // Las ocho de X se piden con todas las corredoras ocupadas: el despertar queda pendiente.
      for (let i = 0; i < 8; i++) xs.push(await submitTo(x, cachedDeps({ resident: true })));
      for (const id of xs) expect((await rowOf(id)).status).toBe("queued");
      // Nadie corre en X, y a lo más una de las ocho retiene un lugar: la cola directa entra.
      expect(await runningSlots(x)).toBe(0);
      expect(await directEnters(x, 4, await newEditor())).toBe(true);
    } finally {
      open();
    }
    // Se sueltan las corredoras: la primera que termina atiende el despertar pendiente, y las ocho de
    // X corren sin que nadie llame a las tareas.
    await until(async () => {
      const rows = await Promise.all([...xs, ...busy].map(rowOf));
      return rows.every((row) => row.status === "succeeded");
    });
    expect(await directEnters(x, 4, await newEditor())).toBe(true);
  });

  it("con las ocho corredoras ocupadas, la primera que termina atiende el despertar pendiente aunque las otras siete sigan ocupadas", async () => {
    // Sin el despertar pendiente, lo que se pide con las ocho ocupadas solo corría si otra corredora
    // terminaba después y despertaba por su cuenta: aquí termina una sola, y las otras siete siguen
    // retenidas en la fuente hasta el final.
    const open = closeGate();
    const busy: string[] = [];
    let waiting = "";
    try {
      const [y1, y2] = [await conn("ocupada-1", 4), await conn("ocupada-2", 4)];
      for (let i = 0; i < 8; i++) {
        busy.push(await submitTo(i < 4 ? y1 : y2, cachedDeps({ resident: true })));
      }
      await until(async () => gate.held === 8);
      // Se pide con las ocho ocupadas: el despertar queda pendiente.
      waiting = await submitTo(await conn("x", 4), cachedDeps({ resident: true }));
      expect((await rowOf(waiting)).status).toBe("queued");
      // Termina una sola de las ocho.
      letOneThrough();
      // La que terminó atiende el despertar: la de X llega a la fuente, junto a las siete que siguen.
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
      // Lo de primer plano va antes (ADR 0111): el refresco no corre, y tampoco retiene X.
      expect((await rowOf(refresh)).status).toBe("queued");
      expect(await runningSlots(x)).toBe(0);
      expect(await directEnters(x, 1, d)).toBe(true);
    }
    // Paran las llegadas: el refresco corre en la llamada siguiente.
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
      // Su persona ya ocupa su único lugar en otra conexión: su consulta no puede tomar lugar.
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
    // La de X2 corre primero: la de X1 no tiene lugar y no la frena.
    await expedite();
    expect(await cachedTick()).toMatchObject({ succeeded: 1 });
    expect((await rowOf(newer)).status).toBe("succeeded");
    // Alguien espera en X1 y se suelta el lugar: es de la más vieja.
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
    // El refresco es la activa (la consulta sin lugar no la frena) y se intenta primero.
    expect(out).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await rowOf(refresh)).status).toBe("succeeded");
    expect((await rowOf(blocked)).status).toBe("queued");
  });

  it("una consulta larga más vieja entra antes que quienes llegan después a la cola directa: seis rondas (reproducción 1 de otro cambio)", async ({
    signal,
  }) => {
    const c = await conn("de la cola", 1);
    let current: Slot | null = await holdOne(c, 1);
    // La llamada de tareas corre seguido: la señal está vigente (solo la renueva quien corre).
    await cachedTick();
    for (let round = 0; round < 6; round++) {
      // La consulta larga se pide con la conexión llena; ninguna llamada corre todavía.
      const jobId = await submitTo(c);
      // Alguien llega después a la cola directa, se suelta el lugar y mira (dos veces).
      const waiting = await directWaiter(c, 1, signal);
      await current?.release();
      waiting.wake();
      waiting.wake();
      // El lugar quedó libre y quien llegó después no lo tomó: es de la consulta larga.
      expect(await directEnters(c, 1, await newEditor())).toBe(false);
      expect(await runningSlots(c)).toBe(0);
      // La llamada la toma y corre.
      await expedite();
      expect(await cachedTick()).toMatchObject({ succeeded: 1 });
      expect((await rowOf(jobId)).status).toBe("succeeded");
      // Y al terminar, quien esperaba entra.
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
    // El pedido escribe la lista y no la renueva (ADR 0118, segunda ronda): sin nadie que corra la
    // consulta larga antes de la próxima oportunidad, retenerle el lugar no sirve a nadie.
    expect(await directEnters(c, 1, await newEditor())).toBe(true);
    // Una llamada la intenta sin lugar y renueva la señal: desde ahí, el lugar que se suelta es suyo.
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
    // Una persona ya atendida: las nuevas van antes que ella en el orden de la toma (ADR 0114).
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
      // Cada persona que llegó espera a lo más una llamada.
      for (const [k, id] of arrivals.entries()) {
        if (k + 1 < n) expect((await rowOf(id)).status).toBe("succeeded");
      }
    }
    // La activa corrió en la llamada siguiente a la que la dejó a la cabeza, y X estuvo cerrada a lo
    // más una llamada: lo que retuvo, corrió.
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
      // La llamada lo intenta y no tiene lugar: queda concedido.
      await expedite();
      expect(await cachedTick()).toMatchObject({ claimed: 1, waiting: 1 });
      expect((await rowOf(refresh)).status).toBe("queued");
      // Llega alguien a la cola directa y se suelta el lugar: es del refresco.
      const waiting = await directWaiter(x, 1, signal);
      await holder?.release();
      waiting.wake();
      waiting.wake();
      expect(await directEnters(x, 1, await newEditor())).toBe(false);
      expect(await runningSlots(x)).toBe(0);
      // La llamada siguiente lo corre.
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
    // X, de tope 2: su mitad del segundo plano (1) está tomada y le queda un lugar libre. Su refresco
    // no puede tomarlo: no es por la conexión llena, es por la mitad. Y, de tope 1, está llena y con
    // gente en la cola directa. El refresco de X va antes en el orden de la toma.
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
      // La llamada intenta a los dos y ninguno tiene lugar.
      await expedite();
      expect(await cachedTick()).toMatchObject({ claimed: 2, waiting: 2 });
      // Llega alguien a la cola directa de Y y se suelta el lugar: es del refresco de Y. El de X sigue
      // sin poder tomar el suyo y no cuenta como la activa.
      const waiting = await directWaiter(y, 1, signal);
      await holder?.release();
      waiting.wake();
      waiting.wake();
      expect(await runningSlots(y)).toBe(0);
      expect(await directEnters(y, 1, await newEditor())).toBe(false);
      // La llamada siguiente lo corre, y el de X sigue en la cola.
      await expedite();
      expect(await cachedTick()).toMatchObject({ succeeded: 1 });
      expect((await rowOf(refresh)).status).toBe("succeeded");
      expect((await rowOf(ahead)).status).toBe("queued");
      waiting.wake();
      holder = await waiting.slot;
      waiting.stop.abort();
      expect(holder).not.toBeNull();
    }
    // Se suelta la mitad de X: su refresco corre en la llamada siguiente.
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
    // X está libre cuando la llamada escribe la señal: su consulta es la activa. En la misma
    // transacción en que la llamada escribe la señal, un disparador de la prueba llena X, como quien
    // entra a la vez por la cola directa. Al intentarla, la activa no tiene lugar y vuelve a la cola.
    // Sin reloj ni esperas: el lugar se ocupa entre la escritura y el intento, siempre.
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
      // Después de los pedidos, que también escriben la señal: el disparador llena X una sola vez.
      await db.execute(
        sql`insert into zz_fill_once values (${x}, ${filler.userId}, ${maxPerPerson})`,
      );
      // Cuatro intentos, uno a la vez. Sin el arreglo, la activa saltaba su `run_after` en cada tanda
      // y se llevaba los tres intentos de primer plano: la otra no se intentaba.
      const out = await cachedTick({}, { maxWhole: 1, maxTotal: 4 });
      expect(out).toMatchObject({ claimed: 2, succeeded: 1, waiting: 1 });
      expect((await rowOf(other)).status).toBe("succeeded");
      expect((await rowOf(active)).status).toBe("queued");
      // El disparador llenó X: el lugar que encontró ocupado la activa es el suyo.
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
    // Una llamada con la conexión llena: la deja en la lista y renueva la señal.
    expect(await cachedTick()).toMatchObject({ claimed: 1, waiting: 1 });
    await held.release();
    // Con la conexión libre, es la activa y retiene: quien llega por la cola directa no entra.
    expect(await directEnters(c, 1, await newEditor())).toBe(false);
    // La llamada siguiente la toma: lo mismo que escribe `claim`. Entre la toma y el paso con que pide
    // su lugar no hay ningún candado que la proteja; aquí ese rato queda abierto, sin plazos.
    await db
      .update(queryJob)
      .set({
        status: "running",
        leaseUntil: sql`now() + interval '1 minute'`,
        startedAt: sql`coalesce(${queryJob.startedAt}, now())`,
        claimedAt: sql`greatest(now(), ${queryJob.claimedAt} + interval '1 microsecond')`,
      })
      .where(eq(queryJob.id, active));
    // En ese rato sigue reteniendo: antes del arreglo, quien llegaba entraba y la activa, al pedir su
    // lugar, ya no lo tenía.
    expect(await directEnters(c, 1, await newEditor())).toBe(false);
    // Un pedido nuevo de otra persona reescribe la señal: la activa en curso sigue a la cabeza.
    await submitTo(y);
    expect(await directEnters(c, 1, await newEditor())).toBe(false);
    // Termina el rato: toma su lugar, que la esperaba.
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
    // La condición de la elegida compara la hora de la toma que se vio al elegirla. Si una toma nueva
    // pudiera dejar la misma, la elegida volvería a ir primero. Sin reloj: la anterior queda una hora
    // por delante del de la base, como si dos tomas hubieran empezado en el mismo microsegundo o el
    // reloj hubiera retrocedido; con `now()` a secas, la toma nueva la dejaba menor.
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
   * La espera más larga de un candado que se vio mientras corría `call`, mirada desde otra sesión con
   * las horas de la base: `clock_timestamp() - query_start` de la sentencia que espera un candado.
   * Cuenta solo esa espera y no lo que tardan las demás sentencias, así que no crece porque la máquina
   * vaya lenta. Es una cota de abajo: entre dos miradas la espera pudo durar un poco más.
   */
  async function longestLockWait<T>(
    call: Promise<T>,
    holderPid: number,
  ): Promise<{ result: T; longestMs: number }> {
    let settled = false;
    const tracked = call.finally(() => {
      settled = true;
    });
    // Si `call` falla, el error sale abajo, en el `await`: mientras se mira no queda como suelto.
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
   * Cuánto puede esperar de más un candado ajeno quien promete un tramo corto: ocho veces el tramo.
   * La llamada de tareas promete `LOCK_WAIT_MS` y el refresco `REFRESH_LOCK_WAIT_MS` (250 ms los dos).
   * Lo miden las dos pruebas que dejan un candado tomado de punta a punta, con su propio reloj: el
   * plazo del grupo solo ataja un cuelgue y no ve una espera de segundos (ADR 0158, revisión). Ocho
   * veces deja holgura a una base lenta y queda bajo la mitad de la espera de la señal
   * (`SIGNAL_LOCK_WAIT_MS`, 5 s): ataja un tramo que creció o uno que espera como el primer plano.
   */
  const lockWaitBound = (stretchMs: number) => {
    const bound = stretchMs * 8;
    expect(bound, "la cota tiene que quedar bajo la espera de la señal").toBeLessThan(
      SIGNAL_LOCK_WAIT_MS / 2,
    );
    return bound;
  };

  it("una activa sin `last_granted` no va primero: nadie le retiene lugar, así que la llamada sigue los turnos", async () => {
    // B (en Y, llena) va antes que A (en X, libre) por turnos: la lista es [B, A] y A, la última, es la
    // activa solo si quien escribe tiene el candado de X. El pedido de A no lo toma, y la llamada no
    // lo consigue porque otra transacción lo tiene durante toda la llamada: quien lee no ve activa,
    // y X queda abierta para la cola directa. Sin reloj: el candado está tomado de punta a punta.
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
      // La llamada no esperó el candado de X más que su tramo (con holgura).
      expect(longestMs, "lo que la llamada esperó el candado de X, en ms").toBeLessThan(
        lockWaitBound(LOCK_WAIT_MS),
      );
      const [signalRow] = await db
        .select({ members: queryJobSignal.members, lastGranted: queryJobSignal.lastGranted })
        .from(queryJobSignal)
        .where(eq(queryJobSignal.family, "whole"));
      // Después del intento de B, A va primero por turnos (a la persona de B ya se le tomó una), y
      // sigue sin `last_granted`: el candado de X sigue tomado, así que quien lee no ve activa.
      expect(signalRow).toEqual({ members: [last], lastGranted: false });
      // Se intentó B, por su turno; A no se tomó. Antes del arreglo, la llamada la prefería igual.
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
    // La llamada de tareas corre seguido: la señal está vigente (solo la renueva quien corre).
    await runQueryJobs(deps, { maxWhole: 1, maxTotal: 1 });
    const pending: string[] = [];
    for (let i = 0; i < 3; i++) pending.push(await submitTo(c, deps));
    const refreshes = [
      await refreshOf(await newEditor(), c, "llave-a"),
      await refreshOf(await newEditor(), c, "llave-b"),
    ];
    pending.push(...refreshes);
    // Alguien espera en la cola directa desde antes, y mira cada vez que se suelta el lugar.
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
      // Y alguien más llega justo antes de cada llamada: entra si el lugar no retiene a nadie. Lo
      // suyo corre durante la llamada y termina después.
      const direct = await acquireSlot(db, c, policy, {
        userId: (await newEditor()).userId,
        holdMs: 60_000,
        wait: false,
      });
      if (direct !== null) entered.push(calls);
      // La consulta que corre queda retenida en la fuente hasta que la llamada escribió la señal
      // de la próxima oportunidad: la que sigue la ve con la conexión llena. Sin la compuerta, que
      // la consulta termine antes o después de esa escritura es una carrera (las dos salidas las
      // cubren esta prueba y la del refresco lleno en tres rondas).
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
    // Todas corrieron, en el orden de su llegada, una por llamada.
    const states = await Promise.all(pending.map(async (id) => (await rowOf(id)).status));
    const onC = (await db.select().from(querySlot).where(eq(querySlot.connectionId, c))).map(
      (slot) => `${slot.userId === waiting.who.userId ? "quien esperaba" : "otro"}:${slot.state}`,
    );
    expect(
      finished,
      `estados: ${states.join(", ")}; llamadas: ${calls}; lugares de la conexión: ${onC.join(", ")}`,
    ).toEqual(pending);
    expect(calls).toBe(pending.length);
    // Ninguna llegada entró: cada una de la cola retuvo el lugar y corrió en la llamada siguiente.
    // Un refresco detrás de otra de su conexión queda concedido por la llamada que arrancó a esa
    // (la escribe con la conexión llena: ADR 0118, segunda ronda).
    expect(entered).toEqual([]);
    // Terminada la cola, quien esperaba entra.
    waiting.wake();
    const slot = await waiting.slot;
    waiting.stop.abort();
    expect(slot).not.toBeNull();
    await slot?.release();
  });

  it("después de soltarse un lugar, una sola toma corre a la activa y no a otra que no tiene lugar", async () => {
    // Más de nueve consultas sin lugar en otra conexión, más viejas: sin la activa primero, la toma
    // (una sola) sería una de ellas, saldría sin lugar y el lugar quedaría retenido para nadie.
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
    // Otra transacción está creando la fila de la persona, como el primer paso de su reparto.
    const client = await db.$client.connect();
    try {
      await client.query("begin");
      await client.query("insert into query_person_lock (user_id) values ($1)", [fresh.userId]);
      signal.addEventListener("abort", () => void client.query("rollback").catch(() => {}), {
        once: true,
      });
      // El dataset existe antes: lo que se mira es el pedido del refresco.
      await datasetOn(c);
      // El pedido del refresco espera la fila de la persona: no tiene ningún candado de la conexión.
      const queued = refreshOf(fresh, c, "llave-orden");
      await until(async () => {
        const waiting = await db.execute<{ n: number }>(sql`
          select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and query ilike '%query_person_lock%'`);
        return (waiting.rows[0]?.n ?? 0) > 0;
      });
      // El otro paso sigue con la conexión, que está libre: no se espera con el pedido.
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
      // Otra transacción tiene el candado durante todo el pedido: sin reloj ni suerte.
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
        // No esperó el candado más que su tramo (con holgura): lo promete `REFRESH_LOCK_WAIT_MS`.
        expect(asked.longestMs, `${lock}: lo que esperó el candado, en ms`).toBeLessThan(
          lockWaitBound(REFRESH_LOCK_WAIT_MS),
        );
        // Por el camino de la caché: `unavailable`, y lo vencido se sigue entregando.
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
        // La transacción entera se deshizo: nada quedó en la cola.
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
    /** Toma la fila de la señal de las dos familias en otra transacción, sin soltarla hasta `release`. */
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
     * Mira la base hasta que se cumple `ready`, o hasta que el pedido termina: con el pedido de antes,
     * la consulta no se confirma mientras la señal está tomada, y el pedido termina en `person_busy`.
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

    /** Con qué terminó un pedido que no debía terminar todavía: para el mensaje del rojo. */
    const endedWith = async (asked: Promise<unknown>): Promise<string> => {
      const outcome = await asked;
      const what = isAppError(outcome)
        ? `${outcome.code} ${JSON.stringify(outcome.details)}`
        : JSON.stringify(outcome);
      return `el pedido terminó antes de guardar la consulta, con ${what}`;
    };

    /** Las anotaciones de una señal que el pedido no escribió, con su nivel y la clase del error. */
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

    // El rojo de antes del arreglo tarda lo que el presupuesto del candado de la persona (5 s), y la
    // prueba lo muestra como `person_busy` y no como un plazo de la prueba vencido.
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
        // Sin carga ni suerte: la consulta se ve confirmada con la fila de la señal todavía tomada.
        const saved = await untilOrSettled(() => savedOf(who), asked);
        expect(saved, saved === "el pedido terminó antes" ? await endedWith(asked) : "").not.toBe(
          "el pedido terminó antes",
        );
      } finally {
        await held.release();
      }
      // Con la fila suelta, el pedido escribe la señal y termina con su consulta.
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
        // El pedido ya guardó la consulta y espera la fila de la señal: se le corta esa espera, y la
        // escritura de la señal falla sin reloj (un plazo vencido es lo mismo).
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
      // Cortada así no es un plazo vencido: va como error, con su clase.
      expect(notWritten(lines)).toEqual([{ level: "error", errorClass: "unexpected" }]);
      // Y con el código del error en su cadena (57014, la sentencia cancelada): un error sin clase
      // dice qué fue sin su mensaje (el registro esconde el de las clases que repiten valores).
      const annotated = lines
        .map((line) => JSON.parse(line) as { msg?: string; error?: unknown })
        .find((entry) => entry.msg === "query.job.signal_not_written");
      expect(JSON.stringify(annotated?.error)).toContain('"code":"57014"');
      // La señal no la ve: el pedido no la escribió.
      expect(await membersOf()).not.toContain(first);
      // La escritura siguiente arma la lista entera desde la cola: el pedido de otra persona, en la
      // misma conexión, la incluye a ella (va antes en el orden de la toma) y no a la suya.
      const other = await newEditor();
      expect(await enqueue(deps, other, workspaceId, request(c, INLINE_CUSTOMERS))).toMatchObject({
        kind: "queued",
      });
      expect(await membersOf()).toEqual([first]);
    }, 15_000);

    // Tarda lo que la espera de la señal (`SIGNAL_LOCK_WAIT_MS`, 5 s): la fila queda tomada todo el
    // pedido, así que el plazo vence siempre, sin suerte.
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
    /** La misma base con opciones de sesión (`-c nombre=valor`), como las pondría una instalación. */
    const withSessionOptions = (url: string, options: string): string => {
      const parsed = new URL(url);
      parsed.searchParams.set("options", options);
      return parsed.toString();
    };
    // Sesiones que revisan interbloqueos a los 20 ms (menos que la espera de un candado del pedido), y
    // sesiones con `serializable` por omisión: dos configuraciones legales de una instalación.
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

    /** Espera, sin plazo propio, a que algún proceso de esta base espere un candado en esa sentencia. */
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

    /** Otra transacción, abierta hasta que la prueba la cierre. */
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

    /** Una consulta larga perdida: corriendo, sin comprobante y con la toma vencida. */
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
      // Una pausa de la prueba, sin plazo: el pedido se detiene al insertar su consulta, con la persona
      // y la conexión tomadas. Deja la transacción sin plazo de candado: la espera que sigue la corta
      // la revisión de interbloqueos (20 ms en esas sesiones), no `lock_timeout`.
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
        // La rival no revisa interbloqueos mientras dure la prueba: el que revisa es el pedido.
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
        // El pedido tiene la persona y la conexión: la rival pide la conexión y lo espera.
        const rivalWaits = rival.client.query(
          "select 1 from connection where id = $1 for no key update",
          [c],
        );
        await untilWaiting(signal, "select 1 from connection");
        // Se suelta la pausa: el pedido sigue hasta la señal, que tiene la rival. El cruce está armado.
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
      // Lo que mira la prueba: el nivel de la transacción de cada toma (cambia `claimed_at`) y de cada
      // cierre (pone `finished_at`), anotado por la base misma.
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
        // Otra transacción cambia la consulta y no confirma todavía (como quien adelanta su turno).
        await holder.client.query("update query_job set run_after = now() where id = $1", [
          view.jobId,
        ]);
        const cancelling = cancelQueryJob(deps, who, workspaceId, view.jobId);
        await untilWaiting(signal, 'update "query_job"', holder.pid);
        await holder.close(true);
        // En `serializable`, la fila cambió después de su foto: 40001. En `read committed`, se vuelve
        // a mirar la fila y sigue en cola: se cancela.
        expect((await cancelling).status).toBe("cancelled");
      } finally {
        await holder.close(false);
      }
    });
  });
});
