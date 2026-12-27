/**
 * La señal de la cola de consultas largas (ADR 0118, segunda ronda), con la base de verdad y con
 * las funciones solas.
 *
 * La regla: los lugares que retienen las consultas largas nunca son más que las que van a correr
 * antes de la próxima oportunidad. Retiene a lo más una por familia, la activa de la señal; lo de
 * primer plano se honra (la toma siguiente la corre primero) y un refresco solo retiene si su conexión
 * se vio llena mientras seguía en la lista (D3).
 *
 * Ninguna prueba duerme a nadie a mano ni compara un plazo con otro: esperan hechos (una fila en la
 * cola, un candado esperado) y despiertan a quien espera con un aviso suyo. El plazo de la prueba es
 * solo una guarda contra un cuelgue (ADR 0042 y 0092).
 */
import { isAppError, uuidv7 } from "@mixto/core";
import {
  closeDatabase,
  connection,
  createDatabase,
  type Database,
  type DatabaseExecutor,
  queryJob,
  queryJobSignal,
  querySlot,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { installLoadTables } from "../../e2e/carga/world";
import { QUERY_JOB_REQUEST_VERSION } from "./query-jobs";
import {
  countedActive,
  refreshSignal,
  requestSignal,
  type SignalInput,
  type SignalWritten,
  writeSignal,
} from "./query-signal";
import {
  acquireSlot,
  inPersonLock,
  isDeadlock,
  isLockTimeout,
  LOCK_WAIT_MS,
  lookStatement,
  looksFull,
  type OwnRoom,
  type PlanSeat,
  planSeats,
  retains,
  SIGNAL_TTL_MS,
  type SignalMember,
  type Slot,
  type SlotOptions,
  type SlotPolicy,
  signalActive,
  signalSeats,
  signalStatement,
  slotCounters,
} from "./query-slots";
import { insertUser, insertWorkspace } from "./test-helpers";

let t: TestDatabase;
let db: Database;
let other: Database;
let workspaceId: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  other = createDatabase(t.url, { poolMax: 3 });
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  await installLoadTables(db);
});
afterAll(async () => {
  await closeDatabase(other);
  await t?.drop();
});
// La señal mira toda la cola de la base: lo que dejó una prueba no cuenta en la siguiente.
beforeEach(async () => {
  await db.execute(sql`truncate query_job, query_slot, query_job_signal`);
});

const policy = (over: Partial<SlotPolicy> = {}): SlotPolicy => ({
  maxConcurrent: 4,
  maxWaiting: 16,
  maxWaitMs: 60_000,
  maxPerPerson: 6,
  maxWaitingPerPerson: 8,
  ...over,
});

const person = async () => (await insertUser(db, `p-${uuidv7()}@ejemplo.test`)).id;

async function newConnection(queryMax: number | null = null): Promise<string> {
  const id = uuidv7();
  await db.insert(connection).values({
    id,
    workspaceId,
    name: `Fuente ${id}`,
    connectorId: "memory-sql",
    settingsVersion: 1,
    config: {},
    ...(queryMax === null ? {} : { queryMaxConcurrent: queryMax }),
  });
  return id;
}

/** Una consulta larga pendiente, escrita como la dejaría `submitQueryJob` (sin la señal todavía). */
async function newJob(
  connectionId: string,
  userId: string,
  over: {
    createdAt?: Date;
    refresh?: boolean;
    claimedAt?: Date;
    origin?: "editor" | "prewarm";
  } = {},
): Promise<{ id: string; createdAt: Date }> {
  const id = uuidv7();
  const createdAt = over.createdAt ?? new Date();
  await db.execute(sql`
    insert into query_job (id, workspace_id, user_id, origin, connection_id, status, request, request_version, created_at, run_after, refresh_key, claimed_at)
    values (${id}, ${workspaceId}, ${userId}, ${over.origin ?? "editor"}, ${connectionId}, 'queued', 'sellado', 1,
            ${createdAt.toISOString()}::timestamptz, ${createdAt.toISOString()}::timestamptz,
            ${over.refresh ? `llave-${id}` : null},
            ${over.claimedAt === undefined ? null : over.claimedAt.toISOString()}::timestamptz)`);
  return { id, createdAt };
}

/** La consulta ya no está pendiente: la tomó alguien (corre). */
/**
 * Una consulta que ya corre: tomada y con su lugar, que lleva su número (como el de la cola larga).
 * Tomada sin lugar todavía lo está pidiendo, y sigue en la lista.
 */
async function startJob(id: string): Promise<void> {
  await db.execute(sql`
    insert into query_person_lock (user_id) select user_id from query_job where id = ${id}
    on conflict do nothing`);
  await db.execute(sql`
    insert into query_slot (id, connection_id, user_id, background, max_concurrent, max_per_person,
      state, expires_at)
    select j.id, j.connection_id, j.user_id, j.refresh_key is not null or j.origin = 'prewarm',
      coalesce(c.query_max_concurrent, 1), coalesce(c.query_max_concurrent, 1), 'running',
      now() + interval '1 minute'
    from query_job j join connection c on c.id = j.connection_id where j.id = ${id}`);
  await db.execute(
    sql`update query_job set status = 'running', lease_until = now() + interval '1 minute', claimed_at = now(), slot_id = ${id} where id = ${id}`,
  );
}

/** Una persona a la que ya se le tomó una consulta: las personas nuevas van antes (ADR 0114). */
async function servedPerson(c: string): Promise<string> {
  const who = await person();
  const done = await newJob(c, who, { createdAt: new Date(Date.now() - 60 * 60_000) });
  await db.execute(
    sql`update query_job set status = 'succeeded', claimed_at = now() - interval '1 minute', request = null, finished_at = now() where id = ${done.id}`,
  );
  return who;
}

const install = policy();
const input = (over: Partial<SignalInput> = {}): SignalInput => ({
  family: "whole",
  install,
  asyncConnectorIds: [],
  requestVersion: QUERY_JOB_REQUEST_VERSION,
  ...over,
});

/** Lo que hace la llamada de tareas o una corredora: escribe y renueva, con la conexión de la última. */
const runnerWrites = (attempted?: ReadonlySet<string>): Promise<SignalWritten> =>
  refreshSignal(db, { ...input(), attempted });

/**
 * Lo que hace quien pide una consulta larga, después de guardarla: en su propia transacción, sin su
 * persona tomada, sin la conexión y sin renovar.
 */
const requestWrites = (): Promise<SignalWritten> => requestSignal(db, input());

const signalRow = async () => {
  const [row] = await db.select().from(queryJobSignal).where(eq(queryJobSignal.family, "whole"));
  return row;
};

const rowsOf = (c: string) => db.select().from(querySlot).where(eq(querySlot.connectionId, c));
const runningOf = async (c: string) => (await rowsOf(c)).filter((r) => r.state === "running");

const need = (slot: Slot | null): Slot => {
  if (slot === null) throw new Error("no slot was given");
  return slot;
};

