/**
 * The per-workspace cap of the store's read pool (task 24 of F1, ADR 0114), against a real Postgres:
 * no workspace takes all the read connections of the instance, even if there are free slots. The
 * tests wait for facts (which server connection each role has, who received a connection), not
 * clocks.
 */
import { randomBytes } from "node:crypto";
import { createLogger } from "@mixto/core";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import { Client } from "pg";
import { parseIntoClientConfig } from "pg-connection-string";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  type AcquiredReaderClient,
  createReaderPool,
  type ReaderPool,
  type ReaderPoolOptions,
} from "./reader-pool";

const silent = createLogger({ sink: () => {} });
let test: TestDatabase;
const roles = new Set<string>();
const passwords = new Map<string, string>();
const pools: ReaderPool[] = [];

const asOwner = (text: string, values: unknown[] = []) => test.db.$client.query(text, values);

/**
 * Several roles, one at a time: the database does not let two be created at once ("tuple concurrently
 * updated").
 */
async function newRoles(count: 3): Promise<[string, string, string]>;
async function newRoles(count: 4): Promise<[string, string, string, string]>;
async function newRoles(count: 5): Promise<[string, string, string, string, string]>;
async function newRoles(count: number): Promise<string[]> {
  const created: string[] = [];
  for (let i = 0; i < count; i++) created.push(await newRole());
  return created;
}

async function newRole(): Promise<string> {
  const role = `mixto_reader_espacio_${randomBytes(6).toString("hex")}`;
  const password = randomBytes(16).toString("hex");
  roles.add(role);
  const database = String((await asOwner("select current_database() as name")).rows[0]?.name);
  await asOwner(
    `create role "${role}" login password '${password}'; grant connect on database "${database}" to "${role}"`,
  );
  passwords.set(role, password);
  return role;
}

function newPool(options: Partial<ReaderPoolOptions> & { maxConnections: number }): ReaderPool {
  const pool = createReaderPool({
    baseConfig: parseIntoClientConfig(test.url),
    passwordOf: (role) => passwords.get(role) ?? "",
    connectTimeoutMs: 20_000,
    applicationName: "mixto-materialization-reader",
    logger: silent,
    ...options,
  });
  pools.push(pool);
  return pool;
}

async function connectionsOf(names: readonly string[]): Promise<number> {
  const result = await asOwner(
    `select count(*)::int as n from pg_stat_activity
     where datname = current_database() and usename = any($1::text[])`,
    [names],
  );
  return Number(result.rows[0]?.n ?? 0);
}

const pidOf = (held: AcquiredReaderClient): unknown => Reflect.get(held.client, "processID");

/** When the promise ends, it notes it: that way it is looked at without awaiting it. */
function watch<T>(promise: Promise<T>) {
  const state: { done: boolean; value?: T; error?: unknown } = { done: false };
  promise.then(
    (value) => {
      state.done = true;
      state.value = value;
    },
    (error: unknown) => {
      state.done = true;
      state.error = error;
    },
  );
  return state;
}

