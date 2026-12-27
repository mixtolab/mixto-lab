/**
 * El corte por plazo llega al servidor (ADR 0134), contra Postgres de verdad.
 *
 * Lo que se corta es siempre algo que no puede responder (una sentencia que espera una tabla que
 * otra sesión tomó, o una red trabada), así que solo el plazo lo termina. Los plazos del retiro (el
 * de entregar el pedido de corte y el del cierre) son de horas y los controla la prueba
 * (`controlDeadlines`, ADR 0115): lo sano nunca los alcanza, y donde la prueba quiere que venzan,
 * los suelta ella. La medición del issue usa su plazo de sentencia de 300 ms de verdad: en ese pool
 * nada sano corre contra él, porque la única sentencia que piden es la que espera la tabla.
 */
import { connect, createServer, type Socket } from "node:net";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, createDatabase, type Database } from "./client";
import { isStatementTimeout, STATEMENT_TIMEOUT_REASON } from "./pool";
import {
  controlDeadlines,
  createTestDatabase,
  type DeadlineClock,
  type StallingProxy,
  startStallingProxy,
  type TestDatabase,
} from "./test-database";

/** Plazos de horas, distintos entre sí y de cualquier reloj de la prueba: ninguno corre solo. */
const SHORT_MS = 3_100_001;
const OTHER_MS = 3_200_002;
const CANCEL_MS = 3_300_003;
const CLOSE_MS = 3_400_004;
const TEST_MS = 30_000;

/** El código del pedido de corte en el protocolo de Postgres. */
const CANCEL_REQUEST_CODE = 80_877_102;

let t: TestDatabase;
let clock: DeadlineClock;
const pools: Database[] = [];
const cleanups: (() => Promise<void>)[] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  await t.db.execute(sql`create table plazo_tomada (n integer not null)`);
  await t.db.execute(sql`create table plazo_clave (k integer primary key)`);
});

beforeEach(() => {
  clock = controlDeadlines([SHORT_MS, OTHER_MS, CANCEL_MS, CLOSE_MS]);
});

afterEach(async () => {
  // Si una prueba falló antes de soltar los plazos del retiro, cerrar el pool no se queda
  // esperándolos: se sueltan hasta que todos los pools cerraron.
  let closed = false;
  const closing = Promise.all(pools.splice(0).map((db) => closeDatabase(db).catch(() => {})));
  void closing.then(() => {
    closed = true;
  });
  while (!closed) {
    clock.fire(CANCEL_MS);
    clock.fire(CLOSE_MS);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  clock.restore();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await t.db.execute(sql`truncate plazo_tomada, plazo_clave`);
});

afterAll(async () => {
  await t.drop();
});

/** La dirección de la base, entrando con un nombre de aplicación propio para contarla. */
function withName(url: string, name: string): string {
  const named = new URL(url);
  named.searchParams.set("application_name", name);
  return named.toString();
}

function open(url: string, options: Parameters<typeof createDatabase>[1]): Database {
  // Los avisos del pool no van a la salida de las pruebas; la que los mira pasa su función.
  const db = createDatabase(url, { onPoolError: () => {}, onCancelFailed: () => {}, ...options });
  pools.push(db);
  return db;
}

function failure(work: PromiseLike<unknown>): Promise<unknown> {
  return Promise.resolve(work).then(
    () => {
      throw new Error("expected the work to fail");
    },
    (error: unknown) => error,
  );
}

/** Cuántos procesos tiene el servidor con ese nombre de aplicación. */
async function onServer(name: string): Promise<number> {
  const result = await t.db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity
        where application_name = ${name} and backend_type = 'client backend'`,
  );
  return result.rows[0]?.n ?? -1;
}

/** Cuántos de ellos esperan un candado. */
async function waitingForLock(name: string): Promise<number> {
  const result = await t.db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity
        where application_name = ${name} and wait_event_type = 'Lock'`,
  );
  return result.rows[0]?.n ?? -1;
}

