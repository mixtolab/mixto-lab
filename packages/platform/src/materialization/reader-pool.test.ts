/**
 * The shared pool of read connections of the store (ADR 0045), against a real Postgres: that the
 * cap does not cross connections (each with its role, ADR 0064), that nobody is left hung and that
 * nothing is left open.
 *
 * The data and passwords are made up.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, connect as netConnect, type Socket } from "node:net";
import { sourceErrorClass } from "@mixto/connectors";
import { createLogger } from "@mixto/core";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import { Client } from "pg";
import { parseIntoClientConfig } from "pg-connection-string";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { queryIn, queryStore } from "../testing/materialization-conformance";
import { createPostgresMaterializationStore, type PostgresMaterializationStore } from "./postgres";
import {
  type AcquiredReaderClient,
  createReaderPool,
  type ReaderPool,
  type ReaderPoolOptions,
} from "./reader-pool";
import type { StoreOwner } from "./types";

const silent = createLogger({ sink: () => {} });
const roleSecret = new Uint8Array(randomBytes(32));
const live = () => ({ signal: new AbortController().signal });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** How long the database is waited for to see a change, with margin for a loaded machine. */
const POLL = { timeout: 10_000, interval: 50 };
/**
 * What is called "not staying hung". What these tests look after never finished, so a wide margin
 * tells it apart just the same and does not fail because the machine is loaded.
 */
const HANG_MS = 5000;

let test: TestDatabase;
/** The roles the tests create: they belong to the whole server and are deleted at the end. */
const roles = new Set<string>();
const stores: PostgresMaterializationStore[] = [];
const pools: ReaderPool[] = [];
const ownPasswords = new Map<string, string>();

function newStore(readerPoolMax: number): PostgresMaterializationStore {
  const store = createPostgresMaterializationStore({
    pool: test.db.$client,
    databaseUrl: test.url,
    roleSecret,
    readerPoolMax,
    logger: silent,
  });
  stores.push(store);
  return store;
}

/** The workspace of the connections of these tests. */
const SHARED_WORKSPACE = randomUUID();

/**
 * A connection with a `datos` table of one row. All use the same table name and, if no other is
 * said, the same workspace: each has its role even if they are neighbors.
 */
async function connectionWith(
  store: PostgresMaterializationStore,
  valor: string,
  workspaceId: string = SHARED_WORKSPACE,
): Promise<StoreOwner> {
  const owner = { workspaceId, connectionId: randomUUID() };
  roles.add((await store.placeOf(owner)).role);
  await store.replaceTable({
    ...owner,
    table: "datos",
    columns: [{ name: "valor", type: "text" }],
    rows: [[[valor]]],
  });
  return owner;
}

const asOwner = (text: string, values: unknown[] = []) => test.db.$client.query(text, values);

/** A role that enters with its password, to test the pool without the store. */
async function newRole(): Promise<string> {
  const role = `mixto_reader_prueba_${randomBytes(6).toString("hex")}`;
  const password = randomBytes(16).toString("hex");
  roles.add(role);
  // The role and its connect permission go in a single multiple statement (one transaction), as in
  // the store: a `mixto_reader_*` role without anything of its own is taken as an orphan by the
  // test database cleanup of another file running at once, and it deletes it in the middle of the
  // test (ADR 0053).
  const database = String((await asOwner("select current_database() as name")).rows[0]?.name);
  await asOwner(
    `create role "${role}" login password '${password}'; grant connect on database "${database}" to "${role}"`,
  );
  ownPasswords.set(role, password);
  return role;
}

function newPool(options: Partial<ReaderPoolOptions> & { maxConnections: number }): ReaderPool {
  const pool = createReaderPool({
    baseConfig: parseIntoClientConfig(test.url),
    passwordOf: (role) => ownPasswords.get(role) ?? "",
    connectTimeoutMs: 5000,
    applicationName: "mixto-materialization-reader",
    logger: silent,
    ...options,
  });
  pools.push(pool);
  return pool;
}

async function connectionsOf(roleNames: readonly string[]): Promise<number> {
  const result = await asOwner(
    `select count(*)::int as n from pg_stat_activity
     where datname = current_database() and usename = any($1::text[])`,
    [roleNames],
  );
  return Number(result.rows[0]?.n ?? 0);
}