/** Waits for a fact of the test, until the test deadline runs out. */
async function until(fact: () => boolean | Promise<boolean>, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    if (await fact()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

beforeAll(async () => {
  test = await createTestDatabase();
});
/**
 * Each test closes its pool: the idle connections of one do not count against the reservation of the next.
 */
afterEach(async () => {
  await Promise.all(pools.splice(0).map((each) => each.close()));
});
afterAll(async () => {
  await test.drop();
  const client = new Client({ connectionString: testDatabaseAdminUrl() });
  await client.connect();
  try {
    for (const role of roles) await client.query(`drop role if exists "${role}"`);
  } finally {
    await client.end();
  }
});

describe("el tope por espacio", () => {
  it("un espacio que llegó a su tope espera aunque haya lugares libres, y otro espacio entra sin esperar", async ({
    signal,
  }) => {
    const pool = newPool({ maxConnections: 4, maxPerSpace: 2 });
    const [a1, a2, a3, b1] = await newRoles(4);
    const first = await pool.acquire(a1, signal, "A");
    const second = await pool.acquire(a2, signal, "A");
    // There are two free slots left in the pool, but workspace A already has its two.
    const third = watch(pool.acquire(a3, signal, "A"));
    // Another workspace gets in right away: A's request did not keep the slots.
    const other = await pool.acquire(b1, signal, "B");
    expect(third.done).toBe(false);
    expect(await connectionsOf([a1, a2, a3])).toBe(2);
    // On releasing one of A's, A's request receives its own.
    first.release();
    await until(() => third.done, signal);
    expect(third.error).toBeUndefined();
    expect(await connectionsOf([a1, a2, a3])).toBeLessThanOrEqual(2);
    second.release();
    other.release();
    third.value?.release();
  });

  it("no pasa de su tope entre muchos pedidos del mismo espacio", async ({ signal }) => {
    // Three slots for a cap of two: the third is left for another workspace, or to be seen as
    // extra.
    const pool = newPool({ maxConnections: 3, maxPerSpace: 2 });
    const spaceRoles = await newRoles(3);
    const otherRole = await newRole();
    let entered = 0;
    let active = 0;
    let peak = 0;
    let served = false;
    const requests = Array.from({ length: 24 }, async (_, i) => {
      const held = await pool.acquire(spaceRoles[i % 3] as string, signal, "A");
      entered += 1;
      const turn = entered;
      active += 1;
      peak = Math.max(peak, active);
      try {
        await held.client.query("select 1");
        // The server sees the same as the pool's account.
        expect(await connectionsOf(spaceRoles)).toBeLessThanOrEqual(2 + 1);
        // The first two do not release until both are inside and the other workspace served. That
        // way they surely come together, however long each connection takes to open. And if the
        // workspace were given a third, the other would have no slot until it gets in and releases.
        if (turn <= 2) await until(() => entered >= 2 && served, signal);
      } finally {
        active -= 1;
        held.release();
      }
    });
    // Requested after the 24: the pool already handed out what was due to the workspace. The other
    // returns its slot right away, so it stays free for the rest of the run: a cap that breaks
    // later is also seen.
    const other = pool.acquire(otherRole, signal, "B").then(async (held) => {
      held.release();
      await pool.evictRole(otherRole);
      served = true;
    });
    await Promise.all([...requests, other]);
    expect(peak).toBe(2);
  });

  it("no desaloja la conexión en reposo de otro espacio para darle una a quien ya está en su tope", async ({
    signal,
  }) => {
    const pool = newPool({ maxConnections: 3, maxPerSpace: 2 });
    const [a1, a2, a3, b1] = await newRoles(4);
    const idleB = await pool.acquire(b1, signal, "B");
    const pidB = pidOf(idleB);
    idleB.release();
    const first = await pool.acquire(a1, signal, "A");
    const second = await pool.acquire(a2, signal, "A");
    // The pool is full (two of A and one idle of B). A asks for a third: without a per-workspace
    // cap, it would take B's; with it, it waits.
    const third = watch(pool.acquire(a3, signal, "A"));
    // The fact: B's is still the same server connection, and it is reused.
    const again = await pool.acquire(b1, signal, "B");
    expect(pidOf(again)).toBe(pidB);
    expect(third.done).toBe(false);
    again.release();
    first.release();
    await until(() => third.done, signal);
    second.release();
    third.value?.release();
  });

  it("al soltarse una conexión, no se le da a quien espera por un espacio en su tope", async ({
    signal,
  }) => {
    const pool = newPool({ maxConnections: 2, maxPerSpace: 1 });
    const [a1, a2, b1] = await newRoles(3);
    const heldA = await pool.acquire(a1, signal, "A");
    const heldB = await pool.acquire(b1, signal, "B");
    // A asks for another: the pool is full and A is at its cap.
    const waitingA = watch(pool.acquire(a2, signal, "A"));
    const pidB = pidOf(heldB);
    heldB.release();
    // B's connection did not pass to A's request: it stayed idle, and B reuses it (the same server
    // process). Had it been given to A, it would have been closed.
    const again = await pool.acquire(b1, signal, "B");
    expect(pidOf(again)).toBe(pidB);
    expect(waitingA.done).toBe(false);
    again.release();
    heldA.release();
    await until(() => waitingA.done, signal);
    expect(waitingA.error).toBeUndefined();
    waitingA.value?.release();
  });

  it("quien espera por un espacio que no llegó a su tope pasa delante de uno que sí llegó", async ({
    signal,
  }) => {
    const pool = newPool({ maxConnections: 3, maxPerSpace: 2 });
    const [a1, a2, a3, b1, b2] = await newRoles(5);
    const heldA1 = await pool.acquire(a1, signal, "A");
    const heldA2 = await pool.acquire(a2, signal, "A");
    const heldB = await pool.acquire(b1, signal, "B");
    const waitingA = watch(pool.acquire(a3, signal, "A"));
    const waitingB = watch(pool.acquire(b2, signal, "B"));
    // B's comes out: A's request arrived first, but A is at its cap. It is B's turn.
    heldB.release();
    await until(() => waitingB.done, signal);
    expect(waitingB.error).toBeUndefined();
    expect(waitingA.done).toBe(false);
    heldA1.release();
    await until(() => waitingA.done, signal);
    heldA2.release();
    waitingA.value?.release();
    waitingB.value?.release();
  });

  it("sin tope por espacio, se comporta como siempre", async ({ signal }) => {
    const pool = newPool({ maxConnections: 3 });
    const roleList = await newRoles(3);
    const held = await Promise.all(roleList.map((role) => pool.acquire(role, signal, "A")));
    expect(held).toHaveLength(3);
    for (const each of held) each.release();
  });
});
