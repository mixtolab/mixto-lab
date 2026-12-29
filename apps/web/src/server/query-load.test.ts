/**
 * The load test of the queue and the caps (task 24 of F1, ADR 0114), with real processes and the
 * real database. It runs by itself with `pnpm test`, in each version, and does not measure time: it
 * asserts on what happened (peaks of slots taken, who finished, with what error), not on how long it
 * took.
 *
 * Three Node processes (instances, `e2e/carga/instance.ts`) with their own pool and the real engine
 * serve the people of the large size (`SIZE_TARGETS.large.concurrentUsers`, read from
 * `size-targets.ts`) at once. A "heavy" query is held in the source until the test opens its gate,
 * after seeing the fact it waits for (for example, the heavy connection with its four slots taken).
 * The test deadlines are guards against a hang, not measures.
 *
 * If Postgres is missing, the test fails: it is not skipped silently. The people, sources and values
 * are made up.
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

// ── What is promised, with the product numbers ─────────────────────────────────────────

/** The concurrent people of the large size: from `size-targets.ts`, never written here. */
const PEOPLE = SIZE_TARGETS.large.concurrentUsers;
const INSTANCES = 3;
const POOL_MAX = 6;

/** The installation's factory policy (`QUERY_MAX_CONCURRENT` and the others), in milliseconds. */
const POLICY: SlotPolicy = {
  maxConcurrent: 4,
  maxWaiting: 16,
  // More than any wait of the test: what does not fit is rejected for the full queue, not for the
  // clock.
  maxWaitMs: 15 * 60_000,
  maxPerPerson: 6,
  maxWaitingPerPerson: 8,
};
const JOBS_PER_PERSON = 20;

// The shape of the load. Each group has a purpose:
const HEAVY_CONNECTION_PEOPLE = 40; // they fill the heavy connection: 4 run, 16 wait, the rest is rejected
const ORDINARY_CONNECTIONS = 24;
const JOB_PEOPLE = 20; // one asks for 100 long queries, the other 19 one
const HEAVY_JOB_REQUESTS = 100;
const PERSON_CONNECTIONS = 4; // one person with 12 heavy queries on 4 connections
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
  /** Ends when the process exits; never fails. */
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
  // By process group, and always: if the test failed, the instances are not left loose.
  for (const each of children) {
    try {
      process.kill(-each.pid, "SIGKILL");
    } catch {
      // It already exited.
    }
  }
  await Promise.all(children.map((each) => each.exited));
  await t?.drop();
  await rm(dir, { recursive: true, force: true });
});

// ── Building the world ─────────────────────────────────────────────────────────────────

const boxKey = newBoxKey();

interface World {
  workspaceId: string;
  ownerId: string;
  connect: (name: string) => Promise<string>;
  people: (count: number) => Promise<string[]>;
}

async function world(): Promise<World> {
  // Each test starts with all gates closed, and the watcher judges only its own.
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
 * P4 according to the watcher (`e2e/carga/vigilante.ts`): zero skips, and the watcher was not blind
 * (it judged takes and deliveries with someone waiting). Where the test builds a path, it also asks
 * that it was walked: `active`, a take of the signal's active one ahead of someone; `byFewer`, a slot
 * delivered by fewer slots of the person and not by arrival.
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
  // First the clock: if it went back, neither a green nor a skip counts (G is chosen by the clock).
  expect(
    [...turns.clockBack, ...seats.clockBack],
    `el reloj del servidor retrocedió durante la corrida (${label})`,
  ).toEqual([]);
  expect(seats.unversioned, `lugares entregados sin leer la señal (${label})`).toBe(0);
  // With a skip, the message carries what the watcher saw: a red that does not repeat brings its
  // history.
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
  /** From the 2nd: asks when the test writes `go<n>`, after those of the previous phases. */
  phase?: number;
}

/** Spreads the entries between the instances, one at a time, and leaves them in the plan. */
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

// ── The instances ──────────────────────────────────────────────────────────────────────

