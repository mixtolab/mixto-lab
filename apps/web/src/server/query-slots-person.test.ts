/**
 * Los topes por persona del reparto de lugares (tarea 24 de F1, ADR 0114), con la base de verdad.
 * Cada "instancia" es una conexión propia a la misma base: lo que se cuenta vive en las filas.
 *
 * Ninguna prueba mide tiempo: esperan hechos (filas en la cola, un lugar tomado) y el plazo de la
 * prueba es solo una guarda contra un cuelgue (ADR 0042 y 0092).
 */
import { isAppError, uuidv7 } from "@mixto/core";
import { closeDatabase, connection, createDatabase, type Database, querySlot } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  acquireSlot,
  backgroundShare,
  LOCK_WAIT_MS,
  personShareOnConnection,
  type Slot,
  type SlotOptions,
  type SlotPolicy,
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
});
afterAll(async () => {
  await closeDatabase(other);
  await t?.drop();
});

const policy = (over: Partial<SlotPolicy> = {}): SlotPolicy => ({
  maxConcurrent: 4,
  maxWaiting: 16,
  maxWaitMs: 60_000,
  maxPerPerson: 6,
  maxWaitingPerPerson: 8,
  ...over,
});

async function person(): Promise<string> {
  return (await insertUser(db, `p-${uuidv7()}@ejemplo.test`)).id;
}

async function newConnection(): Promise<string> {
  const id = uuidv7();
  await db.insert(connection).values({
    id,
    workspaceId,
    name: `Fuente ${uuidv7()}`,
    connectorId: "memory-sql",
    settingsVersion: 1,
    config: {},
  });
  return id;
}

const options = (userId: string, over: Partial<SlotOptions> = {}): SlotOptions => ({
  userId,
  holdMs: 60_000,
  wait: false,
  ...over,
});

const need = (slot: Slot | null): Slot => {
  if (slot === null) throw new Error("no slot was given");
  return slot;
};

const rowsOf = (connectionId: string) =>
  db.select().from(querySlot).where(eq(querySlot.connectionId, connectionId));
const runningOf = async (connectionId: string) =>
  (await rowsOf(connectionId)).filter((row) => row.state === "running");

/**
 * Una espera que solo vuelve cuando la prueba la despierta (o se activa la señal). Recuerda los
 * avisos: si la prueba despierta antes de que la petición llegue a dormir, la espera vuelve en
 * seguida y ningún aviso se pierde. Una por petición.
 */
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
        // Una señal que ya se activó no avisa otra vez: la espera vuelve en seguida.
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

/** Espera el hecho: que la conexión tenga esas filas `waiting` (el plazo de la prueba la corta). */
async function untilWaiting(connectionId: string, count: number, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    if ((await rowsOf(connectionId)).filter((row) => row.state === "waiting").length === count)
      return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (e: unknown) => e,
  );

describe("las reglas, como funciones", () => {
  it("una persona ocupa a lo más el tope menos 1 si el tope es 3 o más", () => {
    expect([1, 2, 3, 4, 8].map(personShareOnConnection)).toEqual([1, 2, 2, 3, 7]);
  });
  it("el segundo plano tiene la mitad hacia abajo, y uno como mínimo", () => {
    expect([1, 2, 3, 4, 5, 8].map(backgroundShare)).toEqual([1, 1, 1, 2, 2, 4]);
  });
});