/** Alguien ocupa un lugar de la conexión, sin esperar. */
async function hold(c: string, p: SlotPolicy): Promise<Slot> {
  return need(await acquireSlot(db, c, p, { userId: await person(), holdMs: 60_000, wait: false }));
}

/** Alguien pide por la cola directa, sin esperar: ¿entra? Si entra, suelta enseguida. */
async function directEnters(c: string, p: SlotPolicy): Promise<boolean> {
  const slot = await acquireSlot(db, c, p, { userId: await person(), holdMs: 60_000, wait: false });
  await slot?.release();
  return slot !== null;
}

/** Una espera que solo vuelve cuando la prueba la despierta (con memoria: ningún aviso se pierde). */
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

/** La misma base con opciones de sesión (`-c nombre=valor`), como las pondría una instalación. */
function withSessionOptions(url: string, options: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("options", options);
  return parsed.toString();
}

/** Una promesa que la prueba resuelve cuando quiere: una barrera sin reloj. */
function barrier() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/** Espera, sin plazo propio, a que ese proceso de la base esté esperando un candado. */
async function untilWaitingForLock(pid: number, signal: AbortSignal): Promise<void> {
  for (;;) {
    signal.throwIfAborted();
    const waiting = await db.execute(
      sql`select 1 from pg_stat_activity where pid = ${pid} and wait_event_type = 'Lock'`,
    );
    if (waiting.rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * Una transacción en otra conexión que no revisa interbloqueos mientras dure la prueba
 * (`deadlock_timeout` de una hora): en un cruce con el producto, quien lo revisa, y recibe el 40P01,
 * es el producto. Postgres se lo da a quien revisa, y revisa cada uno una sola vez por espera.
 */
async function patientTransaction(signal: AbortSignal) {
  const client = await other.$client.connect();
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
  await client.query("set local deadlock_timeout = '1h'");
  const pid = Number((await client.query("select pg_backend_pid() as pid")).rows[0]?.pid);
  return { client, pid, close };
}

/** Deja abierta una transacción en otra conexión de la base, con esas sentencias ya corridas. */
async function holdOpen(statements: readonly string[], signal: AbortSignal) {
  const client = await other.$client.connect();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await client.query("rollback");
    } finally {
      client.release();
    }
  };
  signal.addEventListener("abort", () => void close().catch(() => {}), { once: true });
  try {
    await client.query("begin");
    for (const statement of statements) await client.query(statement);
  } catch (error) {
    await close();
    throw error;
  }
  return { close };
}

// ── Las funciones solas ──────────────────────────────────────────────────────────────

const member = (
  over: Partial<SignalMember> & { id: string; connectionId: string },
): SignalMember => ({
  family: "whole",
  version: 1,
  lastGranted: true,
  valid: true,
  ord: 1,
  pending: true,
  userId: `u-${over.id}`,
  background: false,
  refresh: false,
  granted: false,
  createdAt: new Date(0),
  running: 0,
  capSeen: null,
  backgroundRunning: 0,
  ...over,
});

const notFull = () => false;
/** La conexión de quien pide, con lugares libres y sin nada de segundo plano corriendo. */
const roomy: OwnRoom = { running: 0, backgroundRunning: 0, cap: 1 };

describe("la activa de la señal", () => {
  it("es la primera pendiente cuya conexión no está llena; una llena deja pasar a la siguiente", () => {
    const list = [
      member({ id: "a", connectionId: "A", ord: 1, running: 1, capSeen: 1 }),
      member({ id: "b", connectionId: "B", ord: 2 }),
    ];
    expect(signalActive(list, (m) => m.running >= (m.capSeen ?? Infinity))?.id).toBe("b");
    // Si la conexión de la primera se libera, la primera pasa a ser la activa.
    expect(signalActive(list, notFull)?.id).toBe("a");
  });

  it("una que ya no está pendiente corta la lista: detrás de ella no hay activa", () => {
    const list = [
      member({ id: "a", connectionId: "A", ord: 1, pending: false }),
      member({ id: "b", connectionId: "B", ord: 2 }),
    ];
    expect(signalActive(list, notFull)).toBeNull();
  });

  it("la última solo cuenta si quien la escribió tenía su conexión, y sin vigencia no hay activa", () => {
    const list = [member({ id: "a", connectionId: "A", ord: 1, lastGranted: false })];
    expect(signalActive(list, notFull)).toBeNull();
    const expired = [member({ id: "a", connectionId: "A", ord: 1, valid: false })];
    expect(signalActive(expired, notFull)).toBeNull();
  });

  it("lo de primer plano siempre retiene; un refresco, solo si su conexión se vio llena (concedido)", () => {
    expect(retains(member({ id: "a", connectionId: "A" }))).toBe(true);
    expect(retains(member({ id: "r", connectionId: "A", refresh: true, background: true }))).toBe(
      false,
    );
    expect(
      retains(
        member({ id: "r", connectionId: "A", refresh: true, background: true, granted: true }),
      ),
    ).toBe(true);
  });

  it("el paso de una conexión ve el asiento de la activa solo si es suya y retiene", () => {
    const refresh = member({ id: "r", connectionId: "X", refresh: true, background: true });
    expect(signalSeats([refresh], "X", roomy)).toEqual([]);
    const granted = { ...refresh, granted: true };
    expect(signalSeats([granted], "X", roomy).map((seat) => seat.id)).toEqual(["r"]);
    expect(signalSeats([granted], "Y", roomy)).toEqual([]);
    // La conexión propia se mira con su estado de verdad: llena, la activa no es suya.
    expect(signalSeats([granted], "X", { ...roomy, running: 1 })).toEqual([]);
  });

  it("una de segundo plano con la mitad del segundo plano tomada no es la activa, aunque su conexión tenga lugares libres: deja pasar a la siguiente (revisión de la segunda ronda)", () => {
    // X, de tope 2: un lugar de segundo plano tomado (la mitad) y uno libre. Y está libre.
    const half = { running: 1, capSeen: 2, backgroundRunning: 1 };
    const list = [
      member({ id: "r", connectionId: "X", ord: 1, refresh: true, background: true, ...half }),
      member({ id: "b", connectionId: "Y", ord: 2 }),
    ];
    // Vista desde otra conexión, sin su candado.
    expect(signalActive(list, looksFull)?.id).toBe("b");
    expect(signalSeats(list, "Y", roomy).map((seat) => seat.id)).toEqual(["b"]);
    // Vista desde la suya, con su estado de verdad: tampoco es la activa.
    const own: OwnRoom = { running: 1, backgroundRunning: 1, cap: 2 };
    expect(signalSeats([{ ...list[0], granted: true } as SignalMember], "X", own)).toEqual([]);
    // Una de primer plano en esa misma conexión sí tiene lugar: la mitad no la frena.
    const front = member({ id: "f", connectionId: "X", ord: 1, ...half });
    expect(signalActive([front], looksFull)?.id).toBe("f");
    expect(signalSeats([front], "X", own).map((seat) => seat.id)).toEqual(["f"]);
    // Y con la mitad libre, la de segundo plano vuelve a ser la activa.
    const freed = { ...list[0], backgroundRunning: 0 } as SignalMember;
    expect(signalActive([freed, list[1] as SignalMember], looksFull)?.id).toBe("r");
  });
});

describe("a quién se intenta primero: la función del reparto, la misma que decide el lugar", () => {
  it("una persona con varias consultas no se pone delante de otra con una (orden por turnos)", () => {
    const seat = (id: string, userId: string, at: number): PlanSeat => ({
      id,
      userId,
      background: false,
      createdAt: at,
      kind: "turn",
    });
    const plan = planSeats({
      maxConcurrent: 4,
      maxPerPerson: 100,
      connectionId: "c",
      running: [],
      held: [],
      seats: [seat("a1", "A", 1), seat("a2", "A", 2), seat("a3", "A", 3), seat("b1", "B", 4)],
    });
    expect(plan.order.map((s) => s.id)).toEqual(["a1", "b1", "a2", "a3"]);
    expect(plan.free).toBe(4);
  });
});

describe("un asiento que no puede tomar su lugar no retiene ninguno", () => {
  const seat = (
    id: string,
    userId: string,
    at: number,
    over: Partial<PlanSeat> = {},
  ): PlanSeat => ({ id, userId, background: false, createdAt: at, kind: "turn", ...over });

  it("el segundo plano retiene a lo más su mitad: cuatro refrescos de cuatro personas dejan dos lugares", () => {
    const me = seat("yo", "D", 10, { kind: "me" });
    const plan = planSeats({
      maxConcurrent: 4,
      maxPerPerson: 100,
      connectionId: "c",
      running: [],
      held: [],
      seats: [
        seat("r1", "A", 1, { background: true }),
        seat("r2", "B", 2, { background: true }),
        seat("r3", "C", 3, { background: true }),
        seat("r4", "E", 4, { background: true }),
        me,
      ],
    });
    expect(plan.seated.map((s) => s.id)).toEqual(["r1", "r2", "yo"]);
  });

  it("con un refresco ya corriendo en una conexión de tope 2, otro refresco no retiene el lugar que queda", () => {
    const me = seat("yo", "D", 10, { kind: "me" });
    const plan = planSeats({
      maxConcurrent: 2,
      maxPerPerson: 100,
      connectionId: "c",
      running: [{ background: true, maxConcurrent: 2 }],
      held: [],
      seats: [seat("r2", "B", 2, { background: true }), me],
    });
    expect(plan.seated.map((s) => s.id)).toEqual(["yo"]);
  });

  it("los asientos de una persona cuentan para su tope: el que la dejaría sobre su tope no retiene", () => {
    const me = seat("yo", "B", 10, { kind: "me" });
    const second = seat("a2", "A", 2);
    const plan = planSeats({
      maxConcurrent: 3,
      maxPerPerson: 2,
      connectionId: "c",
      running: [],
      held: [{ userId: "A", connectionId: "otra", maxPerPerson: 2 }],
      seats: [seat("a1", "A", 1), second, seat("a3", "A", 3), me],
    });
    expect(plan.seated.map((s) => s.id)).toEqual(["a1", "yo"]);
    expect(plan.waitOf(second)).toBe("person");
  });

  it("la reserva del tope menos 1 también cuenta los asientos de delante", () => {
    const me = seat("yo", "B", 10, { kind: "me" });
    const plan = planSeats({
      maxConcurrent: 4,
      maxPerPerson: 100,
      connectionId: "c",
      running: [],
      held: [],
      seats: [seat("a1", "A", 1), seat("a2", "A", 2), seat("a3", "A", 3), seat("a4", "A", 4), me],
    });
    expect(plan.seated.map((s) => s.id)).toEqual(["a1", "yo", "a2", "a3"]);
  });

  it("los asientos de una persona cuentan también para su propia consulta directa, y la razón es su persona", () => {
    const me = seat("yo", "A", 10, { kind: "me" });
    const plan = planSeats({
      maxConcurrent: 4,
      maxPerPerson: 100,
      connectionId: "c",
      running: [],
      held: [],
      seats: [seat("a1", "A", 1), seat("a2", "A", 2), seat("a3", "A", 3), me],
    });
    expect(plan.seated.map((s) => s.id)).toEqual(["a1", "a2", "a3"]);
    expect(plan.blockOf(me)).toBeNull();
    expect(plan.waitOf(me)).toBe("person");
  });
});

// ── Con la base ──────────────────────────────────────────────────────────────────────

describe("la lista de la señal", () => {
  it("una por conexión, en el orden de la toma, hasta la primera con lugar; la de una persona en su tope no representa a su conexión", async () => {
    const p = policy({ maxConcurrent: 1, maxPerPerson: 1 });
    const [x1, x2, x3, elsewhere] = [
      await newConnection(1),
      await newConnection(1),
      await newConnection(1),
      await newConnection(1),
    ];
    await hold(x1, p);
    await hold(x2, p);
    const old = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const j1 = await newJob(x1, await person(), { createdAt: old(50) });
    // Otra de la misma conexión llena: no entra a la lista, la conexión ya está representada.
    const j1b = await newJob(x1, await person(), { createdAt: old(45) });
    const j2 = await newJob(x2, await person(), { createdAt: old(40) });
    // Su persona ya ocupa su único lugar en otra conexión: no puede tomar lugar en X3, y la siguiente
    // de X3 la representa.
    const capped = await person();
    need(await acquireSlot(db, elsewhere, p, { userId: capped, holdMs: 60_000, wait: false }));
    const blocked = await newJob(x3, capped, { createdAt: old(35) });
    const j3 = await newJob(x3, await person(), { createdAt: old(30) });
    const after = await newJob(x3, await person(), { createdAt: old(20) });
    const written = await refreshSignal(db, { ...input({ install: p }) });
    expect(written.members).toEqual([j1.id, j2.id, j3.id]);
    expect(written.active?.id).toBe(j3.id);
    expect(written.lastGranted).toBe(true);
    for (const id of [j1b.id, blocked.id, after.id]) expect(written.members).not.toContain(id);
  });

  it("una de segundo plano sin lugar no tapa a la de primer plano de su conexión: las dos van en la lista, y el lugar que se libera es de la que puede tomarlo (revisión de la segunda ronda)", async () => {
    const p = policy({ maxConcurrent: 2 });
    const x = await newConnection(2);
    // X, de tope 2, llena: un lugar de segundo plano (su mitad) y uno de primer plano.
    need(
      await acquireSlot(db, x, p, {
        userId: await person(),
        holdMs: 60_000,
        wait: false,
        background: true,
      }),
    );
    const front = await hold(x, p);
    const old = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    // Un precalentado de la cola: de segundo plano, pero va en el orden de lo de primer plano, y llegó
    // antes que la consulta de una persona.
    const warm = await newJob(x, await person(), { createdAt: old(50), origin: "prewarm" });
    const asked = await newJob(x, await person(), { createdAt: old(40) });
    const written = await refreshSignal(db, input({ install: p }));
    expect(written.members).toEqual([warm.id, asked.id]);
    expect(written.active).toBeNull();
    // Se suelta el lugar de primer plano. La mitad del segundo plano sigue tomada: el precalentado no
    // puede tomar el lugar, y la consulta de la persona sí. Quien llega por la cola directa no entra.
    await front.release();
    expect(await directEnters(x, p)).toBe(false);
    expect(await runningOf(x)).toHaveLength(1);
    // Y quien corre la elige: es la activa.
    const next = await refreshSignal(db, input({ install: p }));
    expect(next.active?.id).toBe(asked.id);
    expect(countedActive(next)?.id).toBe(asked.id);
  });
});

describe("la sentencia con que el paso lee la señal", () => {
  it("sin estadísticas de la señal, su costo estimado queda bajo el umbral de fábrica del compilador de Postgres: el paso no paga la compilación (revisión de la segunda ronda)", async () => {
    // La base de la prueba está recién creada, como una instalación nueva: Postgres supone cientos de
    // filas en la señal. Con una subconsulta por cada número de la conexión, el costo estimado pasaba
    // `jit_above_cost` (100.000, de fábrica) y cada paso del reparto pagaba unos milisegundos de
    // compilación. No mide tiempo: mira lo que estima el planificador. Con una sola lectura por
    // consulta, el peor plan (sin la memoria por conexión ni las otras uniones) estima unos 60.000.
    const FACTORY_JIT_ABOVE_COST = 100_000;
    const x = await newConnection(1);
    await newJob(x, await person());
    await runnerWrites();
    const plan = await db.execute<{ "QUERY PLAN": { Plan: { "Total Cost": number } }[] }>(
      sql`explain (format json) ${signalStatement(true)}`,
    );
    const cost = plan.rows[0]?.["QUERY PLAN"][0]?.Plan["Total Cost"];
    expect(cost).toBeGreaterThan(0);
    expect(cost).toBeLessThan(FACTORY_JIT_ABOVE_COST);
  });

  it("la sentencia con que el paso mira todo de una vez (la señal, las filas y lo que tienen las personas) también queda bajo ese umbral", async () => {
    // La señal va dentro de la sentencia del paso: sumarle la limpieza y las filas no puede llevarla
    // al compilador. Mismo criterio que arriba: lo que estima el planificador, no un tiempo.
    const FACTORY_JIT_ABOVE_COST = 100_000;
    const x = await newConnection(1);
    const ana = await person();
    await newJob(x, ana);
    await runnerWrites();
    const plan = await db.execute<{ "QUERY PLAN": { Plan: { "Total Cost": number } }[] }>(
      sql`explain (format json) ${lookStatement(x, ana)}`,
    );
    const cost = plan.rows[0]?.["QUERY PLAN"][0]?.Plan["Total Cost"];
    expect(cost).toBeGreaterThan(0);
    expect(cost).toBeLessThan(FACTORY_JIT_ABOVE_COST);
  });
});

describe("un refresco retiene solo si su conexión se vio llena mientras seguía en la lista (D3)", () => {
  it("con su conexión libre no retiene: quien llega por la cola directa entra", async () => {
    const p = policy({ maxConcurrent: 1 });
    const x = await newConnection(1);
    const r = await newJob(x, await person(), { refresh: true });
    const written = await runnerWrites();
    expect(written.active?.id).toBe(r.id);
    expect(written.granted).toEqual([]);
    expect(await directEnters(x, p)).toBe(true);
  });

  it("vista llena, queda concedido y retiene el lugar que se libera; una de primer plano con lugar que llega delante se lo quita", async () => {
    const p = policy({ maxConcurrent: 1 });
    const [x, y] = [await newConnection(1), await newConnection(1)];
    const holder = await hold(x, p);
    const r = await newJob(x, await person(), { refresh: true });
    const written = await runnerWrites();
    expect(written.members).toEqual([r.id]);
    expect(written.granted).toEqual([r.id]);
    // Se libera su lugar: es del refresco, no de quien llega por la cola directa.
    await holder.release();
    expect(await directEnters(x, p)).toBe(false);
    // Llega una de primer plano con lugar en otra conexión: va delante (ADR 0111) y el refresco sale de
    // la lista, con lo concedido.
    const f = await newJob(y, await person());
    const after = await requestWrites();
    expect(after.members).toEqual([f.id]);
    expect(after.granted).toEqual([]);
    expect(await directEnters(x, p)).toBe(true);
    // Cuando la de primer plano ya corre, el refresco vuelve a la lista, pero sin concesión: su
    // conexión no se vio llena desde que volvió.
    await startJob(f.id);
    const back = await runnerWrites();
    expect(back.members).toEqual([r.id]);
    expect(back.granted).toEqual([]);
    expect(await directEnters(x, p)).toBe(true);
  });

  it("si el pedido de una de primer plano no llega a escribir la señal, el refresco concedido sigue reteniendo hasta la escritura siguiente, y la de quien corre se lo quita", async () => {
    const p = policy({ maxConcurrent: 1 });
    const [x, y] = [await newConnection(1), await newConnection(1)];
    const holder = await hold(x, p);
    const r = await newJob(x, await person(), { refresh: true });
    expect((await runnerWrites()).granted).toEqual([r.id]);
    await holder.release();
    // Llega una de primer plano con lugar en otra conexión, y su pedido no escribe la señal (la fila
    // de la señal no se soltó a tiempo, ADR 0118, "El pedido y la señal"): la señal sigue como estaba,
    // y el lugar que se liberó sigue siendo del refresco.
    const f = await newJob(y, await person());
    expect(await directEnters(x, p)).toBe(false);
    // La escritura siguiente, la de quien corre al empezar su llamada, arma la lista entera desde la
    // cola: la de primer plano va delante y el refresco sale, con lo concedido. Esa llamada intenta
    // primero a la de primer plano, no al refresco.
    const next = await runnerWrites();
    expect(next.members).toEqual([f.id]);
    expect(next.active?.id).toBe(f.id);
    expect(next.granted).toEqual([]);
    expect(await directEnters(x, p)).toBe(true);
  });

  it("un intento sin lugar por su conexión lo deja concedido aunque al escribir ya haya lugar", async () => {
    const p = policy({ maxConcurrent: 1 });
    const x = await newConnection(1);
    const r = await newJob(x, await person(), { refresh: true });
    const written = await runnerWrites(new Set([r.id]));
    expect(written.granted).toEqual([r.id]);
    expect(await directEnters(x, p)).toBe(false);
  });

  it("lo concedido sigue mientras siga en la lista, aunque otra escritura no lo vea lleno", async () => {
    const p = policy({ maxConcurrent: 1 });
    const x = await newConnection(1);
    const holder = await hold(x, p);
    const r = await newJob(x, await person(), { refresh: true });
    await runnerWrites();
    await holder.release();
    const again = await runnerWrites();
    expect(again.members).toEqual([r.id]);
    expect(again.granted).toEqual([r.id]);
    expect(await directEnters(x, p)).toBe(false);
  });
});

describe("la activa de primer plano se honra (D3)", () => {
  it("quien llega después no la saca de la cabeza, aunque vaya antes en el orden de la toma", async () => {
    const p = policy({ maxConcurrent: 1 });
    const [x, y] = [await newConnection(1), await newConnection(1)];
    const served = await servedPerson(y);
    const l = await newJob(x, served);
    const first = await runnerWrites();
    expect(first.active?.id).toBe(l.id);
    // Una persona nueva: va antes que una ya atendida (ADR 0114), pero llegó después de la activa.
    const f = await newJob(y, await person());
    const after = await requestWrites();
    expect(after.members).toEqual([l.id]);
    expect((await runnerWrites()).active?.id).toBe(l.id);
    expect(await directEnters(x, p)).toBe(false);
    // Ya tomada la honrada, la lista vuelve al orden de la toma.
    await startJob(l.id);
    expect((await runnerWrites()).members).toEqual([f.id]);
  });

  it("si se libera la conexión de una que iba delante, esa pasa a ser la activa y la honrada deja de retener", async () => {
    const p = policy({ maxConcurrent: 1 });
    const [z, x] = [await newConnection(1), await newConnection(1)];
    const holder = await hold(z, p);
    const k = await newJob(z, await person(), { createdAt: new Date(Date.now() - 60_000) });
    const l = await newJob(x, await person());
    const first = await runnerWrites();
    expect(first.members).toEqual([k.id, l.id]);
    expect(first.active?.id).toBe(l.id);
    expect(await directEnters(x, p)).toBe(false);
    await holder.release();
    // Sin escribir nada: el paso de X ya ve a K como la activa y deja de retenerle el lugar a L.
    expect(await directEnters(x, p)).toBe(true);
    expect(await directEnters(z, p)).toBe(false);
    // Y quien escribe la lista otra vez pone a K a la cabeza.
    expect((await runnerWrites()).active?.id).toBe(k.id);
  });

  it("una que ya no puede (corre o se cerró) deja de ser honrada y la lista se calcula de nuevo", async () => {
    const [x, y] = [await newConnection(1), await newConnection(1)];
    const l = await newJob(x, await person());
    expect((await runnerWrites()).active?.id).toBe(l.id);
    const f = await newJob(y, await person());
    await db.execute(
      sql`update query_job set status = 'cancelled', request = null, finished_at = now() where id = ${l.id}`,
    );
    expect((await requestWrites()).members).toEqual([f.id]);
  });
});

describe("la vigencia de la señal", () => {
  it("solo la renueva quien corre: un pedido cambia la lista, nunca el reloj", async () => {
    const p = policy({ maxConcurrent: 1 });
    const [x, z] = [await newConnection(1), await newConnection(1)];
    const j = await newJob(x, await person());
    await runnerWrites();
    expect(await directEnters(x, p)).toBe(false);
    // Pasó la vigencia sin que nadie corriera.
    await db.execute(
      sql`update query_job_signal set renewed_at = now() - ${`${SIGNAL_TTL_MS + 1000} milliseconds`}::interval`,
    );
    expect(await directEnters(x, p)).toBe(true);
    // Un pedido cambia la lista (llega una más vieja, sin lugar, que va delante) y no la renueva: la
    // última sigue siendo la misma y sigue sin retener.
    await hold(z, p);
    const k = await newJob(z, await person(), { createdAt: new Date(Date.now() - 60_000) });
    const version = (await signalRow())?.version ?? 0;
    const written = await requestWrites();
    expect(written.members).toEqual([k.id, j.id]);
    expect(written.lastGranted).toBe(true);
    expect((await signalRow())?.version).toBeGreaterThan(version);
    expect(await directEnters(x, p)).toBe(true);
    // Quien corre la renueva.
    await runnerWrites();
    expect(await directEnters(x, p)).toBe(false);
  });
});

describe("dos activas a la vez (el cruce, ADR 0118)", () => {
  it("nadie entra de más, y se corrige en la siguiente mirada de quien espera", async ({
    signal,
  }) => {
    const p = policy({ maxConcurrent: 1 });
    const [x1, x2] = [await newConnection(1), await newConnection(1)];
    const holder = await hold(x1, p);
    const c1 = await newJob(x1, await person(), { createdAt: new Date(Date.now() - 60_000) });
    const c2 = await newJob(x2, await person());
    const written = await runnerWrites();
    expect(written.members).toEqual([c1.id, c2.id]);
    // Quien espera en X2 mira: X1 llena, así que la activa es C2 y le retiene el lugar. Se queda
    // detenido justo después de mirar, con la señal ya leída.
    let looks = 0;
    let reached: () => void = () => {};
    const atLook = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let proceed: () => void = () => {};
    const resume = new Promise<void>((resolve) => {
      proceed = resolve;
    });
    const w = waker();
    const stop = new AbortController();
    const waiting = acquireSlot(db, x2, p, {
      userId: await person(),
      holdMs: 60_000,
      wait: true,
      signal: AbortSignal.any([signal, stop.signal]),
      sleep: w.sleep,
      afterLook: async () => {
        looks += 1;
        if (looks === 1) {
          reached();
          await resume;
        }
      },
    });
    await atLook;
    // Mientras tanto se libera X1: C1, que iba delante, pasa a ser la activa y retiene X1. Por un
    // momento las dos retienen.
    await holder.release();
    expect(await directEnters(x1, p)).toBe(false);
    proceed();
    // La primera mirada de X2 era con la foto vieja: no entró (nadie entra de más).
    await new Promise<void>((resolve) => {
      const check = async () => {
        if ((await db.select().from(querySlot).where(eq(querySlot.connectionId, x2))).length > 0)
          return resolve();
        setTimeout(() => void check(), 5);
      };
      void check();
    });
    expect(await runningOf(x2)).toHaveLength(0);
    expect(looks).toBe(1);
    // En la mirada siguiente ve a C1 como la activa: el lugar de X2 ya no es de C2, y entra.
    w.wake();
    const slot = need(await waiting);
    stop.abort();
    expect(looks).toBe(2);
    expect((await runningOf(x2)).map((row) => row.id)).toEqual([slot.id]);
    await slot.release();
  });
});

describe("el orden de los candados: persona → conexión → consulta → lugar → señal", () => {
  it("quien escribe la señal no espera a un paso a medias que tiene la persona y la conexión de la activa", async ({
    signal,
  }) => {
    const x = await newConnection(1);
    const owner = await person();
    await newJob(x, owner);
    await db.execute(
      sql`insert into query_person_lock (user_id) values (${owner}) on conflict do nothing`,
    );
    const held = await holdOpen(
      [
        `select 1 from query_person_lock where user_id = '${owner}' for no key update`,
        `select 1 from connection where id = '${x}' for no key update`,
      ],
      signal,
    );
    try {
      // Pide la conexión un tramo corto; no la consigue y escribe igual, sin dar la última por buena.
      const written = await runnerWrites();
      expect(written.active).not.toBeNull();
      expect(written.lastGranted).toBe(false);
    } finally {
      await held.close();
    }
  });

  it("un `for update` ajeno sobre la fila de la señal sí lo frena (la prueba tiene sensibilidad)", async ({
    signal,
  }) => {
    const x = await newConnection(1);
    await newJob(x, await person());
    await runnerWrites();
    const held = await holdOpen(
      ["select 1 from query_job_signal where family = 'whole' for update"],
      signal,
    );
    try {
      const writing = db.transaction(async (tx: DatabaseExecutor) => {
        await tx.execute(sql`select set_config('lock_timeout', ${`${LOCK_WAIT_MS}ms`}, true)`);
        return writeSignal(tx, { ...input(), lockConnection: false, renew: false });
      });
      await expect(writing).rejects.toBeDefined();
    } finally {
      await held.close();
    }
  });

  it("la limpieza del paso salta una fila de lugar vencida que otro tiene tomada: el paso no espera filas de lugar", async ({
    signal,
  }) => {
    const c = await newConnection();
    const p = policy();
    const owner = await person();
    await db.execute(
      sql`insert into query_person_lock (user_id) values (${owner}) on conflict do nothing`,
    );
    // Un lugar vencido de una consulta larga perdida, que otra transacción está acortando (como
    // `failAbandoned`, que escribe los lugares de varias consultas sin la conexión).
    const expired = uuidv7();
    await db.execute(sql`
      insert into query_slot (id, connection_id, user_id, background, max_concurrent, max_per_person,
        state, expires_at)
      values (${expired}, ${c}, ${owner}, false, 4, 6, 'running', now() - interval '1 minute')`);
    const held = await holdOpen(
      [`select 1 from query_slot where id = '${expired}' for no key update`],
      signal,
    );
    try {
      const contended = slotCounters.contended;
      const slot = await acquireSlot(db, c, p, {
        userId: await person(),
        holdMs: 60_000,
        wait: false,
      });
      expect(slot, "el paso esperó la fila vencida y se rindió").not.toBeNull();
      expect(slotCounters.contended).toBe(contended);
      // La fila tomada sigue ahí: no cuenta para nada, y la borra el paso siguiente.
      expect((await rowsOf(c)).map((row) => row.id)).toContain(expired);
      await slot?.release();
    } finally {
      await held.close();
    }
    expect(await directEnters(c, p)).toBe(true);
    expect((await rowsOf(c)).map((row) => row.id)).not.toContain(expired);
  });

  it("la primera escritura de la señal crea su fila con la conexión de la activa ya tomada", async ({
    signal,
  }) => {
    const x = await newConnection(1);
    await newJob(x, await person());
    // Una pausa de la prueba: la fila de la señal no se inserta hasta que la prueba la suelta, sin
    // plazo. Mientras tanto se mira, sin esperar, si la conexión de la activa ya está tomada.
    await db.execute(sql`create table if not exists zz_pause (id int primary key)`);
    await db.execute(sql`insert into zz_pause values (1) on conflict do nothing`);
    await db.execute(sql`create or replace function zz_pause_signal() returns trigger as $$
      declare previous text := current_setting('lock_timeout');
      begin
        perform set_config('lock_timeout', '0', true);
        perform 1 from zz_pause where id = 1 for update;
        perform set_config('lock_timeout', previous, true);
        return new;
      end $$ language plpgsql`);
    await db.execute(sql`create trigger zz_pause_signal before insert on query_job_signal
      for each row execute function zz_pause_signal()`);
    const paused = await holdOpen(["select 1 from zz_pause where id = 1 for update"], signal);
    try {
      const writing = runnerWrites();
      for (;;) {
        signal.throwIfAborted();
        const waiting = await db.execute(sql`
          select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and query ilike 'insert into "query_job_signal"%'`);
        if (waiting.rows.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const probed = await other
        .transaction((tx: DatabaseExecutor) =>
          tx.execute(sql`select 1 from connection where id = ${x} for share nowait`),
        )
        .then(
          () => "libre",
          (error: unknown) => (isLockTimeout(error) ? "tomada" : error),
        );
      expect(probed, "la fila de la señal se creó antes de tomar la conexión").toBe("tomada");
      await paused.close();
      const written = await writing;
      expect(written.active?.connectionId).toBe(x);
      expect(written.lastGranted).toBe(true);
    } finally {
      await paused.close();
      await db.execute(sql`drop trigger if exists zz_pause_signal on query_job_signal`);
    }
  });
});

describe('un interbloqueo de verdad (40P01) no sale crudo (ADR 0118, "El orden de los candados")', () => {
  // Las sesiones del producto revisan interbloqueos a los 20 ms, menos que su espera de un candado
  // (`LOCK_WAIT_MS`): como una instalación con un `deadlock_timeout` corto. Con el de fábrica (1 s),
  // estos caminos salen antes por 55P03.
  let quick: Database;
  beforeAll(async () => {
    quick = createDatabase(withSessionOptions(t.url, "-c deadlock_timeout=20ms"), { poolMax: 2 });
    await db.execute(sql`create table if not exists zz_cycle (id int primary key)`);
    await db.execute(sql`insert into zz_cycle values (1) on conflict do nothing`);
  });
  afterAll(async () => {
    await closeDatabase(quick);
  });

  it("en el paso del reparto: se deshace, se cuenta aparte y se vuelve a intentar", async ({
    signal,
  }) => {
    const c = await newConnection();
    const who = await person();
    const rival = await patientTransaction(signal);
    try {
      // La rival tiene una fila que el paso va a pedir.
      await rival.client.query("select 1 from zz_cycle where id = 1 for update");
      const inside = barrier();
      const go = barrier();
      let first = true;
      const deadlocked = slotCounters.deadlocked;
      let settled = false;
      const taking = acquireSlot(quick, c, policy(), {
        userId: who,
        holdMs: 60_000,
        wait: true,
        onTaken: async (tx) => {
          if (!first) return;
          first = false;
          inside.open();
          await go.opened;
          // Esta espera, sin el plazo del paso: la corta la revisión de interbloqueos, no `lock_timeout`.
          await tx.execute(sql`select set_config('lock_timeout', '0', true)`);
          await tx.execute(sql`select 1 from zz_cycle where id = 1 for update`);
        },
      }).finally(() => {
        settled = true;
      });
      // El paso tiene la persona y la conexión: la rival pide la conexión y queda esperándolo.
      await inside.opened;
      const rivalWaits = rival.client.query(
        "select 1 from connection where id = $1 for no key update",
        [c],
      );
      await untilWaitingForLock(rival.pid, signal);
      // Ahora el paso pide la fila de la rival: el cruce está armado y lo revisa el paso.
      go.open();
      while (!settled && slotCounters.deadlocked === deadlocked) {
        signal.throwIfAborted();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await rivalWaits;
      await rival.close(true);
      const slot = need(await taking);
      expect(slotCounters.deadlocked).toBe(deadlocked + 1);
      expect((await runningOf(c)).map((row) => row.id)).toEqual([slot.id]);
      await slot.release();
    } finally {
      await rival.close(false);
    }
  });

  it("con el candado de la persona: se deshace, se cuenta aparte y se vuelve a intentar", async ({
    signal,
  }) => {
    const who = await person();
    await db.execute(
      sql`insert into query_person_lock (user_id) values (${who}) on conflict do nothing`,
    );
    const rival = await patientTransaction(signal);
    try {
      await rival.client.query("select 1 from zz_cycle where id = 1 for update");
      const inside = barrier();
      const go = barrier();
      let first = true;
      const deadlocked = slotCounters.deadlocked;
      let settled = false;
      const working = inPersonLock(
        quick,
        who,
        async (tx) => {
          if (first) {
            first = false;
            inside.open();
            await go.opened;
            await tx.execute(sql`select set_config('lock_timeout', '0', true)`);
            await tx.execute(sql`select 1 from zz_cycle where id = 1 for update`);
          }
          return "hecho";
        },
        // Sin presupuesto que se acabe antes de que la prueba suelte a la rival.
        10 * 60_000,
      ).finally(() => {
        settled = true;
      });
      await inside.opened;
      const rivalWaits = rival.client.query(
        "select 1 from query_person_lock where user_id = $1 for no key update",
        [who],
      );
      await untilWaitingForLock(rival.pid, signal);
      go.open();
      while (!settled && slotCounters.deadlocked === deadlocked) {
        signal.throwIfAborted();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await rivalWaits;
      await rival.close(true);
      expect(await working).toBe("hecho");
      expect(slotCounters.deadlocked).toBe(deadlocked + 1);
    } finally {
      await rival.close(false);
    }
  });

  it("con el candado de la persona y el presupuesto agotado: sale `person_busy` con la causa `deadlock`", async ({
    signal,
  }) => {
    const who = await person();
    await db.execute(
      sql`insert into query_person_lock (user_id) values (${who}) on conflict do nothing`,
    );
    const rival = await patientTransaction(signal);
    try {
      await rival.client.query("select 1 from zz_cycle where id = 1 for update");
      const inside = barrier();
      const go = barrier();
      const deadlocked = slotCounters.deadlocked;
      // Presupuesto 0: el primer interbloqueo ya lo agota, y el pedido sale con su razón.
      const working = inPersonLock(
        quick,
        who,
        async (tx) => {
          inside.open();
          await go.opened;
          await tx.execute(sql`select set_config('lock_timeout', '0', true)`);
          await tx.execute(sql`select 1 from zz_cycle where id = 1 for update`);
          return "hecho";
        },
        0,
      ).then(
        (done) => done,
        (error: unknown) => error,
      );
      await inside.opened;
      const rivalWaits = rival.client.query(
        "select 1 from query_person_lock where user_id = $1 for no key update",
        [who],
      );
      await untilWaitingForLock(rival.pid, signal);
      go.open();
      const outcome = await working;
      await rivalWaits;
      await rival.close(true);
      expect(
        isAppError(outcome) && outcome.code,
        isDeadlock(outcome) ? "salió el 40P01 crudo" : String(outcome),
      ).toBe("rate_limited");
      expect(isAppError(outcome) && outcome.details).toEqual({
        reason: "person_busy",
        cause: "deadlock",
      });
      expect(slotCounters.deadlocked).toBe(deadlocked + 1);
    } finally {
      await rival.close(false);
    }
  });
});

describe("tomar el lugar y cerrar la consulta a la vez: consulta → lugar en los dos", () => {
  /** La consulta larga mira: sin lugar se va sin dejar nada escrito (no espera dentro de la llamada). */
  const attemptJob = (
    c: string,
    p: SlotPolicy,
    who: string,
    job: { id: string; createdAt: Date },
    over: Partial<SlotOptions> = {},
  ) =>
    acquireSlot(db, c, p, {
      userId: who,
      holdMs: 60_000,
      wait: false,
      turn: { id: job.id, arrivedAt: job.createdAt },
      ...over,
    });

  it("con el cierre a medias, tomar el lugar espera a la consulta y no al revés: ninguna espera a la otra", async ({
    signal,
  }) => {
    const c = await newConnection();
    const p = policy({ maxPerPerson: 100 });
    const owner = await person();
    const job = await newJob(c, owner);
    await db.execute(
      sql`update query_job set status = 'running', lease_until = now() + interval '1 minute' where id = ${job.id}`,
    );
    const closing = await other.$client.connect();
    let closed = false;
    const finishClosing = async (commit: boolean) => {
      if (closed) return;
      closed = true;
      try {
        await closing.query(commit ? "commit" : "rollback");
      } finally {
        closing.release();
      }
    };
    signal.addEventListener("abort", () => void finishClosing(false).catch(() => {}), {
      once: true,
    });
    await closing.query("begin");
    await closing.query(
      "update query_job set status = 'failed', request = null, finished_at = now() where id = $1",
      [job.id],
    );
    const closingPid = Number((await closing.query("select pg_backend_pid() as pid")).rows[0]?.pid);
    const contendedBefore = slotCounters.contended;
    const taking = attemptJob(c, p, owner, job, {
      onTaken: async (tx, slotId) => {
        await tx.update(queryJob).set({ slotId }).where(eq(queryJob.id, job.id));
      },
    });
    for (;;) {
      signal.throwIfAborted();
      const waiting = await db.execute(sql`
        select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock' and pid <> ${closingPid}`);
      if (waiting.rows.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    let deleted = false;
    const deleting = closing.query("delete from query_slot where id = $1", [job.id]).then(() => {
      deleted = true;
    });
    for (;;) {
      signal.throwIfAborted();
      if (deleted) break;
      const blocked = await db.execute(sql`
        select 1 from pg_stat_activity where pid = ${closingPid} and wait_event_type = 'Lock'`);
      expect(blocked.rows.length, "el cierre quedó esperando al paso").toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await deleting;
    await finishClosing(true);
    const slot = need(await taking);
    expect(slotCounters.contended).toBe(contendedBefore);
    expect((await runningOf(c)).map((row) => row.id)).toEqual([job.id]);
    await slot.release();
  });

  it("con un lugar suyo vencido, el paso toma la consulta antes de borrar ninguna fila de lugar: quien la cierra no lo espera", async ({
    signal,
  }) => {
    const c = await newConnection();
    const p = policy({ maxPerPerson: 100 });
    const owner = await person();
    const job = await newJob(c, owner);
    // La corredora se detuvo un rato largo: su toma venció y el lugar que tenía (con su número) también.
    await db.execute(
      sql`update query_job set status = 'running', lease_until = now() - interval '1 second' where id = ${job.id}`,
    );
    await db.execute(
      sql`insert into query_person_lock (user_id) values (${owner}) on conflict do nothing`,
    );
    await db.execute(sql`
      insert into query_slot (id, connection_id, user_id, background, max_concurrent, max_per_person, state, expires_at)
      values (${job.id}, ${c}, ${owner}, false, 4, 100, 'running', now() - interval '1 second')`);
    const closing = await other.$client.connect();
    let closed = false;
    const finishClosing = async (commit: boolean) => {
      if (closed) return;
      closed = true;
      try {
        await closing.query(commit ? "commit" : "rollback");
      } finally {
        closing.release();
      }
    };
    signal.addEventListener("abort", () => void finishClosing(false).catch(() => {}), {
      once: true,
    });
    let taking: Promise<Slot | null> = Promise.resolve(null);
    try {
      await closing.query("begin");
      await closing.query("select id from query_job where id = $1 for update", [job.id]);
      const closingPid = Number(
        (await closing.query("select pg_backend_pid() as pid")).rows[0]?.pid,
      );
      // El hecho: el paso quedó esperando el candado de la consulta. Si se rindió antes de que se lo
      // viera esperando (la máquina cargada), se lo lanza de nuevo; rendido no deja nada escrito.
      for (;;) {
        signal.throwIfAborted();
        let settled = false;
        taking = attemptJob(c, p, owner, job, {
          onTaken: async (tx, slotId) => {
            await tx.update(queryJob).set({ slotId }).where(eq(queryJob.id, job.id));
          },
        }).finally(() => {
          settled = true;
        });
        let seen = false;
        while (!settled && !seen) {
          const waiting = await db.execute(sql`
            select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock' and pid <> ${closingPid}`);
          seen = waiting.rows.length > 0;
          if (!seen) await new Promise((resolve) => setTimeout(resolve, 5));
        }
        if (seen) break;
        await taking.catch(() => null);
      }
      // El cierre sigue: cierra la consulta y borra su lugar. El paso no tiene ninguna fila de lugar:
      // el cierre no lo espera.
      await closing.query(
        "update query_job set status = 'failed', request = null, finished_at = now() where id = $1",
        [job.id],
      );
      let deleted = false;
      const deleting = closing.query("delete from query_slot where id = $1", [job.id]).then(() => {
        deleted = true;
      });
      for (;;) {
        signal.throwIfAborted();
        if (deleted) break;
        const blocked = await db.execute(sql`
        select 1 from pg_stat_activity where pid = ${closingPid} and wait_event_type = 'Lock'`);
        expect(blocked.rows.length, "el cierre quedó esperando al paso").toBe(0);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await deleting;
      await finishClosing(true);
    } finally {
      await finishClosing(false);
      const slot = await taking.catch(() => null);
      await slot?.release();
    }
  });

  it("nunca termina en 40P01", async () => {
    const c = await newConnection();
    const p = policy({ maxConcurrent: 4, maxPerPerson: 100 });
    const failures: unknown[] = [];
    for (let round = 0; round < 30; round++) {
      const owner = await person();
      const job = await newJob(c, owner);
      await db.execute(
        sql`update query_job set status = 'running', lease_until = now() + interval '1 minute' where id = ${job.id}`,
      );
      const taking = attemptJob(c, p, owner, job, {
        onTaken: async (tx, slotId) => {
          await tx.update(queryJob).set({ slotId }).where(eq(queryJob.id, job.id));
        },
      });
      // Lo que hace `finish`: la consulta primero, su lugar después, en una transacción.
      const closing = other.transaction(async (tx) => {
        await tx.execute(
          sql`update query_job set status = 'failed', request = null, finished_at = now(), slot_id = null where id = ${job.id} and status = 'running'`,
        );
        await tx.delete(querySlot).where(eq(querySlot.id, job.id));
      });
      const results = await Promise.allSettled([taking, closing]);
      for (const result of results) if (result.status === "rejected") failures.push(result.reason);
      const slot = await taking.catch(() => null);
      await slot?.release();
      await db.delete(querySlot).where(eq(querySlot.id, job.id));
    }
    const codes = failures.map(
      (error) => (error as { cause?: { code?: string } }).cause?.code ?? String(error),
    );
    expect(codes).toEqual([]);
  }, 60_000);
});

describe("la señal convive con los pasos del reparto, los pedidos y las corredoras", () => {
  it("a la vez, en dos instancias: sin 40P01 ni otro error, y sin pasar de ningún tope", async () => {
    const connections = await Promise.all([newConnection(2), newConnection(2), newConnection(2)]);
    const people = await Promise.all([person(), person(), person(), person()]);
    const p = policy({ maxConcurrent: 2, maxWaiting: 4, maxPerPerson: 2, maxWaitMs: 400 });
    const signalInput = input({ install: p });
    const instances = [db, other];
    const failures: unknown[] = [];
    const settle = async (work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (error) {
        failures.push(error);
      }
    };
    const jobs: { id: string; createdAt: Date; c: string; who: string }[] = [];
    await Promise.all(
      Array.from({ length: 160 }, (_, i) =>
        settle(async () => {
          const c = connections[i % 3] as string;
          const who = people[i % 4] as string;
          const instance = instances[i % 2] as Database;
          switch (i % 5) {
            case 0: {
              // La cola directa: toma y suelta.
              const slot = await acquireSlot(instance, c, p, {
                userId: who,
                holdMs: 60_000,
                wait: true,
              }).catch((error: unknown) => {
                if (!(error instanceof Error && "code" in error && error.code === "rate_limited")) {
                  throw error;
                }
                return null;
              });
              await slot?.release();
              break;
            }
            case 1: {
              // Un pedido de consulta larga: la consulta, y después la señal en su propia transacción
              // (el camino de `enqueue`).
              const job = await newJob(c, who, { refresh: i % 10 === 1 });
              await requestSignal(instance, signalInput);
              jobs.push({ ...job, c, who });
              break;
            }
            case 2: {
              // Una corredora: escribe y renueva, con la conexión de la última.
              await refreshSignal(instance, signalInput);
              break;
            }
            case 3: {
              // Una cancelación: la consulta se cierra y suelta lo que tenga (consulta → lugar).
              const job = jobs.shift();
              if (job === undefined) break;
              await instance.transaction(async (tx) => {
                await tx.execute(
                  sql`update query_job set status = 'cancelled', request = null, finished_at = now() where id = ${job.id} and status in ('queued', 'running')`,
                );
                await tx.delete(querySlot).where(eq(querySlot.id, job.id));
              });
              break;
            }
            default: {
              // La consulta larga que mira.
              const job = jobs.find((candidate) => candidate.c === c);
              if (job === undefined) break;
              const slot = await acquireSlot(instance, c, p, {
                userId: job.who,
                holdMs: 60_000,
                wait: false,
                turn: { id: job.id, arrivedAt: job.createdAt },
              });
              await slot?.release();
            }
          }
        }),
      ),
    );
    const codes = failures.map((error) => {
      const code = (error as { cause?: { code?: string } }).cause?.code;
      return code ?? String(error);
    });
    expect(codes).toEqual([]);
    const peaks = await db.execute<{ peak: number }>(
      sql`select peak from zz_peak_connection where connection_id in (${sql.join(
        connections.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
    expect(peaks.rows.length).toBeGreaterThan(0);
    for (const row of peaks.rows) expect(row.peak).toBeLessThanOrEqual(p.maxConcurrent);
    const personal = await db.execute<{ peak: number }>(
      sql`select peak from zz_peak_person where user_id in (${sql.join(
        people.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
    for (const row of personal.rows) expect(row.peak).toBeLessThanOrEqual(p.maxPerPerson ?? 0);
  }, 60_000);
});