function launch(id: string): Instance {
  const child = spawn(process.execPath, ["--import", "tsx", INSTANCE_FILE], {
    cwd: APP_DIR,
    // Its own process group: it is killed whole, also if the test fails.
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
 * While a fact is waited for, the caps are watched: if a peak passes what is promised, the test fails
 * at once with that in view, and does not wait until its deadline for a fact that is not going to
 * arrive.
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
 * Moves forward the next attempt of the queries that came back to the queue without a slot, so as not
 * to wait for it: one at a time, each in its own statement. That way the transaction that writes a
 * person's query receives its number on taking the lock of that row, and the watcher orders it well
 * against each take (`concurrent` in `vigilante.ts`). With a single statement for all, its number came
 * from the first row, and the watcher did not judge those who had a row further on.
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
 * No error that is not a rejection with its reason (`rate_limited`). It goes before counting the
 * rejections: if another comes out, the message carries what the instance noted (the error chain,
 * with its codes and its stack), and a red that does not repeat brings its history.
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

/** The instances' connections to the database, seen from the server. */
const poolConnections = () =>
  count(sql`select count(*)::int as n from pg_stat_activity
            where datname = current_database() and application_name like 'mixto-load-%'`);

// ── The test ───────────────────────────────────────────────────────────────────────────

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
    // A heavy query: 40 people on a connection that holds those that get in.
    for (const userId of heavyPeople) {
      entries.push({ kind: "run", tag: "heavy", userId, connectionId: heavy, gate: "heavy" });
    }
    // The others, spread over 24 common connections: they are not held.
    ordinaryPeople.forEach((userId, i) => {
      entries.push({
        kind: "run",
        tag: "ordinary",
        userId,
        connectionId: ordinary[i % ORDINARY_CONNECTIONS] as string,
      });
    });
    // One person with 12 heavy queries, 3 on each of 4 connections.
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
    // And another person who asks on one of those connections: they have to get in although the one
    // above uses it.
    entries.push({
      kind: "run",
      tag: "bystander",
      userId: bystander,
      connectionId: personConnections[0] as string,
    });
    // Long queries: one person with 100, another 19 with one.
    entries.push({
      kind: "job",
      tag: "heavy-job",
      userId: heavyJobber as string,
      connectionId: jobConnection,
      repeat: HEAVY_JOB_REQUESTS,
    });
    for (const userId of lightJobbers) {
      // They ask after the person with 100: they arrived behind, and the queue has to take them all
      // the same.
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

    // All at once.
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

    // The facts waited for, with the heavy query still held:
    // 1. The people of the common connections all finish: the heavy one does not stop them.
    await until(
      async () => (await events("ordinary", "ok")) === ORDINARY_PEOPLE,
      signal,
      "the ordinary people to finish",
      started,
    );
    // 2. The heavy connection reaches its cap: 4 running, 16 in the queue, and the rest was
    //    rejected.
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
    // 3. The person with the 12 queries has their cap running and the rest in the queue; and the
    //    other
    //    person, on one of their connections, finished.
    await until(
      async () =>
        (await count(sql`select count(*)::int as n from query_slot
                         where user_id = ${z} and state = 'running' and expires_at > now()`)) ===
          POLICY.maxPerPerson && (await events("bystander", "ok")) === 1,
      signal,
      "the heavy person to reach her limit and the bystander to finish",
      started,
    );
    // 4. The person with 100 long queries already asked for all (accepts 20); only then do the
    //    other 19 ask, one each: they arrive behind the 20.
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

    // The gates are opened, and only then does the long query queue work.
    await db.execute(sql`update zz_load_gate set open = true where name in ('heavy', 'person')`);
    for (const each of ids) await control(`work:${each}`);

    // A long query without a slot goes back to the queue and waits for its next attempt: that clock
    // is moved forward with SQL (as in `query-jobs.test.ts`), without waiting for it
    // (`advanceRetries`).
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

    // The instances are dismissed, and their exit is waited for: none fell earlier.
    for (const each of ids) await control(`stop:${each}`);
    const exits = await Promise.all(started.map((each) => each.exited));
    for (const [i, exit] of exits.entries()) {
      expect(exit, started[i]?.stderr()).toEqual({ code: 0, signal: null });
    }
    expect(started.some((each) => isAlive(each.pid))).toBe(false);

    // ── P1: never more than M of a connection at once, across all instances ──
    const peaks = await db.execute<{ connection_id: string; peak: number }>(
      sql`select connection_id, peak from zz_peak_connection`,
    );
    const byConnection = new Map(peaks.rows.map((row) => [row.connection_id, row.peak]));
    for (const [id, peak] of byConnection) {
      expect(peak, `la conexión ${id}`).toBeLessThanOrEqual(POLICY.maxConcurrent);
    }
    // And the heavy connection did reach its cap: the watcher was not blind.
    expect(byConnection.get(heavy)).toBe(POLICY.maxConcurrent);

    // ── P2: never more than N of a person, across all their connections ──
    const people = await db.execute<{ user_id: string; peak: number }>(
      sql`select user_id, peak from zz_peak_person`,
    );
    for (const row of people.rows) {
      expect(row.peak, `la persona ${row.user_id}`).toBeLessThanOrEqual(POLICY.maxPerPerson ?? 0);
    }
    expect(people.rows.find((row) => row.user_id === z)?.peak).toBe(POLICY.maxPerPerson);

    // ── P4: a person does not occupy the whole connection (cap 4: at most 3 of a person) ──
    const pairs = await db.execute<{ connection_id: string; user_id: string; peak: number }>(
      sql`select connection_id, user_id, peak from zz_peak_pair`,
    );
    for (const row of pairs.rows) {
      expect(row.peak, `la persona ${row.user_id} en ${row.connection_id}`).toBeLessThanOrEqual(
        POLICY.maxConcurrent - 1,
      );
    }

    // ── P5: what did not fit was rejected with its reason; nothing came out with another error ──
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

    // ── P4: the long query queue is taken by turns between people, and each
    //    connection's queue by fewest slots of the person and arrival ──
    // The person with 100 asked first (20 accepted) and the other 19 afterwards. The watcher judges
    // each take and each delivered slot against the text of P4 with the change of ADR 0118 (the
    // signal's active one goes first), without a margin of places: no take passed ahead of a person
    // who was waiting and had gone longer without one taken, and no slot passed ahead of whoever went
    // earlier in their connection's queue.
    expectP4(await readWatch(db), "la carga grande");
    const jobsDone = await db.execute<{ status: string; n: number }>(
      sql`select status, count(*)::int as n from query_job group by status order by status`,
    );
    expect(jobsDone.rows).toEqual([
      { status: "succeeded", n: JOBS_PER_PERSON + lightJobbers.length },
    ]);

    // ── P6: the app does not fall ──
    const stats = await db.execute<{ instance: string; stats: Record<string, number> }>(
      sql`select instance, stats from zz_load_stat order by instance`,
    );
    expect(stats.rows).toHaveLength(INSTANCES);
    let contended = 0;
    for (const row of stats.rows) {
      expect(row.stats.unhandled, `la instancia ${row.instance}`).toBe(0);
      contended += Number(row.stats.contended ?? 0);
    }
    // How many times the distribution waited for a lock longer than its stretch: it is not an
    // error, it is measured.
    console.info(`carga: ${PEOPLE} personas, candados esperados de más: ${contended}`);
    // With the people waiting, the connections to the database did not pass the instances' pools.
    expect(connectionsWhenFull).toBeLessThanOrEqual(INSTANCES * POOL_MAX);
    expect(connectionsWhenFull).toBeGreaterThan(0);

    // In the end not a current slot or turn is left: everything was released.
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
    // All those that did not fit: a single error, with its reason. None `internal` or
    // `unavailable`.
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
      // Each person does the three things, and on connections they share with the others: a query
      // that waits for its slot (held in the source, so there is a queue), a long query and the
      // refresh of the expired of another connection.
      entries.push({ kind: "run", tag: "mix-run", userId, connectionId: at(0), gate: "heavy" });
      entries.push({ kind: "job", tag: "mix-job", userId, connectionId: at(1) });
      entries.push({ kind: "refresh", tag: "mix-refresh", userId, connectionId: at(2) });
    });
    const ids = ["m0", "m1", "m2"];
    await plan(w.workspaceId, entries, ids);
    const started = ids.map(launch);
    await ready(started, signal);
    for (const each of ids) await control(`go:${each}`);
    // Those asked finish being asked with the connection loaded.
    const asked = (tag: string) =>
      count(sql`select count(*)::int as n from zz_load_event where tag = ${tag}`);
    await until(
      async () =>
        (await asked("mix-job")) === MIX_PEOPLE &&
        (await asked("mix-refresh")) === MIX_PEOPLE &&
        // The held queries: those that fit run or wait, the rest was rejected.
        (await asked("mix-run")) >= MIX_PEOPLE - MIX_CONNECTIONS * (POLICY.maxWaiting ?? 0),
      signal,
      "everything to be requested",
      started,
    );
    // The source is released and the queue works: each task call renews the turns of all the
    // pending ones, while the rest keeps asking and releasing slots.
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
    // No error that is not among those of the promise: no 40P01, no lock waited too long, no
    // `internal`. What did not fit (the full queue, the person's cap) was rejected with its reason.
    const errors = await db.execute<{
      tag: string;
      code: string;
      reason: string | null;
      message: string | null;
      n: number;
    }>(
      // The message goes in the count: if something that is not `rate_limited` comes out, what it
      // was is seen.
      sql`select tag, code, reason, min(message) as message, count(*)::int as n from zz_load_event
          where tag like 'mix-%' and outcome = 'error' group by tag, code, reason`,
    );
    for (const row of errors.rows) {
      expect(row.code, JSON.stringify(row)).toBe("rate_limited");
      expect(["connection_busy", "person_busy", "person_jobs_limit"]).toContain(row.reason);
    }
    // All the long queries and all the refreshes that were accepted finished: none was left without
    // running forever, and no held slot of anyone was left.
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
    // P4 also here, with the signal written at once by whoever runs and by whoever asks.
    expectP4(await readWatch(db), "la mezcla");
  });

  it("una conexión llena de consultas largas y una persona con varios lugares en una conexión llena: la activa va primero, el lugar va a quien tiene menos, y P4 se cumple", async ({
    signal,
  }) => {
    // The two paths the load above does not walk (ADR 0118, second round): a take of the signal's
    // active one ahead of whoever goes earlier by turns, and a slot of the direct queue for whoever has
    // fewer slots there although they arrived later. Each is built with the gates, in phases.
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
    // X fills with two; the one of the held ones fits exactly the other runners.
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
      // Phase 1. Q has a take: from there on, P (who had none) goes before Q by turns. L fills: A
      // with two, B with one that is released first and D with one.
      { kind: "job", tag: "full-q1", userId: q, connectionId: y },
      { kind: "run", tag: "full-a", userId: a, connectionId: l, gate: "hold", repeat: 2 },
      { kind: "run", tag: "full-b", userId: b, connectionId: l, gate: "free" },
      { kind: "run", tag: "full-d", userId: d, connectionId: l, gate: "hold" },
      // Phase 2. One held one per runner: two fill X and the others, that of the held ones (one is
      // released alone, to leave a single call free). A asks for a third one in L and waits.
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
      // Phase 3. P asks in X (full) and Q in Y (with room): the active one is Q's. C, without any slot
      // in L, arrives at its queue after A's third.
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

    // Phase 1: L full and Q with its take.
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

    // Phase 2: all runners occupied, each with its slot, and A waiting in L.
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

    // Phase 3: P1 and Q2 accepted, and C waiting in L behind A.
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

    // B's is released: L's slot goes to whoever has fewer slots there (C), not to the one that arrived
    // earlier (A's third). Either way, L is left full again with one waiting.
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

    // A held one is released: the only free call takes the active one (Q2) ahead of P1, who goes first
    // by turns but has no room in X.
    await gate("one");
    await until(async () => (await jobsOf(q, "succeeded")) === 2, signal, "Q2 to finish", started);

    // And everything is released.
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
    // Here everything fits: not one rejection, and all the long queries finished without leaving
    // slots.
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

    // Dies suddenly, with its slots taken and without releasing anything.
    process.kill(-doomed.pid, "SIGKILL");
    expect(await doomed.exited).toEqual({ code: null, signal: "SIGKILL" });
    expect(isAlive(doomed.pid)).toBe(false);
    // Its slots are still there: nobody released them. They expire by themselves (the clock is
    // moved forward with SQL).
    expect(await rowsOf("running")).toBe(POLICY.maxConcurrent);
    await db.execute(
      sql`update query_slot set expires_at = now() - interval '1 second' where connection_id = ${k}`,
    );

    // Another instance asks on that connection and gets in: the dead one's slots do not occupy it.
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
    // The watcher never saw more than 4 current at once, and in the end nothing current is left.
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