async function isAlive(pid: unknown): Promise<boolean> {
  const result = await asOwner("select 1 from pg_stat_activity where pid = $1", [pid]);
  return result.rowCount !== 0;
}

async function currentUserOf(client: Client): Promise<unknown> {
  return (await client.query<{ who: string }>("select current_user::text as who")).rows[0]?.who;
}

/**
 * An intermediate step towards the database that can be frozen: it stops passing data and closes in
 * both directions without cutting anything, like a network that stopped answering. It can also
 * delay only the connections already open, like a slow network, letting the new ones through right
 * away.
 */
async function startProxy(): Promise<{
  port: number;
  freeze(): void;
  thaw(): void;
  /** Delays whatever passes, in both directions, through the connections open at this moment. */
  lagOpen(ms: number): void;
  /** The same for the connections opened from now on. With 0 they go through right away again. */
  lagNew(ms: number): void;
  /** The same, only for the next connection opened: those that follow go through right away. */
  lagNext(ms: number): void;
  close(): Promise<void>;
}> {
  const target = parseIntoClientConfig(test.url);
  const sockets = new Set<Socket>();
  const links = new Set<{ lagMs: number }>();
  let frozen = false;
  let newLagMs = 0;
  let nextLagMs: number | undefined;
  const server = createServer({ allowHalfOpen: true }, (down) => {
    const up = netConnect({
      host: target.host ?? "localhost",
      port: Number(target.port ?? 5432),
      allowHalfOpen: true,
    });
    const link = { lagMs: nextLagMs ?? newLagMs };
    nextLagMs = undefined;
    links.add(link);
    // With delay, each step comes out in the same order it arrived, but later.
    const pass = (work: () => void): void => {
      if (link.lagMs > 0) setTimeout(work, link.lagMs).unref();
      else work();
    };
    for (const [from, to] of [
      [down, up],
      [up, down],
    ] as const) {
      sockets.add(from);
      from.on("data", (chunk) =>
        pass(() => {
          if (!to.destroyed) to.write(chunk);
        }),
      );
      from.on("end", () =>
        pass(() => {
          if (!to.destroyed) to.end();
        }),
      );
      from.on("error", () => to.destroy());
      from.on("close", () => {
        sockets.delete(from);
        links.delete(link);
        to.destroy();
      });
      if (frozen) from.pause();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The proxy has no port");
  return {
    port: address.port,
    freeze() {
      frozen = true;
      for (const socket of sockets) socket.pause();
    },
    thaw() {
      frozen = false;
      for (const socket of sockets) socket.resume();
    },
    lagOpen(ms) {
      for (const link of links) link.lagMs = ms;
    },
    lagNew(ms) {
      newLagMs = ms;
    },
    lagNext(ms) {
      nextLagMs = ms;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

beforeAll(async () => {
  test = await createTestDatabase();
});

afterAll(async () => {
  await Promise.all([...stores.map((each) => each.close()), ...pools.map((each) => each.close())]);
  await test.drop();
  const client = new Client({ connectionString: testDatabaseAdminUrl() });
  await client.connect();
  try {
    for (const role of roles) await client.query(`drop role if exists "${role}"`);
  } finally {
    await client.end();
  }
});

describe("el tope compartido no cruza conexiones", () => {
  it.each([1, 2])(
    "con tope %i, consultas cruzadas y a la vez de dos conexiones del mismo espacio: cada una sale con su rol y ve solo lo suyo",
    async (max) => {
      const store = newStore(max);
      const a = await connectionWith(store, "de-a");
      const b = await connectionWith(store, "de-b");
      const roleA = (await store.placeOf(a)).role;
      const roleB = (await store.placeOf(b)).role;

      const results = await Promise.all(
        Array.from({ length: 40 }, async (_, index) => {
          const ws = index % 2 === 0 ? a : b;
          const read = await queryStore(store, ws, "select current_user::text, valor from datos");
          return { ws, row: read.rows[0] };
        }),
      );
      for (const { ws, row } of results) {
        expect(row).toEqual(ws === a ? [roleA, "de-a"] : [roleB, "de-b"]);
      }
      await expect.poll(() => connectionsOf([roleA, roleB]), POLL).toBeLessThanOrEqual(max);
      await store.close();
      await expect.poll(() => connectionsOf([roleA, roleB]), POLL).toBe(0);
    },
    30_000,
  );

  it("la conexión que pasa a quien espera por la misma conexión llega limpia, y a otra no pasa", async () => {
    const store = newStore(1);
    const a = await connectionWith(store, "de-a");
    const b = await connectionWith(store, "de-b");
    const roleB = (await store.placeOf(b)).role;

    const first = await store.openSession(a);
    const pid = (await queryIn(first, "select pg_backend_pid()")).rows[0]?.[0];
    // Something that stays on the connection beyond the transaction, if nobody cleans it.
    await queryIn(first, "select set_config('mixto.marca', 'sucia', false)");

    const sameSpace = store.openSession(a);
    await wait(50);
    await first.close();
    const second = await sameSpace;
    expect(
      (await queryIn(second, "select pg_backend_pid(), current_setting('mixto.marca', true)"))
        .rows[0],
    ).toEqual([pid, ""]);

    const otherSpace = store.openSession(b);
    await wait(50);
    await second.close();
    const third = await otherSpace;
    try {
      const row = (
        await queryIn(third, "select pg_backend_pid(), current_user::text, valor from datos")
      ).rows[0];
      expect(row?.[0]).not.toBe(pid);
      expect(row?.slice(1)).toEqual([roleB, "de-b"]);
      // The first role's connection closed: it was not kept for anyone.
      await expect.poll(() => isAlive(pid), POLL).toBe(false);
    } finally {
      await third.close();
      await store.close();
    }
  }, 30_000);

  it("una conexión en uso no se desaloja: la lectura a medias termina entera y la otra conexión espera", async () => {
    const store = newStore(1);
    const a = await connectionWith(store, "de-a");
    const b = await connectionWith(store, "de-b");
    const roleB = (await store.placeOf(b)).role;

    const reading = await store.openSession(a);
    const cursor = await reading.execute(
      {
        sql: "select valor, n from datos, generate_series(1, 5) as n order by n",
        params: [],
        limits: { maxRows: 10, maxBatchRows: 1, timeoutMs: 20_000 },
      },
      live(),
    );
    const rows = [...((await cursor.next()) ?? [])];

    let entered = false;
    const waiting = store.openSession(b).then((session) => {
      entered = true;
      return session;
    });
    await wait(200);
    expect(entered).toBe(false);

    for (;;) {
      const batch = await cursor.next();
      if (batch === null) break;
      rows.push(...batch);
    }
    expect(rows).toEqual([1, 2, 3, 4, 5].map((n) => ["de-a", n]));
    expect(entered).toBe(false);
    await cursor.close();
    await reading.close();

    const other = await waiting;
    try {
      expect((await queryIn(other, "select current_user::text, valor from datos")).rows).toEqual([
        [roleB, "de-b"],
      ]);
    } finally {
      await other.close();
      await store.close();
    }
  }, 30_000);

  it("cancelar una lectura a medias con otra conexión esperando: la que espera entra con su rol", async () => {
    const store = newStore(1);
    const a = await connectionWith(store, "de-a");
    const b = await connectionWith(store, "de-b");
    const roleB = (await store.placeOf(b)).role;

    const reading = await store.openSession(a);
    const controller = new AbortController();
    const reason = new Error("Stopped by the test");
    const cursor = await reading.execute(
      {
        // The first row comes out immediately; each of the following takes two seconds.
        sql: "select pg_backend_pid(), valor, case when n > 1 then pg_sleep(2) end from datos, generate_series(1, 20) as n",
        params: [],
        limits: { maxRows: 20, maxBatchRows: 1, timeoutMs: 20_000 },
      },
      { signal: controller.signal },
    );
    const pid = (await cursor.next())?.[0]?.[0];
    const waiting = store.openSession(b);
    const next = cursor.next();
    next.catch(() => {});
    await wait(50);
    controller.abort(reason);
    await expect(next).rejects.toBe(reason);

    const other = await waiting;
    try {
      const row = (
        await queryIn(other, "select pg_backend_pid(), current_user::text, valor from datos")
      ).rows[0];
      expect(row?.[0]).not.toBe(pid);
      expect(row?.slice(1)).toEqual([roleB, "de-b"]);
    } finally {
      await other.close();
      await cursor.close().catch(() => {});
      await reading.close();
      await store.close();
    }
    // What was running in the server cuts itself on having nobody to deliver the batch to.
    await expect.poll(() => isAlive(pid), { timeout: 15_000, interval: 50 }).toBe(false);
  }, 30_000);

  it("borrar una conexión con una sesión abierta: esa conexión de la base se cierra al soltarla y no vuelve al pool", async () => {
    const store = newStore(2);
    const owner = await connectionWith(store, "viejo");
    const neighbor = await connectionWith(store, "vecino");
    const session = await store.openSession(owner);
    const pid = (await queryIn(session, "select pg_backend_pid()")).rows[0]?.[0];

    await store.dropConnection(owner);
    await session.close();
    await expect.poll(() => isAlive(pid), POLL).toBe(false);

    // The deleted connection is not prepared again, and the neighbor gets in through a connection
    // of its role, not through the one left from the deleted role.
    await expect(store.openSession(owner)).rejects.toMatchObject({ code: "not_found" });
    const again = (await queryStore(store, neighbor, "select pg_backend_pid(), valor from datos"))
      .rows[0];
    expect(again?.[0]).not.toBe(pid);
    expect(again?.[1]).toBe("vecino");
    await store.close();
  }, 30_000);
});

describe("el tope lleno: esperar, repartir y fallar a tiempo", () => {
  it("pasa primero quien espera por el rol sin conexiones, no la fila del que las ocupa todas", async () => {
    const busy = await newRole();
    const quiet = await newRole();
    const pool = newPool({ maxConnections: 2 });
    const first = await pool.acquire(busy);
    const second = await pool.acquire(busy);

    const order: string[] = [];
    const busyAgain = pool.acquire(busy).then((handle) => {
      order.push("busy");
      return handle;
    });
    const quietOne = pool.acquire(quiet).then((handle) => {
      order.push("quiet");
      return handle;
    });
    await wait(50);
    expect(order).toEqual([]);

    first.release();
    const quietHandle = await quietOne;
    expect(order).toEqual(["quiet"]);
    expect(await currentUserOf(quietHandle.client)).toBe(quiet);

    second.release();
    const busyHandle = await busyAgain;
    expect(order).toEqual(["quiet", "busy"]);
    expect(await currentUserOf(busyHandle.client)).toBe(busy);
    await expect.poll(() => connectionsOf([busy, quiet]), POLL).toBeLessThanOrEqual(2);

    quietHandle.release();
    busyHandle.release();
    await pool.close();
    await expect.poll(() => connectionsOf([busy, quiet]), POLL).toBe(0);
  }, 30_000);

  it("si nadie suelta una conexión a tiempo, quien espera falla a su plazo con un error propio", async () => {
    const role = await newRole();
    const other = await newRole();
    const pool = newPool({ maxConnections: 1, connectTimeoutMs: 300 });
    const held = await pool.acquire(role);
    const started = performance.now();
    const failure: unknown = await pool.acquire(other).then(
      () => null,
      (error: unknown) => error,
    );
    const elapsed = performance.now() - started;
    // The class that tells the person "try later", with a message that is not that of a database
    // that is down.
    expect(sourceErrorClass(failure)).toBe("unavailable");
    expect(failure).toMatchObject({ message: "The store has no free connections" });
    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(8000);

    // The slot was not lost: on releasing it, the next gets in.
    held.release();
    const next = await pool.acquire(other);
    expect(await currentUserOf(next.client)).toBe(other);
    next.release();
    await pool.close();
  }, 30_000);

  it("cancelar mientras se espera deja la fila y el tope como estaban", async () => {
    const role = await newRole();
    const pool = newPool({ maxConnections: 1 });
    const held = await pool.acquire(role);
    const controller = new AbortController();
    const reason = new Error("Stopped by the test");
    const cancelled = pool.acquire(role, controller.signal);
    cancelled.catch(() => {});
    await wait(30);
    controller.abort(reason);
    await expect(cancelled).rejects.toBe(reason);
    expect(await connectionsOf([role])).toBe(1);
    held.release();
    const next = await pool.acquire(role);
    next.release();
    await pool.close();
    await expect.poll(() => connectionsOf([role]), POLL).toBe(0);
  }, 30_000);
});

describe("cerrar de verdad", () => {
  it("desalojar una conexión que no termina de cerrar no cuelga a nadie ni pierde el lugar", async () => {
    const first = await newRole();
    const second = await newRole();
    const proxy = await startProxy();
    try {
      const pool = newPool({
        baseConfig: { ...parseIntoClientConfig(test.url), host: "127.0.0.1", port: proxy.port },
        maxConnections: 1,
        connectTimeoutMs: 500,
        closeTimeoutMs: 200,
      });
      const warm = await pool.acquire(first);
      expect(await currentUserOf(warm.client)).toBe(first);
      warm.release();

      // The network stops answering with the first role's connection kept idle.
      proxy.freeze();
      const controller = new AbortController();
      const reason = new Error("Stopped by the test");
      setTimeout(() => controller.abort(reason), 50);
      let started = performance.now();
      await expect(pool.acquire(second, controller.signal)).rejects.toBe(reason);
      expect(performance.now() - started).toBeLessThan(HANG_MS);

      // Without canceling it does not hang either: it fails when the close and connect deadlines
      // are met.
      started = performance.now();
      await expect(pool.acquire(second)).rejects.toBeDefined();
      expect(performance.now() - started).toBeLessThan(HANG_MS);

      // The network comes back and the pool's only slot is still there.
      proxy.thaw();
      const back = await pool.acquire(second);
      expect(await currentUserOf(back.client)).toBe(second);
      back.release();
      await pool.close();
    } finally {
      await proxy.close();
    }
    await expect.poll(() => connectionsOf([first, second]), POLL).toBe(0);
  }, 30_000);

  it("cancelar mientras la conexión se abre deja de esperar, devuelve el lugar y no deja nada abierto", async () => {
    const role = await newRole();
    const proxy = await startProxy();
    try {
      const pool = newPool({
        baseConfig: { ...parseIntoClientConfig(test.url), host: "127.0.0.1", port: proxy.port },
        maxConnections: 1,
        closeTimeoutMs: 200,
      });
      // The network does not answer: the new connection is left half open.
      proxy.freeze();
      const controller = new AbortController();
      const reason = new Error("Stopped by the test");
      setTimeout(() => controller.abort(reason), 50);
      const started = performance.now();
      await expect(pool.acquire(role, controller.signal)).rejects.toBe(reason);
      expect(performance.now() - started).toBeLessThan(HANG_MS);

      proxy.thaw();
      const back = await pool.acquire(role);
      expect(await currentUserOf(back.client)).toBe(role);
      // The one left half open never gets to be a connection of the role: only the new one remains.
      await expect.poll(() => connectionsOf([role]), POLL).toBe(1);
      back.release();
      await pool.close();
    } finally {
      await proxy.close();
    }
    await expect.poll(() => connectionsOf([role]), POLL).toBe(0);
  }, 30_000);

  /**
   * The four ways a connection closes without anyone having released it with an error. In all of
   * them, its slot stays taken until it finishes closing: if not, the next request opens another
   * while the old one still exists, and for a while there are more connections than the cap.
   */
  const closings: {
    name: string;
    idleTimeoutMs?: number;
    start(
      pool: ReaderPool,
      held: AcquiredReaderClient,
      role: string,
      lag: () => void,
    ): Promise<void>;
  }[] = [
    {
      name: "por reposo",
      idleTimeoutMs: 150,
      async start(_pool, held, _role, lag) {
        held.release();
        lag();
        // The idle deadline is met and the connection starts closing.
        await wait(400);
      },
    },
    {
      name: "porque se cayó estando en reposo",
      async start(_pool, held, _role, lag) {
        held.release();
        lag();
        held.client.emit("error", new Error("Simulated by the test"));
      },
    },
    {
      name: "porque su rol se retiró estando en reposo",
      async start(pool, held, role, lag) {
        held.release();
        lag();
        void pool.evictRole(role);
      },
    },
    {
      name: "porque su rol se retiró mientras estaba en uso",
      async start(pool, held, role, lag) {
        await pool.evictRole(role);
        lag();
        held.release();
      },
    },
  ];

  it.each(closings)(
    "el lugar de una conexión que cierra $name sigue tomado hasta que termina de cerrar",
    async ({ idleTimeoutMs, start }) => {
      const leaving = await newRole();
      const arriving = await newRole();
      const proxy = await startProxy();
      try {
        const pool = newPool({
          baseConfig: { ...parseIntoClientConfig(test.url), host: "127.0.0.1", port: proxy.port },
          maxConnections: 1,
          // The close is slow, not eternal: the close deadline does not get met.
          closeTimeoutMs: 20_000,
          ...(idleTimeoutMs === undefined ? {} : { idleTimeoutMs }),
        });
        const held = await pool.acquire(leaving);
        const pid = (await held.client.query<{ pid: number }>("select pg_backend_pid() as pid"))
          .rows[0]?.pid;
        // The close notice takes time to reach the database: meanwhile the old connection exists.
        await start(pool, held, leaving, () => proxy.lagOpen(500));

        const next = await pool.acquire(arriving);
        try {
          // With the new one just opened, the old one is no longer there: there were never two with
          // a cap of 1.
          expect(await isAlive(pid)).toBe(false);
          expect(await currentUserOf(next.client)).toBe(arriving);
          expect(await connectionsOf([leaving, arriving])).toBe(1);
        } finally {
          next.release();
        }
        await pool.close();
      } finally {
        await proxy.close();
      }
      await expect.poll(() => connectionsOf([leaving, arriving]), POLL).toBe(0);
    },
    30_000,
  );

  it("el lugar de una conexión cancelada a medio abrir vuelve cuando termina de cerrar", async () => {
    const role = await newRole();
    const proxy = await startProxy();
    try {
      const pool = newPool({
        baseConfig: { ...parseIntoClientConfig(test.url), host: "127.0.0.1", port: proxy.port },
        maxConnections: 1,
        closeTimeoutMs: 20_000,
      });
      // The network is slow for the connection being opened: neither its sign-in nor its close
      // arrive right away.
      proxy.lagNew(500);
      const controller = new AbortController();
      const reason = new Error("Stopped by the test");
      const opening = pool.acquire(role, controller.signal);
      opening.catch(() => {});
      await wait(100);
      controller.abort(reason);
      await expect(opening).rejects.toBe(reason);

      // The next one goes through the network right away, but waits for the canceled one to finish
      // closing.
      proxy.lagNew(0);
      const started = performance.now();
      const next = await pool.acquire(role);
      try {
        const elapsed = performance.now() - started;
        expect(elapsed).toBeGreaterThanOrEqual(300);
        expect(elapsed).toBeLessThan(HANG_MS);
        expect(await currentUserOf(next.client)).toBe(role);
      } finally {
        next.release();
      }
      await pool.close();
    } finally {
      await proxy.close();
    }
    await expect.poll(() => connectionsOf([role]), POLL).toBe(0);
  }, 30_000);

  it("si el cierre por reposo no termina, el lugar vuelve al cumplirse el plazo de cerrar", async () => {
    const leaving = await newRole();
    const arriving = await newRole();
    const proxy = await startProxy();
    try {
      const pool = newPool({
        baseConfig: { ...parseIntoClientConfig(test.url), host: "127.0.0.1", port: proxy.port },
        maxConnections: 1,
        idleTimeoutMs: 150,
        closeTimeoutMs: 600,
      });
      const held = await pool.acquire(leaving);
      held.release();
      // For the old connection the network stopped answering; the new ones pass.
      proxy.lagOpen(120_000);
      await wait(400);

      const started = performance.now();
      const next = await pool.acquire(arriving);
      try {
        const elapsed = performance.now() - started;
        // It waited for the close deadline (600 ms since the idle one expired), and no more.
        expect(elapsed).toBeGreaterThanOrEqual(100);
        expect(elapsed).toBeLessThan(HANG_MS);
        expect(await currentUserOf(next.client)).toBe(arriving);
      } finally {
        next.release();
      }
      await pool.close();
    } finally {
      await proxy.close();
    }
    await expect.poll(() => connectionsOf([leaving, arriving]), POLL).toBe(0);
  }, 30_000);

  it("si el pedido de corte no se entrega, la conexión soltada con error guarda su lugar hasta el plazo del pedido, queda el aviso y nadie más la usa", async () => {
    const role = await newRole();
    const proxy = await startProxy();
    const warnings: string[] = [];
    try {
      const pool = newPool({
        baseConfig: { ...parseIntoClientConfig(test.url), host: "127.0.0.1", port: proxy.port },
        maxConnections: 1,
        cancelTimeoutMs: 1500,
        logger: createLogger({
          sink: (line) => {
            if (line.includes("materialization.reader_cancel_failed")) warnings.push(line);
          },
        }),
      });
      const held = await pool.acquire(role);
      const pid = (await held.client.query<{ pid: number }>("select pg_backend_pid() as pid"))
        .rows[0]?.pid;
      // A four-second read, which nobody cuts: it ends by itself before the test closes.
      const running = held.client.query("select pg_sleep(4)");
      running.catch(() => {});
      const sleeping = async () =>
        (
          await asOwner(
            "select count(*)::int as n from pg_stat_activity where pid = $1 and wait_event = 'PgSleep'",
            [pid],
          )
        ).rows[0]?.n === 1;
      await expect.poll(sleeping, POLL).toBe(true);

      // The next connection to be opened is that of the cut request, and it does not reach the
      // database: the request stays on the way. Those opened afterwards pass.
      proxy.lagNext(120_000);
      const started = performance.now();
      held.release(new Error("Stopped by the test"));
      // Whoever asks for a connection waits: the one that was cut keeps its slot while the request
      // may still arrive, and it is not passed to anyone.
      const taken = await pool.acquire(role);
      try {
        const elapsed = performance.now() - started;
        // It waited for the cut request deadline (1.5 s), and did not stay hung.
        expect(elapsed).toBeGreaterThanOrEqual(1400);
        expect(elapsed).toBeLessThan(HANG_MS + 1500);
        // It is another database connection: a delayed cut request cannot land on it.
        const fresh = (await taken.client.query<{ pid: number }>("select pg_backend_pid() as pid"))
          .rows[0]?.pid;
        expect(fresh).not.toBe(pid);
        expect(warnings).toHaveLength(1);
      } finally {
        taken.release();
      }
      await pool.close();
    } finally {
      await proxy.close();
    }
    await expect.poll(() => connectionsOf([role]), POLL).toBe(0);
  }, 30_000);

  it("cerrar el pool espera a que se suelten las conexiones en uso y no deja ninguna abierta", async () => {
    const role = await newRole();
    const pool = newPool({ maxConnections: 2 });
    const held = await pool.acquire(role);
    const parked = await pool.acquire(role);
    parked.release();
    expect(await connectionsOf([role])).toBe(2);

    let closed = false;
    const closing = pool.close().then(() => {
      closed = true;
    });
    await wait(150);
    expect(closed).toBe(false);
    await expect(pool.acquire(role)).rejects.toThrow("The materialization store is closed");

    held.release();
    await closing;
    await expect.poll(() => connectionsOf([role]), POLL).toBe(0);
  }, 30_000);

  it("una conexión en reposo se cierra sola a su plazo y la que se cae en reposo sale del pool", async () => {
    const role = await newRole();
    const pool = newPool({ maxConnections: 2, idleTimeoutMs: 300 });
    const one = await pool.acquire(role);
    expect(await connectionsOf([role])).toBe(1);
    one.release();
    await expect.poll(() => connectionsOf([role]), POLL).toBe(0);

    await pool.close();

    const steady = newPool({ maxConnections: 2 });
    const two = await steady.acquire(role);
    const pid = (await two.client.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]
      ?.pid;
    two.release();
    await asOwner("select pg_terminate_backend($1)", [pid]);
    await expect.poll(() => isAlive(pid), POLL).toBe(false);
    await wait(300);
    const three = await steady.acquire(role);
    const other = (await three.client.query<{ pid: number }>("select pg_backend_pid() as pid"))
      .rows[0]?.pid;
    expect(other).not.toBe(pid);
    three.release();
    await steady.close();
  }, 30_000);
});