describe("P2: nunca más de N consultas de una persona, en todas sus conexiones", () => {
  it("el tope cuenta lo que tiene en otras conexiones, y otra persona no se ve afectada", async () => {
    const [a, b, c] = await Promise.all([newConnection(), newConnection(), newConnection()]);
    const ana = await person();
    const beto = await person();
    const p = policy({ maxPerPerson: 2 });
    need(await acquireSlot(db, a as string, p, options(ana)));
    need(await acquireSlot(other, b as string, p, options(ana)));
    let blocked: string | null = null;
    const third = await acquireSlot(
      db,
      c as string,
      p,
      options(ana, { explain: (why) => (blocked = why) }),
    );
    expect(third).toBeNull();
    expect(blocked).toBe("person");
    // La conexión `c` está libre: otra persona entra.
    need(await acquireSlot(db, c as string, p, options(beto)));
  });

  it("en el borde, con muchos pedidos a la vez de dos instancias, no pasa de su tope", async () => {
    const connections = await Promise.all(Array.from({ length: 6 }, () => newConnection()));
    const ana = await person();
    const p = policy({ maxPerPerson: 2, maxConcurrent: 8 });
    for (let round = 0; round < 3; round++) {
      const taken = await Promise.all(
        Array.from({ length: 24 }, (_, i) =>
          acquireSlot(i % 2 === 0 ? db : other, connections[i % 6] as string, p, options(ana)),
        ),
      );
      expect(taken.filter((slot) => slot !== null)).toHaveLength(2);
      const rows = await db
        .select()
        .from(querySlot)
        .where(sql`user_id = ${ana} and state = 'running'`);
      expect(rows).toHaveLength(2);
      for (const slot of taken) await slot?.release();
    }
  });

  it("al soltar uno, la persona vuelve a poder", async () => {
    const [a, b] = await Promise.all([newConnection(), newConnection()]);
    const ana = await person();
    const p = policy({ maxPerPerson: 1 });
    const first = need(await acquireSlot(db, a as string, p, options(ana)));
    expect(await acquireSlot(db, b as string, p, options(ana))).toBeNull();
    await first.release();
    need(await acquireSlot(db, b as string, p, options(ana)));
  });

  it("un lugar vencido en otra conexión no cuenta", async () => {
    const [a, b] = await Promise.all([newConnection(), newConnection()]);
    const ana = await person();
    const p = policy({ maxPerPerson: 1 });
    need(await acquireSlot(db, a as string, p, options(ana, { holdMs: 1 })));
    // Se adelanta el vencimiento con SQL, no durmiendo.
    await db.execute(sql`update query_slot set expires_at = now() - interval '1 second'`);
    // El lugar vencido de `a` no cuenta: la persona toma el suyo en `b` con su tope de uno.
    const second = await acquireSlot(db, b as string, p, options(ana));
    expect(second).not.toBeNull();
    const vigentes = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from query_slot
          where user_id = ${ana} and state = 'running' and expires_at > now()`,
    );
    expect(vigentes.rows[0]?.n).toBe(1);
    // Y su tope sigue valiendo para lo vigente: un segundo lugar vigente ya no cabe.
    const c = await newConnection();
    expect(await acquireSlot(db, c, p, options(ana))).toBeNull();
  });

  it("un tope por persona mayor que el de la conexión no es un error: manda el menor", async () => {
    const a = await newConnection();
    const p = policy({ maxConcurrent: 2, maxPerPerson: 50 });
    const ana = await person();
    const beto = await person();
    need(await acquireSlot(db, a, p, options(ana)));
    need(await acquireSlot(db, a, p, options(beto)));
    expect(await acquireSlot(db, a, p, options(ana))).toBeNull();
  });

  it("lo de segundo plano no cuenta para el tope de la persona", async () => {
    const [a, b] = await Promise.all([newConnection(), newConnection()]);
    const ana = await person();
    const p = policy({ maxPerPerson: 1 });
    // Un lugar de segundo plano, y aun así su único lugar de primer plano cabe.
    expect(
      await acquireSlot(db, a as string, p, options(ana, { background: true })),
    ).not.toBeNull();
    expect(await acquireSlot(db, b as string, p, options(ana))).not.toBeNull();
    // Y lo de primer plano de la persona no le quita su lugar al segundo plano de otra conexión.
    const c = await newConnection();
    expect(await acquireSlot(db, c, p, options(ana, { background: true }))).not.toBeNull();
    // El tope sigue valiendo para lo de primer plano: un segundo ya no cabe.
    const d = await newConnection();
    expect(await acquireSlot(db, d, p, options(ana))).toBeNull();
    const personal = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from query_slot
          where user_id = ${ana} and state = 'running' and not background`,
    );
    expect(personal.rows[0]?.n).toBe(1);
  });
});

