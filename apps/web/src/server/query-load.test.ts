/**
 * La prueba de carga de la cola y de los topes (tarea 24 de F1, ADR 0114), con procesos de verdad y
 * la base de verdad. Corre sola con `pnpm test`, en cada versión, y no mide tiempo: afirma sobre lo
 * que pasó (picos de lugares tomados, quién terminó, con qué error), no sobre cuánto tardó.
 *
 * Tres procesos de Node (instancias, `e2e/carga/instance.ts`) con su propio pool y el motor real
 * atienden a las personas de la talla grande (`SIZE_TARGETS.large.concurrentUsers`, leído de
 * `size-targets.ts`) a la vez. Una consulta "pesada" queda retenida en la fuente hasta que la prueba
 * abre su compuerta, después de ver el hecho que espera (por ejemplo, la conexión pesada con sus
 * cuatro lugares tomados). Los plazos de la prueba son guardas contra un cuelgue, no medidas.
 *
 * Si falta Postgres, la prueba falla: no se salta callada. Las personas, las fuentes y los valores
 * son inventados.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SAMPLE_HOST, SAMPLE_PASSWORD } from "@mixto/connectors/testing";
import { OWNER_ROLE, SIZE_TARGETS, uuidv7 } from "@mixto/core";
import { connection, type Database, member, user } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { explainTurnSkip, judgeSeats, judgeTurns, readWatch } from "../../e2e/carga/vigilante";
import {
  buildDeps,
  type GateName,
  installLoadTables,
  LOAD_SAMPLE_PORT,
  newBoxKey,
  resetWatch,
  WORKERS_PER_INSTANCE,
} from "../../e2e/carga/world";
import { createConnection } from "./connections";
import type { SlotPolicy } from "./query-slots";
import { insertWorkspace, roomy } from "./test-helpers";

// ── Lo que se promete, con los números del producto ────────────────────────────────────

/** Las personas a la vez de la talla grande: de `size-targets.ts`, nunca escritas aquí. */
const PEOPLE = SIZE_TARGETS.large.concurrentUsers;
const INSTANCES = 3;
const POOL_MAX = 6;

/** La política de fábrica de la instalación (`QUERY_MAX_CONCURRENT` y las demás), en milisegundos. */
const POLICY: SlotPolicy = {
  maxConcurrent: 4,
  maxWaiting: 16,
  // Más que cualquier espera de la prueba: lo que no cabe se rechaza por la cola llena, no por el
  // reloj.
  maxWaitMs: 15 * 60_000,
  maxPerPerson: 6,
  maxWaitingPerPerson: 8,
};
const JOBS_PER_PERSON = 20;

// La forma de la carga. Cada grupo tiene un propósito:
const HEAVY_CONNECTION_PEOPLE = 40; // llenan la conexión pesada: 4 corren, 16 esperan, el resto se rechaza
const ORDINARY_CONNECTIONS = 24;
const JOB_PEOPLE = 20; // una pide 100 consultas largas, las otras 19 una
const HEAVY_JOB_REQUESTS = 100;
const PERSON_CONNECTIONS = 4; // una persona con 12 consultas pesadas en 4 conexiones
const PERSON_REQUESTS_PER_CONNECTION = 3;
const ORDINARY_PEOPLE = PEOPLE - HEAVY_CONNECTION_PEOPLE - JOB_PEOPLE - 1 /* Z */ - 1 /* W */;

const here = dirname(fileURLToPath(import.meta.url));
const APP_DIR = join(here, "..", "..");
const INSTANCE_FILE = join(APP_DIR, "e2e", "carga", "instance.ts");

let t: TestDatabase;
let db: Database;
let dir: string;
const children: Instance[] = [];

interface Instance {
  id: string;
  child: ChildProcess;
  pid: number;
  /** Termina cuando el proceso sale; nunca falla. */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stderr: () => string;
}

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL) {
    throw new Error("TEST_DATABASE_URL no está definida: la prueba de carga no se salta callada");
  }
  t = await createTestDatabase();
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-carga-"));
  await installLoadTables(db);
});

afterAll(async () => {
  // Por grupo de procesos, y siempre: si la prueba falló, las instancias no se quedan sueltas.
  for (const each of children) {
    try {
      process.kill(-each.pid, "SIGKILL");
    } catch {
      // Ya salió.
    }
  }
  await Promise.all(children.map((each) => each.exited));
  await t?.drop();
  await rm(dir, { recursive: true, force: true });
});

// ── Armar el mundo ─────────────────────────────────────────────────────────────────────

const boxKey = newBoxKey();

interface World {
  workspaceId: string;
  ownerId: string;
  connect: (name: string) => Promise<string>;
  people: (count: number) => Promise<string[]>;
}

async function world(): Promise<World> {
  // Cada prueba parte con todas las compuertas cerradas, y el vigilante juzga solo lo suyo.
  await db.execute(sql`update zz_load_gate set open = false`);
  await resetWatch(db);
  const workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const ownerId = uuidv7();
  await db.insert(user).values({ id: ownerId, name: "Dueña", email: `d-${ownerId}@ejemplo.test` });
  await db.insert(member).values({ workspaceId, userId: ownerId, role: OWNER_ROLE });
  const deps = buildDeps({
    db,
    filesDir: dir,
    boxKey,
    concurrency: POLICY,
    maxJobsPerPerson: JOBS_PER_PERSON,
  });
  const owner = { userId: ownerId, workspaceId, role: OWNER_ROLE } as Parameters<
    typeof createConnection
  >[1];
  return {
    workspaceId,
    ownerId,
    async connect(name) {
      const created = await createConnection(roomy(deps), owner, {
        workspaceId,
        name: `${name} ${uuidv7().slice(-6)}`,
        connectorId: "memory-inline",
        config: {
          host: SAMPLE_HOST,
          port: LOAD_SAMPLE_PORT,
          user: "lectora",
          password: SAMPLE_PASSWORD,
        },
      });
      return created.id;
    },
    async people(count) {
      const ids = Array.from({ length: count }, () => uuidv7());
      await db
        .insert(user)
        .values(ids.map((id) => ({ id, name: "Persona", email: `p-${id}@ejemplo.test` })));
      await db
        .insert(member)
        .values(ids.map((id) => ({ workspaceId, userId: id, role: "editor" })));
      return ids;
    },
  };
}