async function numbers(table: "plazo_tomada" | "plazo_clave"): Promise<number[]> {
  const column = table === "plazo_tomada" ? sql`n` : sql`k`;
  const result = await t.db.execute<{ v: number }>(
    sql`select ${column} as v from ${sql.identifier(table)} order by 1`,
  );
  return result.rows.map((row) => row.v);
}

/** Otra sesión toma la tabla hasta que se suelte: lo que la pida espera sin responder. */
async function takeTable(): Promise<{ free: () => Promise<void> }> {
  const locker = await t.db.$client.connect();
  await locker.query("begin");
  await locker.query("lock table plazo_tomada in access exclusive mode");
  let freed = false;
  const free = async () => {
    if (freed) return;
    freed = true;
    await locker.query("rollback");
    locker.release();
  };
  cleanups.push(free);
  return { free };
}

/** Espera a que el pool haya armado `count` plazos de `ms`, y los suelta. */
async function fireWhenArmed(ms: number, count = 1): Promise<void> {
  await clock.until((armed) => armed.filter((each) => each === ms).length >= count);
  expect(clock.fire(ms)).toBe(count);
}

type CancelMode = "pass" | "hold" | "swallow" | "drop";

interface CancelRelay {
  readonly url: string;
  /** Pasa los pedidos de corte que retuvo (los de clientes que siguen conectados) y deja de retener. */
  releaseHeld(): void;
  passed(): number;
  refused(): number;
  dropped(): number;
  held(): number;
  close(): Promise<void>;
}

/**
 * Un intermediario delante de la base que trata el pedido de corte como lo trata un intermediario
 * de conexiones: lo reconoce por la clave que el cliente recibió al entrar, y lo pasa solo si ese
 * cliente sigue conectado; el de un cliente que ya cerró lo tira sin avisar (como
 * `asConnectionPooler` de las pruebas del almacén, ADR 0069). Con `"hold"`, retiene los pedidos
 * hasta `releaseHeld()`. Con `"swallow"`, los recibe y no contesta nunca: no se pueden entregar.
 * Con `"drop"`, cierra el socket del pedido sin pasarlo: desde afuera se ve igual que uno entregado.
 */