describe("P4: una persona no ocupa la conexión entera", () => {
  it("con tope 3 o más, una persona ocupa a lo más el tope menos 1: queda un lugar para otra", async () => {
    for (const cap of [3, 4, 8]) {
      const c = await newConnection();
      const ana = await person();
      const beto = await person();
      const p = policy({ maxConcurrent: cap, maxPerPerson: 100 });
      for (let i = 0; i < cap - 1; i++) need(await acquireSlot(db, c, p, options(ana)));
      let why: string | null = null;
      expect(
        await acquireSlot(db, c, p, options(ana, { explain: (block) => (why = block) })),
      ).toBeNull();
      expect(why).toBe("person");
      // El que queda es de otra persona.
      need(await acquireSlot(db, c, p, options(beto)));
      expect((await runningOf(c)).length).toBe(cap);
    }
  });

  it("con tope 1 o 2 no hay reserva: una persona puede ocupar la conexión entera", async () => {
    for (const cap of [1, 2]) {
      const c = await newConnection();
      const ana = await person();
      const p = policy({ maxConcurrent: cap, maxPerPerson: 100 });
      for (let i = 0; i < cap; i++) need(await acquireSlot(db, c, p, options(ana)));
      expect((await runningOf(c)).length).toBe(cap);
    }
  });

  it("el que sigue es el que lleva menos lugares de su persona en la conexión, no el que llegó primero", async ({
    signal,
  }) => {
    const c = await newConnection();
    const ana = await person();
    const beto = await person();
    const p = policy({ maxConcurrent: 4, maxPerPerson: 100 });
    const lugares = [
      need(await acquireSlot(db, c, p, options(ana))),
      need(await acquireSlot(db, c, p, options(ana))),
      need(await acquireSlot(db, c, p, options(beto))),
      need(await acquireSlot(db, c, p, options(beto))),
    ];
    // Ana llega primero a la cola; Beto, después. Los dos llevan 2 lugares.
    const stop = new AbortController();
    const ends = AbortSignal.any([signal, stop.signal]);
    const waitA = waker();
    const waitB = waker();
    const inA = acquireSlot(
      db,
      c,
      p,
      options(ana, { wait: true, signal: ends, sleep: waitA.sleep }),
    );
    await untilWaiting(c, 1, signal);
    const inB = acquireSlot(
      other,
      c,
      p,
      options(beto, { wait: true, signal: ends, sleep: waitB.sleep }),
    );
    await untilWaiting(c, 2, signal);
    // Beto suelta uno: ahora Beto lleva 1 y Ana 2. Aunque Ana llegó antes, le toca a Beto.
    await (lugares[2] as Slot).release();
    waitA.wake();
    waitB.wake();
    const got = await inB;
    expect(got).not.toBeNull();
    expect((await rowsOf(c)).filter((row) => row.state === "waiting")).toHaveLength(1);
    expect((await runningOf(c)).filter((row) => row.userId === ana)).toHaveLength(2);
    // Con la misma cuenta, el que llegó primero: Ana suelta uno de los suyos y Ana, con 1, sigue
    // teniendo menos que Beto (que tiene 2): le toca a Ana.
    await (lugares[0] as Slot).release();
    waitA.wake();
    expect(await inA).not.toBeNull();
    stop.abort();
    await got?.release();
  });

  it("con la misma cuenta de lugares, el que llegó primero", async ({ signal }) => {
    const c = await newConnection();
    const [one, two, three] = [await person(), await person(), await person()];
    const p = policy({ maxConcurrent: 1 });
    const taken = need(await acquireSlot(db, c, p, options(three)));
    const stop = new AbortController();
    const ends = AbortSignal.any([signal, stop.signal]);
    const w1 = waker();
    const w2 = waker();
    const first = acquireSlot(
      db,
      c,
      p,
      options(one, { wait: true, signal: ends, sleep: w1.sleep }),
    );
    await untilWaiting(c, 1, signal);
    const second = acquireSlot(
      other,
      c,
      p,
      options(two, { wait: true, signal: ends, sleep: w2.sleep }),
    );
    await untilWaiting(c, 2, signal);
    await taken.release();
    // Despierta primero al segundo: no le toca, y el primero recibe el lugar.
    w2.wake();
    w1.wake();
    expect(await first).not.toBeNull();
    stop.abort();
    await second.catch(() => {});
  });

  it("quien espera y su persona está en su tope no frena a los que esperan detrás", async ({
    signal,
  }) => {
    const [x, y] = await Promise.all([newConnection(), newConnection()]);
    const ana = await person();
    const beto = await person();
    // `x` tiene un solo lugar: desde que toma lugar quien está entre los primeros
    // libres, y no solo el primero, con cuatro lugares libres Beto entraba aunque el asiento de Ana
    // retuviera uno, y la prueba no veía la regla rota.
    const p = policy({ maxConcurrent: 1, maxPerPerson: 1 });
    // Ana ocupa su único lugar en `y`; en `x` pide otro: espera por su propio tope, no por la
    // conexión, que tiene su lugar libre.
    need(await acquireSlot(db, y as string, p, options(ana)));
    const stop = new AbortController();
    const ends = AbortSignal.any([signal, stop.signal]);
    const waiting = acquireSlot(db, x as string, p, options(ana, { wait: true, signal: ends }));
    await untilWaiting(x as string, 1, signal);
    // Beto llega después y la conexión tiene lugar: entra sin esperar a Ana.
    const betos = await acquireSlot(other, x as string, p, options(beto));
    expect(betos).not.toBeNull();
    // Ana sigue esperando (su persona está en su tope) y el lugar corriendo en `x` es el de Beto.
    expect((await rowsOf(x as string)).map((row) => [row.userId, row.state]).sort()).toEqual(
      [
        [ana, "waiting"],
        [beto, "running"],
      ].sort(),
    );
    stop.abort();
    await waiting.catch(() => {});
  });
});