/**
 * P4 según el vigilante (`e2e/carga/vigilante.ts`): cero saltos, y el vigilante no estaba ciego (juzgó
 * tomas y entregas con alguien esperando). Donde la prueba arma un camino, pide además que se haya
 * recorrido: `active`, una toma de la activa de la señal delante de alguien; `byFewer`, un lugar
 * entregado por menos lugares de la persona y no por llegada.
 */
function expectP4(
  history: Awaited<ReturnType<typeof readWatch>>,
  label: string,
  walked: { active?: boolean; byFewer?: boolean } = {},
): void {
  const turns = judgeTurns(history);
  const seats = judgeSeats(history);
  console.info(
    `vigilante de P4 (${label}): tomas ${turns.claims}, con alguien esperando ${turns.withWaiting}, ` +
      `de la activa ${turns.active}, personas sin juzgar por algo a la vez ${turns.ambiguous}, ` +
      `sin foto ${turns.unjudged}; lugares ${seats.given}, con cola ${seats.withWaiting}, ` +
      `por menos lugares ${seats.byFewer}, sin foto ${seats.unjudged}, ` +
      `sin versión de la señal ${seats.unversioned}`,
  );
  // Primero el reloj: si retrocedió, ni un verde ni un salto valen (G se elige por el reloj).
  expect(
    [...turns.clockBack, ...seats.clockBack],
    `el reloj del servidor retrocedió durante la corrida (${label})`,
  ).toEqual([]);
  expect(seats.unversioned, `lugares entregados sin leer la señal (${label})`).toBe(0);
  // Con un salto, el mensaje lleva lo que vio el vigilante: un rojo que no se repite trae su historial.
  expect(
    turns.skips,
    [
      `turnos (${label})`,
      ...turns.skips.slice(0, 3).map((skip) => explainTurnSkip(history, skip)),
    ].join("\n"),
  ).toEqual([]);
  expect(seats.skips, `cola de la conexión (${label})`).toEqual([]);
  expect(turns.withWaiting, `tomas juzgadas con alguien esperando (${label})`).toBeGreaterThan(0);
  expect(seats.withWaiting, `lugares juzgados con cola (${label})`).toBeGreaterThan(0);
  if (walked.active === true) {
    expect(turns.active, `tomas de la activa delante de alguien (${label})`).toBeGreaterThan(0);
  }
  if (walked.byFewer === true) {
    expect(seats.byFewer, `lugares entregados por menos lugares (${label})`).toBeGreaterThan(0);
  }
}

interface PlanEntry {
  kind: "run" | "job" | "refresh";
  tag: string;
  userId: string;
  connectionId: string;
  gate?: GateName;
  repeat?: number;
  /** Desde la 2: pide cuando la prueba escribe `go<n>`, después de las de las fases anteriores. */
  phase?: number;
}

/** Reparte las entradas entre las instancias, de a una, y las deja en el plan. */
async function plan(workspaceId: string, entries: readonly PlanEntry[], instances: string[]) {
  const rows = entries.map((entry, index) => ({
    instance: instances[index % instances.length] as string,
    kind: entry.kind,
    tag: entry.tag,
    user_id: entry.userId,
    workspace_id: workspaceId,
    connection_id: entry.connectionId,
    gate: entry.gate ?? null,
    repeat: entry.repeat ?? 1,
    phase: entry.phase ?? 1,
  }));
  for (let from = 0; from < rows.length; from += 200) {
    const chunk = rows.slice(from, from + 200);
    await db.execute(sql`
      insert into zz_load_plan (instance, kind, tag, user_id, workspace_id, connection_id, gate, repeat, phase)
      select * from jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb) as x(
        instance text, kind text, tag text, user_id uuid, workspace_id uuid,
        connection_id uuid, gate text, repeat int, phase int)`);
  }
}

// ── Las instancias ─────────────────────────────────────────────────────────────────────

