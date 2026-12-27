/**
 * El pool compartido de conexiones de lectura del almacén (ADR 0045), contra Postgres de verdad:
 * que el tope no cruce conexiones (cada una con su rol, ADR 0064), que nadie quede colgado y que
 * nada quede abierto.
 *
 * Los datos y las claves son inventados.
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
/** Lo que se le espera a la base para ver un cambio, con margen para una máquina cargada. */
const POLL = { timeout: 10_000, interval: 50 };
/**
 * Lo que se llama "no quedarse colgado". Lo que estas pruebas cuidan no terminaba nunca, así que
 * un margen ancho lo distingue igual y no falla porque la máquina esté cargada.
 */
const HANG_MS = 5000;

let test: TestDatabase;
/** Los roles que crean las pruebas: son de todo el servidor y se borran al final. */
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

/** El espacio de las conexiones de estas pruebas. */
const SHARED_WORKSPACE = randomUUID();

/**
 * Una conexión con una tabla `datos` de una fila. Todas usan el mismo nombre de tabla y, si no
 * se dice otro, el mismo espacio: cada una tiene su rol aunque sean vecinas.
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

/** Un rol que entra con su clave, para probar el pool sin el almacén. */
async function newRole(): Promise<string> {
  const role = `mixto_reader_prueba_${randomBytes(6).toString("hex")}`;
  const password = randomBytes(16).toString("hex");
  roles.add(role);
  // El rol y su permiso de conexión van en una sola sentencia múltiple (una transacción), como en
  // el almacén: un rol `mixto_reader_*` sin nada suyo lo toma por huérfano la limpieza de bases de
  // prueba de otro archivo que corra a la vez, y lo borra en plena prueba (ADR 0053).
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
 * Un paso intermedio hacia la base que se puede congelar: deja de pasar datos y cierres en los dos
 * sentidos sin cortar nada, como una red que dejó de contestar. También puede atrasar solo las
 * conexiones que ya están abiertas, como una red lenta, dejando pasar al tiro las nuevas.
 */
async function startProxy(): Promise<{
  port: number;
  freeze(): void;
  thaw(): void;
  /** Atrasa lo que pase, en los dos sentidos, por las conexiones abiertas en este momento. */
  lagOpen(ms: number): void;
  /** Lo mismo para las conexiones que se abran desde ahora. Con 0 vuelven a pasar al tiro. */
  lagNew(ms: number): void;
  /** Lo mismo, solo para la próxima conexión que se abra: las que sigan pasan al tiro. */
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
    // Con atraso, cada paso sale en el mismo orden en que llegó, pero más tarde.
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
    // Algo que queda en la conexión más allá de la transacción, si nadie lo limpia.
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
      // La conexión del primer rol se cerró: no quedó guardada para nadie.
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
        // La primera fila sale de inmediato; cada una de las que siguen tarda dos segundos.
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
    // Lo que corría en el servidor se corta solo al no tener a quién entregarle la tanda.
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

    // La conexión borrada no se prepara de nuevo, y la vecina entra por una conexión de su rol,
    // no por la que quedó del rol borrado.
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
    // La clase que a la persona le dice "inténtalo más tarde", con un mensaje que no es el de una
    // base caída.
    expect(sourceErrorClass(failure)).toBe("unavailable");
    expect(failure).toMatchObject({ message: "The store has no free connections" });
    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(8000);

    // El lugar no se perdió: al soltarse, el siguiente entra.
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

      // La red deja de contestar con la conexión del primer rol guardada en reposo.
      proxy.freeze();
      const controller = new AbortController();
      const reason = new Error("Stopped by the test");
      setTimeout(() => controller.abort(reason), 50);
      let started = performance.now();
      await expect(pool.acquire(second, controller.signal)).rejects.toBe(reason);
      expect(performance.now() - started).toBeLessThan(HANG_MS);

      // Sin cancelar tampoco se cuelga: falla al cumplirse los plazos de cerrar y de conectar.
      started = performance.now();
      await expect(pool.acquire(second)).rejects.toBeDefined();
      expect(performance.now() - started).toBeLessThan(HANG_MS);

      // La red vuelve y el único lugar del pool sigue ahí.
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
      // La red no contesta: la conexión nueva se queda a medio abrir.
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
      // La que quedó a medio abrir no llega a ser una conexión del rol: solo queda la nueva.
      await expect.poll(() => connectionsOf([role]), POLL).toBe(1);
      back.release();
      await pool.close();
    } finally {
      await proxy.close();
    }
    await expect.poll(() => connectionsOf([role]), POLL).toBe(0);
  }, 30_000);

  /**
   * Las cuatro formas en que una conexión se cierra sin que nadie la haya soltado con error. En
   * todas, su lugar sigue tomado hasta que termina de cerrar: si no, el pedido que sigue abre otra
   * mientras la vieja todavía existe, y por un rato hay más conexiones que el tope.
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
        // El plazo de reposo se cumple y la conexión empieza a cerrar.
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
          // El cierre es lento, no eterno: el plazo de cerrar no llega a cumplirse.
          closeTimeoutMs: 20_000,
          ...(idleTimeoutMs === undefined ? {} : { idleTimeoutMs }),
        });
        const held = await pool.acquire(leaving);
        const pid = (await held.client.query<{ pid: number }>("select pg_backend_pid() as pid"))
          .rows[0]?.pid;
        // El aviso de cierre tarda en llegar a la base: mientras tanto la conexión vieja existe.
        await start(pool, held, leaving, () => proxy.lagOpen(500));

        const next = await pool.acquire(arriving);
        try {
          // Recién abierta la nueva, la vieja ya no está: nunca hubo dos con tope 1.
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
      // La red está lenta para la conexión que se abre: ni su entrada ni su cierre llegan al tiro.
      proxy.lagNew(500);
      const controller = new AbortController();
      const reason = new Error("Stopped by the test");
      const opening = pool.acquire(role, controller.signal);
      opening.catch(() => {});
      await wait(100);
      controller.abort(reason);
      await expect(opening).rejects.toBe(reason);

      // La siguiente pasa al tiro por la red, pero espera a que la cancelada termine de cerrar.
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
      // Para la conexión vieja la red dejó de contestar; las nuevas pasan.
      proxy.lagOpen(120_000);
      await wait(400);

      const started = performance.now();
      const next = await pool.acquire(arriving);
      try {
        const elapsed = performance.now() - started;
        // Esperó al plazo de cerrar (600 ms desde que venció el reposo), y no más.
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
      // Una lectura de cuatro segundos, que nadie corta: termina sola antes de que cierre la prueba.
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

      // La próxima conexión que se abra es la del pedido de corte, y no llega a la base: el
      // pedido queda en camino. Las que se abran después pasan.
      proxy.lagNext(120_000);
      const started = performance.now();
      held.release(new Error("Stopped by the test"));
      // Quien pide una conexión espera: la que se cortó sigue con su lugar mientras el pedido
      // puede llegar todavía, y no se le pasa a nadie.
      const taken = await pool.acquire(role);
      try {
        const elapsed = performance.now() - started;
        // Esperó el plazo del pedido de corte (1,5 s), y no se quedó colgado.
        expect(elapsed).toBeGreaterThanOrEqual(1400);
        expect(elapsed).toBeLessThan(HANG_MS + 1500);
        // Es otra conexión de la base: un pedido de corte atrasado no puede caerle.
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
