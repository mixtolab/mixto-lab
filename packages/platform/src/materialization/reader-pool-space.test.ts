/**
 * El tope por espacio del pool de lectura del almacén (tarea 24 de F1, ADR 0114), contra Postgres de
 * verdad: ningún espacio ocupa todas las conexiones de lectura de la instancia, aunque haya lugares
 * libres. Las pruebas esperan hechos (qué conexión del servidor tiene cada rol, quién recibió una
 * conexión), no relojes.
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

/** Varios roles, de uno en uno: la base no deja crear dos a la vez ("tuple concurrently updated"). */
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

/** Cuando la promesa termina, lo anota: así se mira sin esperarla. */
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

/** Espera un hecho de la prueba, hasta que se acabe el plazo de la prueba. */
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
/** Cada prueba cierra su pool: las conexiones en reposo de uno no cuentan contra la reserva del siguiente. */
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
    // Quedan dos lugares libres en el pool, pero el espacio A ya tiene sus dos.
    const third = watch(pool.acquire(a3, signal, "A"));
    // Otro espacio entra en seguida: el pedido de A no se quedó con los lugares.
    const other = await pool.acquire(b1, signal, "B");
    expect(third.done).toBe(false);
    expect(await connectionsOf([a1, a2, a3])).toBe(2);
    // Al soltar una de A, el pedido de A recibe la suya.
    first.release();
    await until(() => third.done, signal);
    expect(third.error).toBeUndefined();
    expect(await connectionsOf([a1, a2, a3])).toBeLessThanOrEqual(2);
    second.release();
    other.release();
    third.value?.release();
  });

  it("no pasa de su tope entre muchos pedidos del mismo espacio", async ({ signal }) => {
    // Tres lugares para un tope de dos: el tercero queda para otro espacio, o para verse de más.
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
        // El servidor ve lo mismo que la cuenta del pool.
        expect(await connectionsOf(spaceRoles)).toBeLessThanOrEqual(2 + 1);
        // Los dos primeros no sueltan hasta estar los dos dentro y el otro espacio atendido. Así
        // se juntan de seguro, tarde lo que tarde cada conexión en abrir. Y si al espacio
        // le dieran una tercera, el otro no tendría lugar hasta que ella entre y suelte.
        if (turn <= 2) await until(() => entered >= 2 && served, signal);
      } finally {
        active -= 1;
        held.release();
      }
    });
    // Pedido después de los 24: el pool ya repartió lo que le tocaba al espacio. El otro devuelve
    // su lugar en seguida, así queda libre el resto de la corrida: un tope que se rompa más tarde
    // también se ve.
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
    // El pool está lleno (dos de A y una en reposo de B). A pide una tercera: sin tope por espacio,
    // sacaría la de B; con él, espera.
    const third = watch(pool.acquire(a3, signal, "A"));
    // El hecho: la de B sigue siendo la misma conexión del servidor, y se reutiliza.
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
    // A pide otra: el pool está lleno y A está en su tope.
    const waitingA = watch(pool.acquire(a2, signal, "A"));
    const pidB = pidOf(heldB);
    heldB.release();
    // La conexión de B no pasó al pedido de A: quedó en reposo, y B la reutiliza (el mismo
    // proceso del servidor). Si se la hubieran dado a A, se habría cerrado.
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
    // Sale la de B: el pedido de A llegó primero, pero A está en su tope. Le toca a B.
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