describe("P3: una persona no se queda con la cola de una conexión", () => {
  it("pasado su tope en la cola, se rechaza como person_busy; otra persona sigue entrando", async ({
    signal,
  }) => {
    const c = await newConnection();
    const ana = await person();
    const beto = await person();
    const p = policy({ maxConcurrent: 1, maxWaiting: 4, maxWaitingPerPerson: 2 });
    const stop = new AbortController();
    const ends = AbortSignal.any([signal, stop.signal]);
    need(await acquireSlot(db, c, p, options(beto)));
    const queued = [0, 1].map(() =>
      acquireSlot(db, c, p, options(ana, { wait: true, signal: ends, sleep: waker().sleep })),
    );
    await untilWaiting(c, 2, signal);
    const failure = await failureOf(
      acquireSlot(db, c, p, options(ana, { wait: true, signal: ends })),
    );
    expect(isAppError(failure) && failure.code).toBe("rate_limited");
    expect(isAppError(failure) && failure.details).toMatchObject({
      reason: "person_busy",
      cause: "person_full",
      maxWaitingPerPerson: 2,
    });
    // La cola de la conexión tiene lugar (2 de 4): otra persona entra a ella.
    const gamma = await person();
    const other1 = acquireSlot(
      other,
      c,
      p,
      options(gamma, { wait: true, signal: ends, sleep: waker().sleep }),
    );
    await untilWaiting(c, 3, signal);
    stop.abort();
    await Promise.all([...queued, other1].map((promise) => promise.catch(() => {})));
  });

  it("lo de segundo plano en la cola no cuenta para el tope de la persona", async ({ signal }) => {
    const c = await newConnection();
    const ana = await person();
    const beto = await person();
    const p = policy({ maxConcurrent: 1, maxWaiting: 4, maxWaitingPerPerson: 1 });
    const stop = new AbortController();
    const ends = AbortSignal.any([signal, stop.signal]);
    need(await acquireSlot(db, c, p, options(beto)));
    const first = acquireSlot(
      db,
      c,
      p,
      options(ana, { wait: true, signal: ends, sleep: waker().sleep }),
    );
    await untilWaiting(c, 1, signal);
    const background = acquireSlot(
      other,
      c,
      p,
      options(ana, { wait: true, background: true, signal: ends, sleep: waker().sleep }),
    );
    await untilWaiting(c, 2, signal);
    // Las dos esperan en la cola, con el tope de Ana en la cola de uno: la de segundo plano no se
    // contó, no se rechazó como `person_busy`.
    expect(
      (await rowsOf(c)).filter((row) => row.userId === ana && row.state === "waiting"),
    ).toHaveLength(2);
    stop.abort();
    const outcomes = await Promise.all([first, background].map(failureOf));
    for (const outcome of outcomes) {
      expect(isAppError(outcome) && outcome.details.reason).toBe("cancelled");
    }
  });

  it("si el plazo se acaba porque su persona estaba en su tope, el rechazo es person_busy", async () => {
    const [x, y] = await Promise.all([newConnection(), newConnection()]);
    const ana = await person();
    const p = policy({ maxPerPerson: 1, maxWaitMs: 150 });
    need(await acquireSlot(db, y as string, p, options(ana)));
    const failure = await failureOf(acquireSlot(db, x as string, p, options(ana, { wait: true })));
    expect(isAppError(failure) && failure.code).toBe("rate_limited");
    expect(isAppError(failure) && failure.details).toMatchObject({
      reason: "person_busy",
      cause: "queue_timeout",
    });
    // No deja su turno en la cola.
    expect(await rowsOf(x as string)).toHaveLength(0);
  });
});