async function startCancelRelay(databaseUrl: string, initial: CancelMode): Promise<CancelRelay> {
  const target = new URL(databaseUrl);
  const sockets = new Set<Socket>();
  /** El proceso y la clave de cada cliente que sigue conectado. */
  const connected = new Set<string>();
  const holding: (() => void)[] = [];
  let mode = initial;
  let passed = 0;
  let refused = 0;
  let dropped = 0;
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  const toBase = () => {
    const outgoing = connect(Number(target.port || "5432"), target.hostname);
    track(outgoing);
    return outgoing;
  };
  const forwardCancel = (incoming: Socket, head: Buffer) => {
    if (!connected.has(`${head.readInt32BE(8)}:${head.readInt32BE(12)}`)) {
      refused += 1;
      incoming.destroy();
      return;
    }
    passed += 1;
    const outgoing = toBase();
    // Cierra de este lado cuando la base ya lo atendió.
    outgoing.on("close", () => incoming.destroy());
    incoming.on("close", () => outgoing.destroy());
    outgoing.write(head);
  };
  const server = createServer((incoming) => {
    track(incoming);
    let head = Buffer.alloc(0);
    const first = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      // El primer paquete dice su largo y su código en los primeros 8 bytes; el de corte trae
      // además el proceso y la clave.
      if (head.length < 8) return;
      const cancel = head.readInt32BE(4) === CANCEL_REQUEST_CODE;
      if (cancel && head.length < 16) return;
      incoming.off("data", first);
      if (cancel) {
        if (mode === "swallow") return;
        if (mode === "drop") {
          dropped += 1;
          incoming.end();
          return;
        }
        if (mode === "hold") {
          holding.push(() => forwardCancel(incoming, head));
          return;
        }
        forwardCancel(incoming, head);
        return;
      }
      const outgoing = toBase();
      let key: string | undefined;
      let answer = Buffer.alloc(0);
      const forget = () => {
        if (key !== undefined) connected.delete(key);
      };
      outgoing.on("data", (data: Buffer) => {
        incoming.write(data);
        if (key !== undefined) return;
        // Entre lo que la base contesta al entrar viene la clave de corte (el mensaje `K`): cada
        // mensaje trae un byte con su clase y cuatro con su largo.
        answer = Buffer.concat([answer, data]);
        while (answer.length >= 5) {
          const size = 1 + answer.readInt32BE(1);
          if (answer.length < size) return;
          if (answer[0] === 0x4b) {
            key = `${answer.readInt32BE(5)}:${answer.readInt32BE(9)}`;
            connected.add(key);
            return;
          }
          answer = answer.subarray(size);
        }
      });
      outgoing.on("close", () => incoming.destroy());
      // Un cliente que cerró, o que avisó que cierra, ya no es de nadie: su pedido de corte no se
      // reconoce más.
      incoming.on("end", forget);
      incoming.on("close", () => {
        forget();
        outgoing.destroy();
      });
      outgoing.write(head);
      incoming.on("data", (data: Buffer) => outgoing.write(data));
    };
    incoming.on("data", first);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The relay has no port");
  const url = new URL(databaseUrl);
  url.hostname = "127.0.0.1";
  url.port = String(address.port);
  const relay: CancelRelay = {
    url: url.toString(),
    releaseHeld() {
      mode = "pass";
      for (const go of holding.splice(0)) go();
    },
    passed: () => passed,
    refused: () => refused,
    dropped: () => dropped,
    held: () => holding.length,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  cleanups.push(() => relay.close());
  return relay;
}

describe("el corte por plazo llega al servidor (ADR 0134)", () => {
  it(
    "la medición del issue: doce `insert` sueltos contra una tabla tomada no pasan del tope del pool en el servidor, y ninguno queda escrito",
    async () => {
      const name = "plazo_doce";
      // Pool de 2 con plazo de 300 ms, como la medición. Lo único que se pide es lo que espera.
      const db = open(withName(t.url, name), {
        poolMax: 2,
        queryTimeoutMs: 300,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const table = await takeTable();
      for (let n = 1; n <= 12; n += 1) {
        const error = await failure(db.execute(sql`insert into plazo_tomada values (${n})`));
        expect(isStatementTimeout(error)).toBe(true);
        // Cada sentencia cortada se corta también en el servidor, y su lugar vuelve recién
        // cuando su proceso se fue: el servidor nunca tiene más que el tope.
        expect(await onServer(name)).toBeLessThanOrEqual(2);
      }
      // Cerrar el pool espera los retiros. Al terminar, el servidor ya no tiene ninguno: el
      // servidor cierra la conexión recién cuando su proceso se fue (lo que mide esto).
      await closeDatabase(db);
      expect(await onServer(name)).toBe(0);
      await table.free();
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "detrás de un intermediario de conexiones, el pedido de corte se entrega antes de cerrar",
    async () => {
      const name = "plazo_intermediario";
      const relay = await startCancelRelay(withName(t.url, name), "pass");
      const db = open(relay.url, {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const table = await takeTable();
      const insert = failure(db.execute(sql`insert into plazo_tomada values (1)`));
      await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(1), {
        timeout: TEST_MS,
      });
      await fireWhenArmed(SHORT_MS);
      expect(isStatementTimeout(await insert)).toBe(true);
      // El intermediario reconoció el pedido (el cliente seguía conectado) y lo pasó; la base
      // cortó la sentencia y el pool cerró la conexión cuando ya no estaba en el servidor. Ningún
      // plazo del retiro venció: la prueba no soltó ninguno.
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(relay.passed()).toBe(1);
      expect(relay.refused()).toBe(0);
      expect(await onServer(name)).toBe(0);
      await table.free();
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "el lugar de una conexión cortada vuelve cuando el servidor la soltó, no antes",
    async () => {
      const name = "plazo_lugar";
      const relay = await startCancelRelay(withName(t.url, name), "hold");
      const db = open(relay.url, {
        poolMax: 2,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const table = await takeTable();
      const first = failure(db.execute(sql`insert into plazo_tomada values (1)`));
      const second = failure(db.execute(sql`insert into plazo_tomada values (2)`));
      await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(2), {
        timeout: TEST_MS,
      });
      await fireWhenArmed(SHORT_MS, 2);
      expect(isStatementTimeout(await first)).toBe(true);
      expect(isStatementTimeout(await second)).toBe(true);
      // Los dos pedidos de corte están retenidos en el camino: las dos sentencias siguen en el
      // servidor. Quien pide ahora espera su lugar, y el pool no abre una tercera.
      await vi.waitFor(() => expect(relay.held()).toBe(2), { timeout: TEST_MS });
      const third = failure(db.execute(sql`insert into plazo_tomada values (3)`));
      await vi.waitFor(() => expect(db.$client.waitingCount).toBe(1), { timeout: TEST_MS });
      expect(db.$client.totalCount).toBe(2);
      expect(await onServer(name)).toBe(2);

      // Los pedidos llegan: las sentencias se cortan, las conexiones se van, y recién entonces la
      // tercera entra. También se corta a su plazo.
      relay.releaseHeld();
      await vi.waitFor(
        async () => {
          expect(db.$client.waitingCount).toBe(0);
          expect(db.$client.totalCount).toBe(1);
          expect(await onServer(name)).toBe(1);
          expect(await waitingForLock(name)).toBe(1);
        },
        { timeout: TEST_MS },
      );
      await fireWhenArmed(SHORT_MS);
      expect(isStatementTimeout(await third)).toBe(true);
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(await onServer(name)).toBe(0);
      expect(relay.passed()).toBe(3);
      expect(relay.refused()).toBe(0);
      await table.free();
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "dos sentencias sueltas a la vez por una conexión prestada: al vencer, ninguna llega a la base después del corte",
    async () => {
      const name = "plazo_dos";
      const db = open(withName(t.url, name), {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const table = await takeTable();
      const client = await db.$client.connect();
      const first = failure(client.query("insert into plazo_tomada values (1)"));
      const second = failure(client.query("insert into plazo_tomada values (2)"));
      await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(1), {
        timeout: TEST_MS,
      });
      await fireWhenArmed(SHORT_MS, 2);
      const firstError = await first;
      expect(isStatementTimeout(firstError)).toBe(true);
      expect(await second).toBe(firstError);
      client.release();
      // El retiro termina cuando la base soltó la conexión: la segunda no salió detrás del corte.
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(await onServer(name)).toBe(0);
      await table.free();
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "si el pedido de corte no se puede entregar, nada falla ni se cuelga, y quien llamó recibe el error de siempre",
    async () => {
      const uncaught: unknown[] = [];
      const record = (error: unknown) => uncaught.push(error);
      process.on("uncaughtException", record);
      process.on("unhandledRejection", record);
      try {
        const name = "plazo_sin_corte";
        const relay = await startCancelRelay(withName(t.url, name), "swallow");
        const failed: string[] = [];
        const db = open(relay.url, {
          poolMax: 1,
          queryTimeoutMs: SHORT_MS,
          cancelTimeoutMs: CANCEL_MS,
          closeTimeoutMs: CLOSE_MS,
          onCancelFailed: (sourceMessage) => failed.push(sourceMessage),
        });
        const table = await takeTable();
        const read = failure(db.$client.query("select count(*) from plazo_tomada"));
        await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(1), {
          timeout: TEST_MS,
        });
        await fireWhenArmed(SHORT_MS);
        // Al vencer, sin esperar el pedido de corte: el error de siempre, con su motivo y su plazo.
        expect(await read).toMatchObject({
          code: "internal",
          details: { reason: STATEMENT_TIMEOUT_REASON, limitMs: SHORT_MS },
        });

        // Mientras el pedido no llega, la conexión guarda su lugar: quien pide espera.
        // `Promise.resolve` la pide ya: drizzle no corre una consulta hasta que alguien la espera.
        const next = Promise.resolve(db.execute<{ n: number }>(sql`select 5 as n`));
        await vi.waitFor(() => expect(db.$client.waitingCount).toBe(1), { timeout: TEST_MS });
        expect(failed).toEqual([]);
        // Vence el plazo de entregarlo: queda el aviso, y el retiro sigue con el cierre, que
        // tampoco responde (la sentencia sigue esperando la tabla). A su plazo, se corta.
        await fireWhenArmed(CANCEL_MS);
        expect(failed).toEqual(["the cancel request was not delivered in time"]);
        await fireWhenArmed(CLOSE_MS);
        expect((await next).rows[0]?.n).toBe(5);
        expect(relay.passed()).toBe(0);
        // El cierre a su plazo deja también su aviso: el servidor no soltó la conexión.
        expect(failed).toEqual([
          "the cancel request was not delivered in time",
          "the server did not release the connection in time",
        ]);

        // Lo que corría sigue en el servidor hasta que termina, y entonces se va.
        await table.free();
        await vi.waitFor(async () => expect(await onServer(name)).toBe(1), { timeout: TEST_MS });
      } finally {
        process.off("uncaughtException", record);
        process.off("unhandledRejection", record);
      }
      expect(uncaught).toEqual([]);
    },
    TEST_MS,
  );
});

interface ReadyRelay {
  readonly url: string;
  /** Cuántas conexiones tienen retenido el aviso de lista que sigue a un error de la base. */
  held(): number;
  /** Entrega lo retenido y deja de retener. */
  release(): void;
  /** Corta de golpe las conexiones abiertas. */
  cut(): void;
  /** Cuántos pedidos de corte terminó de atender la base. */
  cancelsDone(): number;
}

/**
 * Un intermediario delante de la base que retiene el aviso de lista (`ReadyForQuery`) que sigue a
 * un error de la base, y todo lo que venga detrás, hasta `release()`: como una red que se traba
 * justo entre los dos mensajes. La base los manda por separado (el error sale apenas ocurre). Los
 * pedidos de corte pasan siempre.
 */
async function startReadyRelay(databaseUrl: string): Promise<ReadyRelay> {
  const target = new URL(databaseUrl);
  const sockets = new Set<Socket>();
  const releases: (() => void)[] = [];
  let retain = true;
  let held = 0;
  let cancelsDone = 0;
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  const toBase = () => {
    const outgoing = connect(Number(target.port || "5432"), target.hostname);
    track(outgoing);
    return outgoing;
  };
  const server = createServer((incoming) => {
    track(incoming);
    let head = Buffer.alloc(0);
    const first = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      if (head.length < 8) return;
      const cancel = head.readInt32BE(4) === CANCEL_REQUEST_CODE;
      if (cancel && head.length < 16) return;
      incoming.off("data", first);
      const outgoing = toBase();
      incoming.on("close", () => outgoing.destroy());
      if (cancel) {
        outgoing.on("close", () => {
          cancelsDone += 1;
          incoming.destroy();
        });
        outgoing.write(head);
        return;
      }
      let answer = Buffer.alloc(0);
      let afterError = false;
      let holding = false;
      const kept: Buffer[] = [];
      outgoing.on("data", (data: Buffer) => {
        if (holding) {
          kept.push(data);
          return;
        }
        // Mensaje a mensaje: cada uno trae un byte con su clase y cuatro con su largo.
        answer = Buffer.concat([answer, data]);
        while (answer.length >= 5) {
          const size = 1 + answer.readInt32BE(1);
          if (answer.length < size) return;
          const kind = answer[0];
          if (kind === 0x5a && afterError && retain) {
            holding = true;
            held += 1;
            kept.push(answer);
            answer = Buffer.alloc(0);
            releases.push(() => {
              holding = false;
              held -= 1;
              for (const bytes of kept.splice(0)) incoming.write(bytes);
            });
            return;
          }
          afterError = kind === 0x45;
          incoming.write(answer.subarray(0, size));
          answer = answer.subarray(size);
        }
      });
      outgoing.on("close", () => incoming.destroy());
      outgoing.write(head);
      incoming.on("data", (data: Buffer) => outgoing.write(data));
    };
    incoming.on("data", first);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The relay has no port");
  const url = new URL(databaseUrl);
  url.hostname = "127.0.0.1";
  url.port = String(address.port);
  const cut = () => {
    for (const socket of sockets) socket.destroy();
  };
  cleanups.push(async () => {
    cut();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    url: url.toString(),
    held: () => held,
    release() {
      retain = false;
      for (const go of releases.splice(0)) go();
    },
    cut,
    cancelsDone: () => cancelsDone,
  };
}

describe("un pedido de corte que se pierde sin que se note (ADR 0134, de la revisión)", () => {
  it(
    "si el intermediario cierra el socket del pedido sin pasarlo, el retiro termina a su plazo y queda el aviso",
    async () => {
      const name = "plazo_tirado";
      const relay = await startCancelRelay(withName(t.url, name), "drop");
      const failed: string[] = [];
      const db = open(relay.url, {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
        onCancelFailed: (sourceMessage) => failed.push(sourceMessage),
      });
      const table = await takeTable();
      const insert = failure(db.execute(sql`insert into plazo_tomada values (1)`));
      await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(1), {
        timeout: TEST_MS,
      });
      await fireWhenArmed(SHORT_MS);
      expect(isStatementTimeout(await insert)).toBe(true);
      // El pedido se ve entregado (el otro lado cerró su socket), así que el plazo de entregarlo
      // no vence. La sentencia sigue esperando la tabla: el cierre no tiene respuesta.
      await fireWhenArmed(CLOSE_MS);
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(relay.dropped()).toBe(1);
      expect(relay.passed()).toBe(0);
      // Lo que corría sigue en el servidor, y queda dicho.
      expect(failed).toEqual(["the server did not release the connection in time"]);
      expect(await onServer(name)).toBe(1);
      await table.free();
      await vi.waitFor(async () => expect(await onServer(name)).toBe(0), { timeout: TEST_MS });
    },
    TEST_MS,
  );
});

describe("la fila de una conexión con plazo, cuando la base contesta con un error (ADR 0134, de la revisión)", () => {
  it(
    "la que espera detrás de una que falló no sale detrás del corte, aunque el aviso de lista llegue después",
    async () => {
      const name = "plazo_aviso";
      const relay = await startReadyRelay(withName(t.url, name));
      const db = open(relay.url, {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const client = await db.$client.connect();
      const first = failure(client.query("select 1/0"));
      const second = failure(client.query("insert into plazo_tomada values (2)"));
      // El error de la primera llegó, y el aviso de que la base está lista sigue en el camino.
      expect(await first).toMatchObject({ code: "22012" });
      await vi.waitFor(() => expect(relay.held()).toBe(1), { timeout: TEST_MS });
      // Vence el plazo de la segunda: falla con el error del plazo, y el pool pide el corte.
      await fireWhenArmed(SHORT_MS);
      expect(isStatementTimeout(await second)).toBe(true);
      client.release();
      await vi.waitFor(() => expect(relay.cancelsDone()).toBe(1), { timeout: TEST_MS });
      // El aviso llega ahora, después del corte: la segunda ya respondió con error y no sale.
      relay.release();
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(await onServer(name)).toBe(0);
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "si la conexión se cae antes del aviso de lista, la que espera falla al tiro, sin esperar su plazo",
    async () => {
      const name = "plazo_aviso_caida";
      const relay = await startReadyRelay(withName(t.url, name));
      const db = open(relay.url, {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const client = await db.$client.connect();
      const first = failure(client.query("select 1/0"));
      const second = failure(client.query("insert into plazo_tomada values (2)"));
      expect(await first).toMatchObject({ code: "22012" });
      await vi.waitFor(() => expect(relay.held()).toBe(1), { timeout: TEST_MS });
      relay.cut();
      // Ningún plazo se soltó: falla porque la conexión terminó, no por su plazo.
      const error = await second;
      expect(error).toBeInstanceOf(Error);
      expect(isStatementTimeout(error)).toBe(false);
      client.release();
      expect(db.$client.totalCount).toBe(0);
      await vi.waitFor(async () => expect(await onServer(name)).toBe(0), { timeout: TEST_MS });
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "varias a la vez dentro de una transacción, y una falla con un error de la base: las demás salen sin esperar su plazo, y nada queda escrito",
    async () => {
      const name = "plazo_tx_error";
      const db = open(withName(t.url, name), {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      // Ningún plazo se suelta en esta prueba: si alguna quedara esperando su turno, se colgaría.
      const error = await failure(
        db.transaction(async (tx) => {
          await tx.execute(sql`insert into plazo_clave values (1)`);
          await Promise.all([
            tx.execute(sql`select 1/0`),
            tx.execute(sql`insert into plazo_clave values (2)`),
            tx.execute(sql`insert into plazo_clave values (3)`),
          ]);
        }),
      );
      expect(isStatementTimeout(error)).toBe(false);
      // La conexión sigue sana: vuelve al pool y atiende lo que sigue, también varias a la vez.
      await db.transaction(async (tx) => {
        await Promise.all([
          tx.execute(sql`insert into plazo_clave values (4)`),
          tx.execute(sql`insert into plazo_clave values (5)`),
        ]);
      });
      expect(db.$client.totalCount).toBe(1);
      expect(await numbers("plazo_clave")).toEqual([4, 5]);
    },
    TEST_MS,
  );
});

describe("la red muerta: el servidor suelta solo al cliente que se fue (ADR 0134)", () => {
  async function keepingProxy(url: string): Promise<StallingProxy> {
    const proxy = await startStallingProxy(url, { keepServerOpen: true });
    cleanups.push(() => proxy.close());
    return proxy;
  }

  it("el intermediario de la red muerta no le pasa el cierre a la base", async () => {
    const name = "plazo_sin_cierre";
    const proxy = await keepingProxy(withName(t.url, name));
    const client = new Client({ connectionString: proxy.url });
    client.on("error", () => {});
    await client.connect();
    await client.query("select 1");
    client.connection.stream.destroy();
    await vi.waitFor(() => expect(proxy.counts().closedByClient).toBe(1), { timeout: TEST_MS });
    // La base no se enteró: la sesión sigue ahí. Al cerrar el intermediario, se va.
    expect(await onServer(name)).toBe(1);
    await proxy.close();
    await vi.waitFor(async () => expect(await onServer(name)).toBe(0), { timeout: TEST_MS });
  });

  it(
    "una transacción cortada cuya red murió no deja su sesión con los candados tomados: la base la corta sola y nada queda escrito",
    async () => {
      const name = "plazo_red_muerta";
      const other = "plazo_red_otra";
      const proxy = await keepingProxy(withName(t.url, name));
      const db = open(proxy.url, {
        poolMax: 1,
        queryTimeoutMs: SHORT_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
        // En este pool ninguna transacción sana queda quieta: la que se corta va entera en una
        // sola ida a la base, y espera la tabla tomada (activa, no quieta) hasta que se corta.
        idleInTransactionTimeoutMs: 1_000,
      });
      const direct = open(withName(t.url, other), {
        poolMax: 1,
        queryTimeoutMs: OTHER_MS,
        cancelTimeoutMs: CANCEL_MS,
        closeTimeoutMs: CLOSE_MS,
      });
      const table = await takeTable();

      // Una transacción escribe la llave 1 y espera la tabla tomada, con la llave tomada.
      const held = await db.$client.connect();
      const cut = failure(
        held.query(
          "begin; insert into plazo_clave values (1); insert into plazo_tomada values (1)",
        ),
      );
      await vi.waitFor(async () => expect(await waitingForLock(name)).toBe(1), {
        timeout: TEST_MS,
      });
      // Otra parte de la app escribe la misma llave, suelta: espera a la primera, y se corta a su
      // plazo. Su pedido de corte llega (va directo), y no queda escrita.
      const loose = failure(direct.execute(sql`insert into plazo_clave values (1)`));
      await vi.waitFor(async () => expect(await waitingForLock(other)).toBe(1), {
        timeout: TEST_MS,
      });
      await fireWhenArmed(OTHER_MS);
      expect(isStatementTimeout(await loose)).toBe(true);
      await vi.waitFor(() => expect(direct.$client.totalCount).toBe(0), { timeout: TEST_MS });
      expect(await onServer(other)).toBe(0);

      // La red de la primera muere: nada pasa por su conexión, y su cierre no le llega a la base.
      proxy.stall();
      await fireWhenArmed(SHORT_MS);
      expect(isStatementTimeout(await cut)).toBe(true);
      held.release();
      // El cierre no tiene respuesta: a su plazo, el pool corta su lado y suelta el lugar. (Si la
      // base ya cortó la sesión por su plazo ocioso, su cierre llegó y no hay plazo que soltar.)
      await clock.until((armed) => armed.includes(CLOSE_MS) || db.$client.totalCount === 0);
      clock.fire(CLOSE_MS);
      await vi.waitFor(() => expect(db.$client.totalCount).toBe(0), { timeout: TEST_MS });

      // La sesión quedó en la base, quieta en su transacción y con la llave tomada. La base la
      // corta sola por el plazo ocioso de la sesión, y deshace su transacción.
      await vi.waitFor(async () => expect(await onServer(name)).toBe(0), { timeout: TEST_MS });
      await table.free();
      expect(await numbers("plazo_clave")).toEqual([]);
      expect(await numbers("plazo_tomada")).toEqual([]);
    },
    TEST_MS,
  );
});

describe("la sesión de cada conexión (ADR 0134)", () => {
  async function settingsOf(db: Database): Promise<Record<string, string>> {
    const result = await db.execute<{ name: string; setting: string }>(
      sql`select name, setting from pg_settings
          where name in ('idle_in_transaction_session_timeout', 'tcp_keepalives_idle',
                         'tcp_keepalives_interval', 'tcp_keepalives_count')`,
    );
    return Object.fromEntries(result.rows.map((row) => [row.name, row.setting]));
  }

  it("le dice al servidor cuándo soltar a un cliente que se fue: por omisión y con otro plazo ocioso", async () => {
    // La base de prueba entra por la red (TCP): por un archivo de conexión local, el servidor
    // ignora las señales de vida y las muestra en 0.
    expect(await settingsOf(open(t.url, { poolMax: 1 }))).toEqual({
      idle_in_transaction_session_timeout: "60000",
      tcp_keepalives_idle: "30",
      tcp_keepalives_interval: "10",
      tcp_keepalives_count: "3",
    });
    const other = await settingsOf(open(t.url, { poolMax: 1, idleInTransactionTimeoutMs: 1234 }));
    expect(other.idle_in_transaction_session_timeout).toBe("1234");
  });
});
