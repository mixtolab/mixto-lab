/**
 * The per-person caps of the slot distribution (task 24 of F1, ADR 0114), with the real database.
 * Each "instance" is a connection of its own to the same database: what is counted lives in the
 * rows.
 *
 * No test measures time: they wait for facts (rows in the queue, a slot taken) and the test
 * deadline is only a guard against a hang (ADR 0042 and 0092).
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
 * A wait that only returns when the test wakes it (or the signal is activated). It remembers the
 * notices: if the test wakes before the request gets to sleep, the wait returns at once and no
 * notice is lost. One per request.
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
        // A signal already activated does not notify again: the wait returns at once.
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

/** Waits for the fact: that the connection has those `waiting` rows (the test deadline cuts it). */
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
    // Connection `c` is free: another person gets in.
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
    // The expiry is moved forward with SQL, not by sleeping.
    await db.execute(sql`update query_slot set expires_at = now() - interval '1 second'`);
    // The expired slot of `a` does not count: the person takes theirs in `b` with their cap of one.
    const second = await acquireSlot(db, b as string, p, options(ana));
    expect(second).not.toBeNull();
    const vigentes = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from query_slot
          where user_id = ${ana} and state = 'running' and expires_at > now()`,
    );
    expect(vigentes.rows[0]?.n).toBe(1);
    // And their cap still counts for the current: a second current slot no longer fits.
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
    // One background slot, and even so their only foreground slot fits.
    expect(
      await acquireSlot(db, a as string, p, options(ana, { background: true })),
    ).not.toBeNull();
    expect(await acquireSlot(db, b as string, p, options(ana))).not.toBeNull();
    // And the person's foreground does not take their slot from the background of another
    // connection.
    const c = await newConnection();
    expect(await acquireSlot(db, c, p, options(ana, { background: true }))).not.toBeNull();
    // The cap still counts for the foreground: a second no longer fits.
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
      // The one left belongs to another person.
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
    // Ana arrives first at the queue; Beto, afterwards. Both hold 2 slots.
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
    // Beto releases one: now Beto holds 1 and Ana 2. Although Ana arrived earlier, it is Beto's
    // turn.
    await (lugares[2] as Slot).release();
    waitA.wake();
    waitB.wake();
    const got = await inB;
    expect(got).not.toBeNull();
    expect((await rowsOf(c)).filter((row) => row.state === "waiting")).toHaveLength(1);
    expect((await runningOf(c)).filter((row) => row.userId === ana)).toHaveLength(2);
    // With the same count, whoever arrived first: Ana releases one of theirs and Ana, with 1, still
    // has fewer than Beto (who has 2): it is Ana's turn.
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
    // Wakes the second first: it is not their turn, and the first receives the slot.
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
    // `x` has a single slot: since whoever is among the first free takes a slot, and not only the
    // first, with four free slots Beto got in even though Ana's seat held one, and the test did not
    // see the broken rule.
    const p = policy({ maxConcurrent: 1, maxPerPerson: 1 });
    // Ana occupies their only slot in `y`; in `x` they ask for another: they wait for their own
    // cap, not for the connection, which has its slot free.
    need(await acquireSlot(db, y as string, p, options(ana)));
    const stop = new AbortController();
    const ends = AbortSignal.any([signal, stop.signal]);
    const waiting = acquireSlot(db, x as string, p, options(ana, { wait: true, signal: ends }));
    await untilWaiting(x as string, 1, signal);
    // Beto arrives afterwards and the connection has room: gets in without waiting for Ana.
    const betos = await acquireSlot(other, x as string, p, options(beto));
    expect(betos).not.toBeNull();
    // Ana keeps waiting (their person is at their cap) and the slot running in `x` is Beto's.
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
    // The connection queue has room (2 of 4): another person gets into it.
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

  it("what a page asks for waits for room in the queue instead of being turned down (ADR 0460)", async ({
    signal,
  }) => {
    const c = await newConnection();
    const [ana, beto] = [await person(), await person()];
    const p = policy({ maxConcurrent: 1, maxWaiting: 4, maxWaitingPerPerson: 1 });
    const held = need(await acquireSlot(db, c, p, options(beto)));
    const page = { wait: true, patient: true, signal };
    // Six at once, with room for a single one waiting: one after the other, all of them get in.
    const asked = Array.from({ length: 6 }, async () => {
      const slot = need(await acquireSlot(db, c, p, options(ana, page)));
      await slot.release();
    });
    await untilWaiting(c, 1, signal);
    await held.release();
    await Promise.all(asked);
    // If the room does not come, it says so when the wait is over.
    const soon = { ...p, maxWaitMs: 150 };
    need(await acquireSlot(db, c, p, options(beto)));
    const stop = new AbortController();
    const first = acquireSlot(db, c, p, options(ana, { wait: true, signal: stop.signal }));
    await untilWaiting(c, 1, signal);
    const failure = await failureOf(acquireSlot(db, c, soon, options(ana, page)));
    expect(isAppError(failure) && failure.details).toMatchObject({
      reason: "person_busy",
      cause: "queue_timeout",
    });
    stop.abort();
    await failureOf(first);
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
    // Both wait in the queue, with Ana's queue cap at one: the background one was not counted, it
    // was not rejected as `person_busy`.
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
    // Does not leave their turn in the queue.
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
    // The foreground gets into the two left.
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
    // Beto waits in the connection queue; Ana asks without waiting (the long query queue), but has
    // been asking longer.
    const w = waker();
    const waiting = acquireSlot(
      db,
      c,
      p,
      options(beto, { wait: true, signal: ends, sleep: w.sleep }),
    );
    await untilWaiting(c, 1, signal);
    // Another instance releases it: here nobody calls Beto, who would take it (ADR 0480).
    await db.delete(querySlot).where(eq(querySlot.id, held.id));
    // Without their arrival time, Ana goes behind Beto: there is no slot for them.
    expect(await acquireSlot(db, c, p, options(ana))).toBeNull();
    // With it, they go before him.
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
    // There are two running and the strict queue says 2: the loose one does not go beyond.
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
    // Inside the transaction its row was already seen.
    expect(seen).toBe(ana);
    expect(await runningOf(c)).toHaveLength(1);
    await slot.release();
  });
});

/** An open transaction with statements, until it is closed or the test signal is activated. */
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
    // The first time a slot is asked, the person is created with their key to `user`: another's
    // `for update` on that row (which a profile or a key change would take) holds that insert.
    const held = await holdOpen([`select id from "user" where id = '${ana}' for update`], signal);
    const before = slotCounters.contended;
    const taking = acquireSlot(db, c, policy({ maxWaitMs: 60_000 }), options(ana, { wait: true }));
    // The fact waited for: the step was undone at least once because of the lock.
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
        // Half ask first for `x` and then `y`, the other half the other way round.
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