describe("P8: el segundo plano no ocupa más de la mitad de la conexión", () => {
  it("con tope 4, dos de segundo plano y el resto queda para quien lo pide", async () => {
    const c = await newConnection();
    const [a, b, d, e] = [await person(), await person(), await person(), await person()];
    const p = policy({ maxConcurrent: 4 });
    need(await acquireSlot(db, c, p, options(a, { background: true })));
    need(await acquireSlot(db, c, p, options(b, { background: true })));
    let why: string | null = null;
    expect(
      await acquireSlot(
        db,
        c,
        p,
        options(d, { background: true, explain: (block) => (why = block) }),
      ),
    ).toBeNull();
    expect(why).toBe("connection");
    // Lo de primer plano entra en los dos que quedan.
    need(await acquireSlot(db, c, p, options(d)));
    need(await acquireSlot(db, c, p, options(e)));
    expect((await runningOf(c)).length).toBe(4);
  });

  it("con tope 1, el segundo plano toma el único lugar si nadie llegó antes, y quien llega después espera", async () => {
    const c = await newConnection();
    const ana = await person();
    const beto = await person();
    const p = policy({ maxConcurrent: 1 });
    const bg = need(await acquireSlot(db, c, p, options(ana, { background: true })));
    expect(await acquireSlot(db, c, p, options(beto))).toBeNull();
    await bg.release();
    need(await acquireSlot(db, c, p, options(beto)));
  });

  it("una consulta larga que llegó antes que las que esperan pasa delante de ellas", async ({
    signal,
  }) => {
    const c = await newConnection();
    const ana = await person();
    const beto = await person();
    const gamma = await person();
    const p = policy({ maxConcurrent: 1, maxWaiting: 4 });
    const held = need(await acquireSlot(db, c, p, options(gamma)));
    const arrived = new Date(Date.now() - 60_000);
    const stop = new AbortController();
    const ends = AbortSignal.any([signal, stop.signal]);
    // Beto espera en la cola de la conexión; Ana pide sin esperar (la cola de consultas largas),
    // pero lleva más tiempo pidiendo.
    const w = waker();
    const waiting = acquireSlot(
      db,
      c,
      p,
      options(beto, { wait: true, signal: ends, sleep: w.sleep }),
    );
    await untilWaiting(c, 1, signal);
    await held.release();
    // Sin su hora de llegada, Ana va detrás de Beto: no hay lugar para ella.
    expect(await acquireSlot(db, c, p, options(ana))).toBeNull();
    // Con ella, va antes que él.
    const got = await acquireSlot(db, c, p, options(ana, { arrivedAt: arrived }));
    expect(got).not.toBeNull();
    stop.abort();
    await waiting.catch(() => {});
  });
});