function launch(id: string): Instance {
  const child = spawn(process.execPath, ["--import", "tsx", INSTANCE_FILE], {
    cwd: APP_DIR,
    // Su propio grupo de procesos: se mata entero, también si la prueba falla.
    detached: true,
    stdio: ["pipe", "ignore", "pipe"],
    env: {
      ...process.env,
      LOAD_INSTANCE: id,
      LOAD_DATABASE_URL: t.url,
      LOAD_POOL_MAX: String(POOL_MAX),
      LOAD_FILES_DIR: dir,
      LOAD_BOX_KEY: boxKey,
      LOAD_POLICY: JSON.stringify(POLICY),
      LOAD_JOBS_PER_PERSON: String(JOBS_PER_PERSON),
    },
  });
  const pid = child.pid;
  if (pid === undefined) throw new Error("the instance did not start");
  let err = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    err = (err + chunk.toString()).slice(-4000);
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const made = { id, child, pid, exited, stderr: () => err };
  children.push(made);
  return made;
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const control = (key: string, value = "1") =>
  db.execute(sql`insert into zz_load_control (key, value) values (${key}, ${value})
                 on conflict (key) do update set value = excluded.value`);

/**
 * Mientras se espera un hecho, los topes se vigilan: si un pico pasa de lo prometido, la prueba falla
 * en seguida con eso a la vista, y no espera hasta su plazo a un hecho que ya no va a llegar.
 */
async function assertWithinLimits() {
  const over = await db.execute<{ what: string; peak: number }>(sql`
    select 'conexión ' || connection_id::text as what, peak from zz_peak_connection where peak > ${POLICY.maxConcurrent}
    union all
    select 'persona ' || user_id::text, peak from zz_peak_person where peak > ${POLICY.maxPerPerson ?? POLICY.maxConcurrent}`);
  if (over.rows.length > 0) {
    throw new Error(`un tope se pasó: ${JSON.stringify(over.rows.slice(0, 3))}`);
  }
}

async function until(
  fact: () => Promise<boolean>,
  signal: AbortSignal,
  what: string,
  watching: readonly Instance[] = [],
) {
  for (;;) {
    signal.throwIfAborted();
    for (const each of watching) {
      if (!isAlive(each.pid)) {
        throw new Error(`the instance ${each.id} died while waiting for ${what}: ${each.stderr()}`);
      }
    }
    await assertWithinLimits();
    if (await fact()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Adelanta el próximo intento de las consultas que volvieron a la cola sin lugar, para no esperarlo:
 * de a una, cada una en su propia sentencia. Así la transacción que escribe la consulta de una persona
 * recibe su número al tomar el candado de esa fila, y el vigilante la ordena bien contra cada toma
 * (`concurrent` en `vigilante.ts`). Con una sola sentencia para todas, su número salía de la primera
 * fila, y el vigilante no juzgaba a quienes tenían una fila más adelante.
 */
async function advanceRetries(): Promise<void> {
  const waiting = await db.execute<{ id: string }>(
    sql`select id from query_job where status = 'queued' and run_after > now()`,
  );
  for (const row of waiting.rows) {
    await db.execute(
      sql`update query_job set run_after = now() - interval '1 second'
          where id = ${row.id} and status = 'queued' and run_after > now()`,
    );
  }
}

/**
 * Ningún error que no sea un rechazo con su razón (`rate_limited`). Va antes de contar los rechazos:
 * si sale otro, el mensaje lleva lo que anotó la instancia (la cadena del error, con sus códigos y su
 * pila), y un rojo que no se repite trae su historial.
 */
async function expectOnlyRejections(tags: string): Promise<void> {
  const errors = await db.execute<{
    tag: string;
    code: string | null;
    reason: string | null;
    message: string | null;
    n: number;
  }>(
    sql`select tag, code, reason, min(message) as message, count(*)::int as n from zz_load_event
        where tag like ${tags} and outcome = 'error' group by tag, code, reason order by tag`,
  );
  for (const row of errors.rows) expect(row.code, JSON.stringify(row)).toBe("rate_limited");
}

const count = async (query: ReturnType<typeof sql>): Promise<number> =>
  Number((await db.execute<{ n: number }>(query)).rows[0]?.n ?? 0);

async function ready(started: readonly Instance[], signal: AbortSignal) {
  for (const each of started) {
    await until(
      async () =>
        (await count(
          sql`select count(*)::int as n from zz_load_control where key = ${`ready:${each.id}`}`,
        )) > 0,
      signal,
      `the instance ${each.id} to be ready`,
      [each],
    );
  }
}

/** Las conexiones de las instancias a la base, vistas desde el servidor. */
const poolConnections = () =>
  count(sql`select count(*)::int as n from pg_stat_activity
            where datname = current_database() and application_name like 'mixto-load-%'`);

// ── La prueba ──────────────────────────────────────────────────────────────────────────

describe("la carga de la talla grande", { timeout: 300_000 }, () => {
  it(`${PEOPLE} personas a la vez: cola con límite por persona y por conexión, la pesada no frena a las demás, nada tumba la app`, async ({
    signal,
  }) => {
    const w = await world();
    const heavy = await w.connect("pesada");
    const ordinary = await Promise.all(
      Array.from({ length: ORDINARY_CONNECTIONS }, (_, i) => w.connect(`común ${i}`)),
    );
    const personConnections = await Promise.all(
      Array.from({ length: PERSON_CONNECTIONS }, (_, i) => w.connect(`de una persona ${i}`)),
    );
    const jobConnection = await w.connect("de consultas largas");

    const all = await w.people(PEOPLE);
    expect(all).toHaveLength(PEOPLE);
    let cursor = 0;
    const take = (n: number) => {
      const slice = all.slice(cursor, cursor + n);
      cursor += n;
      return slice;
    };
    const heavyPeople = take(HEAVY_CONNECTION_PEOPLE);
    const jobPeople = take(JOB_PEOPLE);
    const [z] = take(1);
    const [bystander] = take(1);
    const ordinaryPeople = take(ORDINARY_PEOPLE);
    expect(cursor).toBe(PEOPLE);
    if (z === undefined || bystander === undefined || jobPeople[0] === undefined) throw new Error();
    const [heavyJobber, ...lightJobbers] = jobPeople;

    const entries: PlanEntry[] = [];
    // Una consulta pesada: 40 personas en una conexión que retiene a las que entran.
    for (const userId of heavyPeople) {
      entries.push({ kind: "run", tag: "heavy", userId, connectionId: heavy, gate: "heavy" });
    }
    // Las demás, repartidas en 24 conexiones comunes: no se retienen.
    ordinaryPeople.forEach((userId, i) => {
      entries.push({
        kind: "run",
        tag: "ordinary",
        userId,
        connectionId: ordinary[i % ORDINARY_CONNECTIONS] as string,
      });
    });
    // Una persona con 12 consultas pesadas, 3 en cada una de 4 conexiones.
    for (const connectionId of personConnections) {
      entries.push({
        kind: "run",
        tag: "z",
        userId: z,
        connectionId,
        gate: "person",
        repeat: PERSON_REQUESTS_PER_CONNECTION,
      });
    }
    // Y otra persona que pide en una de esas conexiones: tiene que entrar aunque la de arriba la use.
    entries.push({
      kind: "run",
      tag: "bystander",
      userId: bystander,
      connectionId: personConnections[0] as string,
    });
    // Consultas largas: una persona con 100, otras 19 con una.
    entries.push({
      kind: "job",
      tag: "heavy-job",
      userId: heavyJobber as string,
      connectionId: jobConnection,
      repeat: HEAVY_JOB_REQUESTS,
    });
    for (const userId of lightJobbers) {
      // Piden después de la persona con 100: llegaron detrás, y la cola las tiene que tomar igual.
      entries.push({
        kind: "job",
        tag: "light-job",
        userId,
        connectionId: jobConnection,
        phase: 2,
      });
    }

    const ids = Array.from({ length: INSTANCES }, (_, i) => `i${i}`);
    await plan(w.workspaceId, entries, ids);
    const started = ids.map(launch);
    await ready(started, signal);

    // Todas a la vez.
    for (const each of ids) await control(`go:${each}`);

    const events = (tag: string, outcome?: string) =>
      count(
        outcome === undefined
          ? sql`select count(*)::int as n from zz_load_event where tag = ${tag}`
          : sql`select count(*)::int as n from zz_load_event where tag = ${tag} and outcome = ${outcome}`,
      );
    const slotsOf = (connectionId: string, state: string) =>
      count(sql`select count(*)::int as n from query_slot
                where connection_id = ${connectionId} and state = ${state} and expires_at > now()`);

    // Los hechos que se esperan, con la consulta pesada todavía retenida:
    // 1. Las personas de las conexiones comunes terminan todas: la pesada no las frena.
    await until(
      async () => (await events("ordinary", "ok")) === ORDINARY_PEOPLE,
      signal,
      "the ordinary people to finish",
      started,
    );
    // 2. La conexión pesada llega a su tope: 4 corriendo, 16 en la cola, y el resto se rechazó.
    await until(
      async () =>
        (await slotsOf(heavy, "running")) === POLICY.maxConcurrent &&
        (await slotsOf(heavy, "waiting")) === POLICY.maxWaiting &&
        (await events("heavy", "error")) ===
          HEAVY_CONNECTION_PEOPLE - POLICY.maxConcurrent - POLICY.maxWaiting,
      signal,
      "the heavy connection to be full",
      started,
    );
    const connectionsWhenFull = await poolConnections();
    // 3. La persona de las 12 consultas tiene su tope corriendo y el resto en cola; y la otra
    //    persona, en una de sus conexiones, terminó.
    await until(
      async () =>
        (await count(sql`select count(*)::int as n from query_slot
                         where user_id = ${z} and state = 'running' and expires_at > now()`)) ===
          POLICY.maxPerPerson && (await events("bystander", "ok")) === 1,
      signal,
      "the heavy person to reach her limit and the bystander to finish",
      started,
    );
    // 4. La persona con 100 consultas largas ya pidió todas (acepta 20); recién entonces piden las
    //    otras 19, una cada una: llegan detrás de las 20.
    await until(
      async () => (await events("heavy-job")) === HEAVY_JOB_REQUESTS,
      signal,
      "the heavy person to request every long query",
      started,
    );
    for (const each of ids) await control(`go2:${each}`);
    await until(
      async () => (await events("light-job")) === lightJobbers.length,
      signal,
      "the other people to request their long query",
      started,
    );

    // Se abren las compuertas, y recién entonces trabaja la cola de consultas largas.
    await db.execute(sql`update zz_load_gate set open = true where name in ('heavy', 'person')`);
    for (const each of ids) await control(`work:${each}`);

    // Una consulta larga sin lugar vuelve a la cola y espera su próximo intento: se adelanta ese
    // reloj con SQL (como en `query-jobs.test.ts`), sin esperarlo (`advanceRetries`).
    const jobsOpen = () =>
      count(sql`select count(*)::int as n from query_job where status in ('queued', 'running')`);
    await until(
      async () => {
        await advanceRetries();
        return (
          (await jobsOpen()) === 0 &&
          (await events("heavy", "ok")) === POLICY.maxConcurrent + POLICY.maxWaiting &&
          (await events("z", "ok")) === PERSON_CONNECTIONS * PERSON_REQUESTS_PER_CONNECTION
        );
      },
      signal,
      "everything to finish",
      started,
    );

    // Se despide a las instancias, y se espera su salida: ninguna se cayó antes.
    for (const each of ids) await control(`stop:${each}`);
    const exits = await Promise.all(started.map((each) => each.exited));
    for (const [i, exit] of exits.entries()) {
      expect(exit, started[i]?.stderr()).toEqual({ code: 0, signal: null });
    }
    expect(started.some((each) => isAlive(each.pid))).toBe(false);

    // ── P1: nunca más de M de una conexión a la vez, en todas las instancias ──
    const peaks = await db.execute<{ connection_id: string; peak: number }>(
      sql`select connection_id, peak from zz_peak_connection`,
    );
    const byConnection = new Map(peaks.rows.map((row) => [row.connection_id, row.peak]));
    for (const [id, peak] of byConnection) {
      expect(peak, `la conexión ${id}`).toBeLessThanOrEqual(POLICY.maxConcurrent);
    }
    // Y la conexión pesada sí llegó a su tope: el vigilante no estaba ciego.
    expect(byConnection.get(heavy)).toBe(POLICY.maxConcurrent);

    // ── P2: nunca más de N de una persona, en todas sus conexiones ──
    const people = await db.execute<{ user_id: string; peak: number }>(
      sql`select user_id, peak from zz_peak_person`,
    );
    for (const row of people.rows) {
      expect(row.peak, `la persona ${row.user_id}`).toBeLessThanOrEqual(POLICY.maxPerPerson ?? 0);
    }
    expect(people.rows.find((row) => row.user_id === z)?.peak).toBe(POLICY.maxPerPerson);

    // ── P4: una persona no ocupa la conexión entera (tope 4: a lo más 3 de una persona) ──
    const pairs = await db.execute<{ connection_id: string; user_id: string; peak: number }>(
      sql`select connection_id, user_id, peak from zz_peak_pair`,
    );
    for (const row of pairs.rows) {
      expect(row.peak, `la persona ${row.user_id} en ${row.connection_id}`).toBeLessThanOrEqual(
        POLICY.maxConcurrent - 1,
      );
    }

    // ── P5: lo que no cupo se rechazó con su razón; nada salió con otro error ──
    await expectOnlyRejections("%");
    const rejected = await db.execute<{ tag: string; code: string; reason: string; n: number }>(
      sql`select tag, code, reason, count(*)::int as n from zz_load_event
          where outcome = 'error' group by tag, code, reason order by tag`,
    );
    expect(rejected.rows).toEqual([
      {
        tag: "heavy",
        code: "rate_limited",
        reason: "connection_busy",
        n: HEAVY_CONNECTION_PEOPLE - POLICY.maxConcurrent - POLICY.maxWaiting,
      },
      {
        tag: "heavy-job",
        code: "rate_limited",
        reason: "person_jobs_limit",
        n: HEAVY_JOB_REQUESTS - JOBS_PER_PERSON,
      },
    ]);
    expect(await events("heavy", "ok")).toBe(POLICY.maxConcurrent + POLICY.maxWaiting);
    expect(await events("heavy-job", "accepted")).toBe(JOBS_PER_PERSON);
    expect(await events("light-job", "accepted")).toBe(lightJobbers.length);

    // ── P4: la cola de consultas largas se toma por turnos entre personas, y la cola de cada
    //    conexión por menos lugares de la persona y llegada ──
    // La persona con 100 pidió primero (20 aceptadas) y las otras 19 después. El vigilante juzga cada
    // toma y cada lugar entregado contra el texto de P4 con el cambio del ADR 0118 (la activa de la
    // señal va primero), sin margen de puestos: ninguna toma pasó delante de una persona que esperaba
    // y llevaba más sin que se le tomara una, y ningún lugar pasó delante de quien iba antes en la
    // cola de su conexión.
    expectP4(await readWatch(db), "la carga grande");
    const jobsDone = await db.execute<{ status: string; n: number }>(
      sql`select status, count(*)::int as n from query_job group by status order by status`,
    );
    expect(jobsDone.rows).toEqual([
      { status: "succeeded", n: JOBS_PER_PERSON + lightJobbers.length },
    ]);

    // ── P6: la app no se cae ──
    const stats = await db.execute<{ instance: string; stats: Record<string, number> }>(
      sql`select instance, stats from zz_load_stat order by instance`,
    );
    expect(stats.rows).toHaveLength(INSTANCES);
    let contended = 0;
    for (const row of stats.rows) {
      expect(row.stats.unhandled, `la instancia ${row.instance}`).toBe(0);
      contended += Number(row.stats.contended ?? 0);
    }
    // Cuántas veces el reparto esperó un candado más que su tramo: no es un error, se mide.
    console.info(`carga: ${PEOPLE} personas, candados esperados de más: ${contended}`);
    // Con las personas esperando, las conexiones a la base no pasaron de los pools de las instancias.
    expect(connectionsWhenFull).toBeLessThanOrEqual(INSTANCES * POOL_MAX);
    expect(connectionsWhenFull).toBeGreaterThan(0);

    // Al final no queda un lugar ni un turno vigente: todo se soltó.
    expect(
      await count(sql`select count(*)::int as n from query_slot where expires_at > now()`),
    ).toBe(0);
  });

  it(`${PEOPLE} personas sobre una sola conexión: lo que no cabe se rechaza con su razón, y un candado esperado de más nunca llega como otro error`, async ({
    signal,
  }) => {
    const w = await world();
    const hot = await w.connect("de todas");
    const people = await w.people(PEOPLE);
    await plan(
      w.workspaceId,
      people.map((userId) => ({
        kind: "run" as const,
        tag: "hot",
        userId,
        connectionId: hot,
        gate: "heavy" as const,
      })),
      ["h0", "h1", "h2"],
    );
    const started = ["h0", "h1", "h2"].map(launch);
    await ready(started, signal);
    for (const each of started) await control(`go:${each.id}`);

    const events = (outcome: string) =>
      count(sql`select count(*)::int as n from zz_load_event
                where tag = 'hot' and outcome = ${outcome}`);
    const rejectedWhenFull = PEOPLE - POLICY.maxConcurrent - POLICY.maxWaiting;
    await until(
      async () =>
        (await count(sql`select count(*)::int as n from query_slot
                         where connection_id = ${hot} and state = 'running' and expires_at > now()`)) ===
          POLICY.maxConcurrent && (await events("error")) === rejectedWhenFull,
      signal,
      "the connection to be full and the rest to be turned away",
      started,
    );
    await db.execute(sql`update zz_load_gate set open = true where name = 'heavy'`);
    await until(
      async () => (await events("ok")) === POLICY.maxConcurrent + POLICY.maxWaiting,
      signal,
      "the queue to drain",
      started,
    );
    for (const each of started) await control(`stop:${each.id}`);
    const exits = await Promise.all(started.map((each) => each.exited));
    for (const [i, exit] of exits.entries()) {
      expect(exit, started[i]?.stderr()).toEqual({ code: 0, signal: null });
    }

    await expectOnlyRejections("hot");
    const errors = await db.execute<{ code: string; reason: string; n: number }>(
      sql`select code, reason, count(*)::int as n from zz_load_event
          where tag = 'hot' and outcome = 'error' group by code, reason`,
    );
    // Todos los que no cupieron: un solo error, con su razón. Ninguno `internal` ni `unavailable`.
    expect(errors.rows).toEqual([
      { code: "rate_limited", reason: "connection_busy", n: rejectedWhenFull },
    ]);
    const peak = await count(
      sql`select peak::int as n from zz_peak_connection where connection_id = ${hot}`,
    );
    expect(peak).toBe(POLICY.maxConcurrent);
    const stats = await db.execute<{ stats: Record<string, number> }>(
      sql`select stats from zz_load_stat where instance in ('h0', 'h1', 'h2')`,
    );
    let contended = 0;
    for (const row of stats.rows) {
      expect(row.stats.unhandled).toBe(0);
      contended += Number(row.stats.contended ?? 0);
    }
    console.info(
      `carga: ${PEOPLE} personas sobre una conexión, candados esperados de más: ${contended}`,
    );
  });

  it("la señal convive con la cola directa, las consultas largas y los refrescos de las mismas personas y conexiones, y P4 se cumple", async ({
    signal,
  }) => {
    const MIX_PEOPLE = 60;
    const MIX_CONNECTIONS = 6;
    const w = await world();
    const connections = await Promise.all(
      Array.from({ length: MIX_CONNECTIONS }, (_, i) => w.connect(`de la mezcla ${i}`)),
    );
    const people = await w.people(MIX_PEOPLE);
    const entries: PlanEntry[] = [];
    people.forEach((userId, i) => {
      const at = (offset: number) => connections[(i + offset) % MIX_CONNECTIONS] as string;
      // Cada persona hace las tres cosas, y en conexiones que comparten con las demás: una consulta
      // que espera su lugar (retenida en la fuente, para que haya cola), una consulta larga y el
      // refresco de lo vencido de otra conexión.
      entries.push({ kind: "run", tag: "mix-run", userId, connectionId: at(0), gate: "heavy" });
      entries.push({ kind: "job", tag: "mix-job", userId, connectionId: at(1) });
      entries.push({ kind: "refresh", tag: "mix-refresh", userId, connectionId: at(2) });
    });
    const ids = ["m0", "m1", "m2"];
    await plan(w.workspaceId, entries, ids);
    const started = ids.map(launch);
    await ready(started, signal);
    for (const each of ids) await control(`go:${each}`);
    // Las que se piden terminan de pedirse con la conexión cargada.
    const asked = (tag: string) =>
      count(sql`select count(*)::int as n from zz_load_event where tag = ${tag}`);
    await until(
      async () =>
        (await asked("mix-job")) === MIX_PEOPLE &&
        (await asked("mix-refresh")) === MIX_PEOPLE &&
        // Las consultas retenidas: las que caben corren o esperan, el resto se rechazó.
        (await asked("mix-run")) >= MIX_PEOPLE - MIX_CONNECTIONS * (POLICY.maxWaiting ?? 0),
      signal,
      "everything to be requested",
      started,
    );
    // Se suelta la fuente y trabaja la cola: cada llamada de tareas renueva los turnos de todas las
    // pendientes, a la vez que lo demás sigue pidiendo y soltando lugares.
    await db.execute(sql`update zz_load_gate set open = true where name = 'heavy'`);
    for (const each of ids) await control(`work:${each}`);
    const jobsOpen = () =>
      count(sql`select count(*)::int as n from query_job where status in ('queued', 'running')`);
    await until(
      async () => {
        await advanceRetries();
        return (await jobsOpen()) === 0 && (await asked("mix-run")) === MIX_PEOPLE;
      },
      signal,
      "everything to finish",
      started,
    );
    for (const each of ids) await control(`stop:${each}`);
    const exits = await Promise.all(started.map((each) => each.exited));
    for (const [i, exit] of exits.entries()) {
      expect(exit, started[i]?.stderr()).toEqual({ code: 0, signal: null });
    }
    // Ningún error que no sea de los de la promesa: ni 40P01, ni un candado esperado de más, ni un
    // `internal`. Lo que no cupo (la cola llena, el tope de la persona) se rechazó con su razón.
    const errors = await db.execute<{
      tag: string;
      code: string;
      reason: string | null;
      message: string | null;
      n: number;
    }>(
      // El mensaje va en la cuenta: si sale algo que no es `rate_limited`, se ve qué fue.
      sql`select tag, code, reason, min(message) as message, count(*)::int as n from zz_load_event
          where tag like 'mix-%' and outcome = 'error' group by tag, code, reason`,
    );
    for (const row of errors.rows) {
      expect(row.code, JSON.stringify(row)).toBe("rate_limited");
      expect(["connection_busy", "person_busy", "person_jobs_limit"]).toContain(row.reason);
    }
    // Todas las consultas largas y todos los refrescos que se aceptaron terminaron: ninguna quedó
    // sin correr para siempre, y no quedó ningún lugar retenido de nadie.
    const jobs = await db.execute<{ status: string; n: number }>(
      sql`select status, count(*)::int as n from query_job
          where workspace_id = ${w.workspaceId} group by status`,
    );
    expect(jobs.rows.every((row) => row.status === "succeeded")).toBe(true);
    expect(
      await count(sql`select count(*)::int as n from query_slot where expires_at > now()`),
    ).toBe(0);
    const stats = await db.execute<{ stats: Record<string, number> }>(
      sql`select stats from zz_load_stat where instance in ('m0', 'm1', 'm2')`,
    );
    let contended = 0;
    for (const row of stats.rows) {
      expect(row.stats.unhandled).toBe(0);
      contended += Number(row.stats.contended ?? 0);
    }
    console.info(
      `carga: ${MIX_PEOPLE} personas con cola directa, consultas largas y refrescos, candados esperados de más: ${contended}`,
    );
    // P4 también aquí, con la señal escrita a la vez por quien corre y por quien pide.
    expectP4(await readWatch(db), "la mezcla");
  });

  it("una conexión llena de consultas largas y una persona con varios lugares en una conexión llena: la activa va primero, el lugar va a quien tiene menos, y P4 se cumple", async ({
    signal,
  }) => {
    // Los dos caminos que la carga de arriba no recorre (ADR 0118, segunda ronda): una toma de la
    // activa de la señal delante de quien va antes por turnos, y un lugar de la cola directa para quien
    // tiene menos lugares ahí aunque llegó después. Cada uno se arma con las compuertas, en fases.
    const WORKERS = INSTANCES * WORKERS_PER_INSTANCE;
    const X_CAP = 2;
    const w = await world();
    const [l, x, y, held] = await Promise.all(
      [
        "de la cola por lugares",
        "llena de consultas largas",
        "de la activa",
        "de las retenidas",
      ].map((name) => w.connect(name)),
    );
    if (l === undefined || x === undefined || y === undefined || held === undefined) {
      throw new Error("faltan conexiones");
    }
    // X se llena con dos; en la de las retenidas caben justo las demás corredoras.
    await db.update(connection).set({ queryMaxConcurrent: X_CAP }).where(eq(connection.id, x));
    await db
      .update(connection)
      .set({ queryMaxConcurrent: WORKERS - X_CAP })
      .where(eq(connection.id, held));
    const [a, b, c, d, p, q, ...holders] = await w.people(6 + WORKERS);
    if (
      a === undefined ||
      b === undefined ||
      c === undefined ||
      d === undefined ||
      p === undefined ||
      q === undefined ||
      holders.length !== WORKERS
    ) {
      throw new Error("faltan personas");
    }
    const entries: PlanEntry[] = [
      // Fase 1. Q tiene una toma: desde ahí, P (que no tuvo ninguna) va antes que Q por turnos. L se
      // llena: A con dos, B con una que se suelta primero y D con una.
      { kind: "job", tag: "full-q1", userId: q, connectionId: y },
      { kind: "run", tag: "full-a", userId: a, connectionId: l, gate: "hold", repeat: 2 },
      { kind: "run", tag: "full-b", userId: b, connectionId: l, gate: "free" },
      { kind: "run", tag: "full-d", userId: d, connectionId: l, gate: "hold" },
      // Fase 2. Una retenida por corredora: dos llenan X y las demás, la de las retenidas (una se
      // suelta sola, para dejar libre una sola llamada). A pide una tercera en L y espera.
      ...holders.map(
        (userId, i): PlanEntry => ({
          kind: "job",
          tag: "full-hold",
          userId,
          connectionId: i < X_CAP ? x : held,
          gate: i === X_CAP ? "one" : "hold",
          phase: 2,
        }),
      ),
      { kind: "run", tag: "full-a3", userId: a, connectionId: l, gate: "hold", phase: 2 },
      // Fase 3. P pide en X (llena) y Q en Y (con lugar): la activa es la de Q. C, sin ningún lugar en
      // L, llega a su cola después de la tercera de A.
      { kind: "job", tag: "full-p1", userId: p, connectionId: x, phase: 3 },
      { kind: "job", tag: "full-q2", userId: q, connectionId: y, phase: 3 },
      { kind: "run", tag: "full-c", userId: c, connectionId: l, gate: "hold", phase: 3 },
    ];
    const ids = ["f0", "f1", "f2"];
    await plan(w.workspaceId, entries, ids);
    const started = ids.map(launch);
    await ready(started, signal);

    const events = (tag: string, outcome: string) =>
      count(
        sql`select count(*)::int as n from zz_load_event where tag = ${tag} and outcome = ${outcome}`,
      );
    const slotsOf = (connectionId: string, state: string) =>
      count(sql`select count(*)::int as n from query_slot
                where connection_id = ${connectionId} and state = ${state} and expires_at > now()`);
    const jobsOf = (userId: string, status: string) =>
      count(sql`select count(*)::int as n from query_job
                where user_id = ${userId} and status = ${status}`);
    const gate = (name: string) =>
      db.execute(sql`update zz_load_gate set open = true where name = ${name}`);

    // Fase 1: L llena y Q con su toma.
    for (const each of ids) await control(`go:${each}`);
    await until(
      async () =>
        (await slotsOf(l, "running")) === POLICY.maxConcurrent &&
        (await events("full-q1", "accepted")) === 1,
      signal,
      "L to be full and Q1 to be requested",
      started,
    );
    for (const each of ids) await control(`work:${each}`);
    await until(async () => (await jobsOf(q, "succeeded")) === 1, signal, "Q1 to finish", started);

    // Fase 2: todas las corredoras ocupadas, cada una con su lugar, y A esperando en L.
    for (const each of ids) await control(`go2:${each}`);
    await until(
      async () =>
        (await count(sql`select count(*)::int as n from query_slot s
                         join query_job j on j.id = s.id
                         where j.status = 'running' and s.state = 'running'
                           and s.expires_at > now()`)) === WORKERS &&
        (await slotsOf(l, "waiting")) === 1,
      signal,
      "every worker to be busy and A to wait in L",
      started,
    );

    // Fase 3: P1 y Q2 aceptadas, y C esperando en L detrás de A.
    for (const each of ids) await control(`go3:${each}`);
    await until(
      async () =>
        (await events("full-p1", "accepted")) === 1 &&
        (await events("full-q2", "accepted")) === 1 &&
        (await slotsOf(l, "waiting")) === 2,
      signal,
      "P1 and Q2 to be requested and C to wait in L",
      started,
    );

    // Se suelta la de B: el lugar de L va a quien tiene menos lugares ahí (C), no a la que llegó antes
    // (la tercera de A). Con lo uno o lo otro, L vuelve a quedar llena con una esperando.
    await gate("free");
    await until(
      async () =>
        (await events("full-b", "ok")) === 1 &&
        (await slotsOf(l, "running")) === POLICY.maxConcurrent &&
        (await slotsOf(l, "waiting")) === 1,
      signal,
      "L to be full again with one waiting",
      started,
    );

    // Se suelta una retenida: la única llamada libre toma a la activa (Q2) delante de P1, que va antes
    // por turnos pero no tiene lugar en X.
    await gate("one");
    await until(async () => (await jobsOf(q, "succeeded")) === 2, signal, "Q2 to finish", started);

    // Y se suelta todo.
    await gate("hold");
    const jobsOpen = () =>
      count(sql`select count(*)::int as n from query_job
                where workspace_id = ${w.workspaceId} and status in ('queued', 'running')`);
    const runs = entries
      .filter((entry) => entry.kind === "run")
      .reduce((sum, entry) => sum + (entry.repeat ?? 1), 0);
    await until(
      async () => {
        await advanceRetries();
        return (
          (await jobsOpen()) === 0 &&
          (await count(sql`select count(*)::int as n from zz_load_event
                           where tag like 'full-%' and outcome = 'ok'`)) === runs
        );
      },
      signal,
      "everything to finish",
      started,
    );
    for (const each of ids) await control(`stop:${each}`);
    const exits = await Promise.all(started.map((each) => each.exited));
    for (const [i, exit] of exits.entries()) {
      expect(exit, started[i]?.stderr()).toEqual({ code: 0, signal: null });
    }
    // Aquí todo cabe: ni un rechazo, y todas las consultas largas terminaron sin dejar lugares.
    const errors = await db.execute<{ tag: string; code: string | null; message: string | null }>(
      sql`select tag, code, message from zz_load_event where tag like 'full-%' and outcome = 'error'`,
    );
    expect(errors.rows).toEqual([]);
    const jobs = await db.execute<{ status: string; n: number }>(
      sql`select status, count(*)::int as n from query_job
          where workspace_id = ${w.workspaceId} group by status`,
    );
    expect(jobs.rows).toEqual([{ status: "succeeded", n: 3 + WORKERS }]);
    expect(
      await count(sql`select count(*)::int as n from query_slot where expires_at > now()`),
    ).toBe(0);
    const stats = await db.execute<{ stats: Record<string, number> }>(
      sql`select stats from zz_load_stat where instance in ('f0', 'f1', 'f2')`,
    );
    for (const row of stats.rows) expect(row.stats.unhandled).toBe(0);
    expectP4(await readWatch(db), "una conexión llena", { active: true, byFewer: true });
  });

  it("un proceso que muere (kill -9) con lugares tomados no los deja para siempre", async ({
    signal,
  }) => {
    const w = await world();
    const k = await w.connect("del proceso que muere");
    const [a, b, c, d, e, f, other] = await w.people(7);
    const doomed = launch("d0");
    await plan(
      w.workspaceId,
      [a, b, c, d, e, f].map((userId) => ({
        kind: "run" as const,
        tag: "doomed",
        userId: userId as string,
        connectionId: k,
        gate: "kill" as const,
      })),
      ["d0"],
    );
    await ready([doomed], signal);
    await control("go:d0");
    const rowsOf = (state: string) =>
      count(sql`select count(*)::int as n from query_slot
                where connection_id = ${k} and state = ${state} and expires_at > now()`);
    await until(
      async () =>
        (await rowsOf("running")) === POLICY.maxConcurrent && (await rowsOf("waiting")) === 2,
      signal,
      "the connection to be full",
      [doomed],
    );

    // Muere de golpe, con sus lugares tomados y sin soltar nada.
    process.kill(-doomed.pid, "SIGKILL");
    expect(await doomed.exited).toEqual({ code: null, signal: "SIGKILL" });
    expect(isAlive(doomed.pid)).toBe(false);
    // Sus lugares siguen ahí: nadie los soltó. Vencen solos (se adelanta el reloj con SQL).
    expect(await rowsOf("running")).toBe(POLICY.maxConcurrent);
    await db.execute(
      sql`update query_slot set expires_at = now() - interval '1 second' where connection_id = ${k}`,
    );

    // Otra instancia pide en esa conexión y entra: los lugares del muerto no la ocupan.
    await plan(
      w.workspaceId,
      [{ kind: "run", tag: "after", userId: other as string, connectionId: k }],
      ["d1"],
    );
    const next = launch("d1");
    await ready([next], signal);
    await control("go:d1");
    await until(
      async () =>
        (await count(
          sql`select count(*)::int as n from zz_load_event where tag = 'after' and outcome = 'ok'`,
        )) === 1,
      signal,
      "the new request to finish",
      [next],
    );
    await control("stop:d1");
    expect(await next.exited).toEqual({ code: 0, signal: null });
    // El vigilante no vio nunca más de 4 vigentes a la vez, y al final no queda nada vigente.
    const peak = await count(
      sql`select peak::int as n from zz_peak_connection where connection_id = ${k}`,
    );
    expect(peak).toBeLessThanOrEqual(POLICY.maxConcurrent);
    expect(
      await count(
        sql`select count(*)::int as n from query_slot where connection_id = ${k} and expires_at > now()`,
      ),
    ).toBe(0);
  });
});