describe("pista 3: dos instancias con topes distintos", () => {
  it("vale el menor entre el propio y el de las filas vivas", async () => {
    const c = await newConnection();
    const people = [await person(), await person(), await person(), await person()];
    const strict = policy({ maxConcurrent: 2, maxPerPerson: 100 });
    const lenient = policy({ maxConcurrent: 5, maxPerPerson: 100 });
    need(await acquireSlot(db, c, strict, options(people[0] as string)));
    need(await acquireSlot(other, c, lenient, options(people[1] as string)));
    // Hay dos corriendo y la fila estricta dice 2: la floja no pasa de ahí.
    expect(await acquireSlot(other, c, lenient, options(people[2] as string))).toBeNull();
    expect(await acquireSlot(db, c, strict, options(people[3] as string))).toBeNull();
    expect(await runningOf(c)).toHaveLength(2);
  });

  it("subir la configuración surte efecto cuando ya no hay filas con el tope viejo", async () => {
    const c = await newConnection();
    const people = await Promise.all([1, 2, 3, 4, 5].map(() => person()));
    const old = policy({ maxConcurrent: 2, maxPerPerson: 100 });
    const raised = policy({ maxConcurrent: 5, maxPerPerson: 100 });
    const slot = need(await acquireSlot(db, c, old, options(people[0] as string)));
    await slot.release();
    const taken = [];
    for (const userId of people) taken.push(await acquireSlot(db, c, raised, options(userId)));
    expect(taken.filter((s) => s !== null)).toHaveLength(5);
  });

  it("avisa que los topes no coinciden, una vez por conexión y por minuto", async () => {
    const c = await newConnection();
    const [a, b, d] = [await person(), await person(), await person()];
    const warn = vi.fn();
    need(await acquireSlot(db, c, policy({ maxConcurrent: 3 }), options(a)));
    await acquireSlot(other, c, policy({ maxConcurrent: 5 }), options(b, { logger: { warn } }));
    await acquireSlot(other, c, policy({ maxConcurrent: 5 }), options(d, { logger: { warn } }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe("query.slots.policy_mismatch");
    expect(warn.mock.calls[0]?.[1]).toMatchObject({
      connectionId: c,
      own: { maxConcurrent: 5 },
      seen: { maxConcurrent: [3] },
    });
  });
});

describe("tomar el lugar y lo que se anota con él son una sola transacción", () => {
  it("si lo anotado falla, no queda el lugar", async () => {
    const c = await newConnection();
    const ana = await person();
    const failure = await failureOf(
      acquireSlot(
        db,
        c,
        policy(),
        options(ana, {
          onTaken: async () => {
            throw new Error("la nota falló");
          },
        }),
      ),
    );
    expect(failure).toBeInstanceOf(Error);
    expect(await rowsOf(c)).toHaveLength(0);
  });

  it("con lo anotado en su sitio, el lugar y la nota quedan juntos", async () => {
    const c = await newConnection();
    const ana = await person();
    let seen: string | null = null;
    const slot = need(
      await acquireSlot(
        db,
        c,
        policy(),
        options(ana, {
          onTaken: async (tx, slotId) => {
            const [row] = await tx.select().from(querySlot).where(eq(querySlot.id, slotId));
            seen = row?.userId ?? null;
          },
        }),
      ),
    );
    // Dentro de la transacción ya se veía su fila.
    expect(seen).toBe(ana);
    expect(await runningOf(c)).toHaveLength(1);
    await slot.release();
  });
});

/** Una transacción abierta con sentencias, hasta que se cierra o se activa la señal de la prueba. */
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

describe("un candado que no se suelta nunca llega como otro error (punto 2)", () => {
  it("el reparto espera, reintenta y termina bien cuando el candado se suelta", async ({
    signal,
  }) => {
    const c = await newConnection();
    const ana = await person();
    // La primera vez que se pide un lugar, la persona se crea con su llave a `user`: un `for update`
    // ajeno sobre esa fila (que un perfil o un cambio de llave tomaría) frena esa inserción.
    const held = await holdOpen([`select id from "user" where id = '${ana}' for update`], signal);
    const before = slotCounters.contended;
    const taking = acquireSlot(db, c, policy({ maxWaitMs: 60_000 }), options(ana, { wait: true }));
    // El hecho que se espera: el paso se deshizo al menos una vez por el candado.
    for (;;) {
      signal.throwIfAborted();
      if (slotCounters.contended > before) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await held.close();
    const slot = await taking;
    expect(slot).not.toBeNull();
    expect(await runningOf(c)).toHaveLength(1);
  });

  it("si el candado no se suelta en todo el plazo, es rate_limited y no deja su turno", async ({
    signal,
  }) => {
    const c = await newConnection();
    const ana = await person();
    const held = await holdOpen([`select id from "user" where id = '${ana}' for update`], signal);
    try {
      const failure = await failureOf(
        acquireSlot(db, c, policy({ maxWaitMs: LOCK_WAIT_MS * 2 }), options(ana, { wait: true })),
      );
      expect(isAppError(failure) && failure.code).toBe("rate_limited");
      expect(await rowsOf(c)).toHaveLength(0);
    } finally {
      await held.close();
    }
  });

  it("la persona que no existe sale como not_found, no como un error de la base", async () => {
    const c = await newConnection();
    const failure = await failureOf(acquireSlot(db, c, policy(), options(uuidv7())));
    expect(isAppError(failure) && failure.code).toBe("not_found");
    expect(await rowsOf(c)).toHaveLength(0);
  });
});

describe("dos personas y dos conexiones, en los dos órdenes: sin interbloqueo", () => {
  it("nunca termina en 40P01 ni en un error que no sea de los de P5", async () => {
    const [x, y] = await Promise.all([newConnection(), newConnection()]);
    const people = await Promise.all([1, 2, 3, 4].map(() => person()));
    const p = policy({ maxConcurrent: 2, maxWaiting: 2, maxPerPerson: 1, maxWaitMs: 400 });
    const outcomes: unknown[] = [];
    await Promise.all(
      Array.from({ length: 80 }, async (_, i) => {
        const userId = people[i % people.length] as string;
        // La mitad pide primero `x` y después `y`, la otra mitad al revés.
        const order = i % 2 === 0 ? [x, y] : [y, x];
        const held: Slot[] = [];
        for (const id of order) {
          try {
            const slot = await acquireSlot(
              i % 3 === 0 ? other : db,
              id as string,
              p,
              options(userId, { wait: i % 4 !== 0 }),
            );
            if (slot !== null) held.push(slot);
          } catch (error) {
            outcomes.push(error);
          }
        }
        for (const slot of held) await slot.release();
      }),
    );
    for (const error of outcomes) {
      expect(isAppError(error) && error.code, String(error)).toBe("rate_limited");
    }
    expect(await runningOf(x as string)).toHaveLength(0);
    expect(await runningOf(y as string)).toHaveLength(0);
  }, 60_000);
});
