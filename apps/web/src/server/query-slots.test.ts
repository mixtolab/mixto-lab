/**
 * Concurrency per connection (task 11 of F1), with the real database. Each "instance" is a
 * connection of its own to the same database: what is distributed lives in the rows, not in memory.
 */
import { isAppError, uuidv7 } from "@mixto/core";
import { closeDatabase, connection, createDatabase, type Database, querySlot } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireSlot,
  callWaiting,
  LOCK_WAIT_MS,
  pause,
  type SlotOptions,
  type SlotPolicy,
  WAITING_TTL_MS,
} from "./query-slots";
import { insertUser, insertWorkspace } from "./test-helpers";

let t: TestDatabase;
let db: Database;
let other: Database;
let connectionId: string;

// A wait of one minute: the tests that do not look at the clock must not fail because of it. With
// each database statement 120 ms slower (measured in the review), a 2 s wait made "lost its row"
// fail by `queue_timeout` and not by what it looks after. Those that do look after the queue wait
// set their own (`queue_timeout`, and the lock ones).
const POLICY: SlotPolicy = { maxConcurrent: 2, maxWaiting: 3, maxWaitMs: 60_000 };

// Since task 24 each request belongs to a person. These tests look after the connection cap and the
// queue order, not the person: each request is of a different person (as they were before, without
// an owner), so the per-person caps do not come into them. The person ones are in
// `query-slots-person.test.ts`.
const PEOPLE = 400;
let people: string[] = [];
let nextPerson = 0;
function hold(): SlotOptions {
  const userId = people[nextPerson++];
  if (userId === undefined) throw new Error("the test ran out of people");
  return { userId, holdMs: 60_000, wait: true };
}

/**
 * A notice of "a slot was released" for whoever waits in the queue: the test that wants to see
 * several handovers does not wait the product's 250 ms between one and another or poll without
 * stopping (each poll is one more statement on the connection row, and with a slow database it
 * delays everyone). Each wait comes out on the next notice, or at once if there was one since it
 * last looked at the queue (so none is lost), and in any case on the product's poll: the notice
 * only hurries, no result depends on it.
 */
function releases() {
  let generation = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    generation += 1;
    for (const wake of [...listeners]) wake();
  };
  /** The wait of a single request: it keeps count of the notices it already saw. */
  const sleepFor = (): NonNullable<SlotOptions["sleep"]> => {
    let seen = generation;
    return async (ms, signal) => {
      if (generation === seen) {
        let wake: () => void = () => {};
        const notified = new Promise<void>((resolve) => {
          wake = resolve;
        });
        listeners.add(wake);
        try {
          await Promise.race([notified, pause(ms, signal)]);
        } finally {
          listeners.delete(wake);
        }
      }
      seen = generation;
    };
  };
  return { notify, sleepFor };
}

/**
 * A wait that only ends when the signal is activated: it sees that the queue passes it and listens
 * to it.
 */
const untilAborted: NonNullable<SlotOptions["sleep"]> = (_ms, signal) =>
  new Promise<void>((resolve, reject) => {
    if (!signal) return reject(new Error("the queue slept without a signal"));
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });

/**
 * A signal that is activated when the test ends, by its deadline or by the failure of a check, or
 * when `stop` is activated: what the test left waiting (a queue, a loop) ends with it.
 */
function endsWith(signal: AbortSignal, stop: AbortController): AbortSignal {
  return AbortSignal.any([signal, stop.signal]);
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  other = createDatabase(t.url, { poolMax: 2 });
  people = [];
  for (let i = 0; i < PEOPLE; i++) {
    people.push((await insertUser(db, `persona-${i}-${uuidv7().slice(-6)}@ejemplo.test`)).id);
  }
});
afterAll(async () => {
  await closeDatabase(other);
  await t?.drop();
});

beforeEach(async () => {
  const workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  connectionId = uuidv7();
  await db.insert(connection).values({
    id: connectionId,
    workspaceId,
    name: "Tienda",
    connectorId: "memory-sql",
    settingsVersion: 1,
    config: {},
  });
});

const rowsOf = (id: string) =>
  db.select().from(querySlot).where(eq(querySlot.connectionId, id)).orderBy(querySlot.id);

/**
 * Waits for the fact, not a deadline: it returns when the connection has those `waiting` rows, or
 * exits with the test signal when this one is over (its deadline, or `stop`), so that the loop does
 * not go on afterwards. Before each test slept 100 or 150 ms with the real clock and assumed that
 * in that time the other request was already in the queue; with the machine loaded it was not
 * always (ADR 0042, point 3).
 */
async function untilWaiting(id: string, count: number, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    const waiting = (await rowsOf(id)).filter((row) => row.state === "waiting");
    if (waiting.length === count) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * Waits for `fact` while `queued` keeps waiting its turn. If `queued` ends earlier, that is what is
 * seen, however it ends: with its error, or **with a slot** that was not its turn. A bare race
 * (`Promise.race([fact, queued])`) took the fact as arrived when the request received the slot, and
 * the test went on as if nothing: whoever lost their row and skipped the cap passed green.
 */
function whileQueued(fact: Promise<void>, queued: Promise<unknown>): Promise<void> {
  const left = queued.then((value) => {
    throw new Error(
      `the request left the queue before the awaited fact: ${value === null ? "no slot" : "it took a slot"}`,
    );
  });
  return Promise.race([fact, left]);
}

async function need(slot: Awaited<ReturnType<typeof acquireSlot>>) {
  if (slot === null) throw new Error("expected a slot");
  return slot;
}

describe("lugares de una conexión", () => {
  it("da tantos lugares como el tope y suelta cada uno una sola vez", async () => {
    const a = await need(await acquireSlot(db, connectionId, POLICY, hold()));
    const b = await need(await acquireSlot(other, connectionId, POLICY, hold()));
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running", "running"]);
    await a.release();
    await a.release();
    expect(await rowsOf(connectionId)).toHaveLength(1);
    await b.release();
    expect(await rowsOf(connectionId)).toHaveLength(0);
  });

  it("sin lugar y sin espera devuelve nada, y no deja a nadie en la cola", async () => {
    const a = await need(
      await acquireSlot(db, connectionId, { ...POLICY, maxConcurrent: 1 }, hold()),
    );
    const none = await acquireSlot(
      db,
      connectionId,
      { ...POLICY, maxConcurrent: 1 },
      { ...hold(), holdMs: 1000, wait: false },
    );
    expect(none).toBeNull();
    expect(await rowsOf(connectionId)).toHaveLength(1);
    await a.release();
  });

  it("el que espera recibe el lugar apenas se suelta, en orden de llegada", async ({ signal }) => {
    const policy = { ...POLICY, maxConcurrent: 1 };
    const first = await need(await acquireSlot(db, connectionId, policy, hold()));
    const order: string[] = [];
    const freed = releases();
    // What the test leaves waiting (the two that wait, the loop below and the connection it has
    // taken) ends when it ends, successfully or not.
    const stop = new AbortController();
    const ends = endsWith(signal, stop);
    const waiter = (name: string, instance: Database) => {
      const run = acquireSlot(instance, connectionId, policy, {
        ...hold(),
        signal: ends,
        sleep: freed.sleepFor(),
      }).then(async (slot) => {
        order.push(name);
        await slot?.release();
        freed.notify();
      });
      // If the test fails before waiting for it, its cancellation is not left as an unhandled
      // rejection.
      run.catch(() => {});
      return run;
    };
    // The second has a database of its own, with a single connection, which the test occupies:
    // while it has it occupied it cannot look at the queue, so on the slot being released only the
    // third looks at it. Without this, who looks first was decided by the clock and the test passed
    // even if the third slipped in (what the 150 ms of sleep achieved before, without guarantee).
    const secondDb = createDatabase(t.url, { poolMax: 1 });
    try {
      const second = waiter("segundo", secondDb);
      await untilWaiting(connectionId, 1, ends);
      const busy = await secondDb.$client.connect();
      let busyReleased = false;
      const freeSecond = () => {
        if (!busyReleased) busy.release();
        busyReleased = true;
      };
      try {
        const third = waiter("tercero", other);
        await untilWaiting(connectionId, 2, ends);
        // The third one's turn is the last of the queue; each time it looks, it renews it. If it is
        // no longer waiting (it slipped in), `thirdTurn` returns `undefined`.
        const thirdId = (await rowsOf(connectionId))
          .filter((row) => row.state === "waiting")
          .at(-1)?.id;
        const thirdTurn = async () =>
          (await rowsOf(connectionId))
            .find((row) => row.id === thirdId && row.state === "waiting")
            ?.expiresAt.getTime();
        await first.release();
        freed.notify();
        // The third looks at the queue with the slot free and the second still unable: it has to
        // leave it, because it is not the first. Each time it looks, it renews its turn. The first
        // renewal after releasing may belong to a round that started before releasing; the second
        // already came from a round that started with the slot free.
        let renewals = 0;
        let last = await thirdTurn();
        while (renewals < 2) {
          const turn = await thirdTurn();
          if (turn !== last) {
            renewals += 1;
            last = turn;
          }
          // If the third slipped in, its row no longer waits: it exits and the checks say so.
          if (turn === undefined) break;
          ends.throwIfAborted();
          await new Promise((resolve) => setTimeout(resolve, 2));
        }
        expect(order).toEqual([]);
        expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual([
          "waiting",
          "waiting",
        ]);
        freeSecond();
        await Promise.all([second, third]);
      } finally {
        freeSecond();
      }
    } finally {
      stop.abort();
      await closeDatabase(secondDb);
    }
    expect(order).toEqual(["segundo", "tercero"]);
    expect(await rowsOf(connectionId)).toHaveLength(0);
  });

  it("con la cola llena responde 'demasiadas peticiones' sin esperar", async ({ signal }) => {
    // A wait of one minute: if the response waited, the test would end by its deadline first (how
    // long it took is not measured with the clock, which with the machine loaded is not stable).
    const policy = { ...POLICY, maxConcurrent: 1, maxWaiting: 1, maxWaitMs: 60_000 };
    const running = await need(await acquireSlot(db, connectionId, policy, hold()));
    const waiting = acquireSlot(db, connectionId, policy, { ...hold(), signal });
    waiting.catch(() => {});
    await untilWaiting(connectionId, 1, signal);
    // "Without waiting" is a fact and not a measure: every queue wait goes through the `sleep` it
    // receives, and whoever is rejected does not call it even once. Before it was asked to take
    // less than a second; afterwards, not to listen to the signal. Both things are asked: `pause`
    // is still at hand inside the queue, and a pause made with it alone does not go through
    // `sleep`, but does listen to the signal. Looking only at `sleep`, that pause passed green and
    // the earlier test saw it.
    const controller = new AbortController();
    const listened = vi.spyOn(controller.signal, "addEventListener");
    const slept = vi.fn(() => Promise.resolve());
    const failure = await acquireSlot(other, connectionId, policy, {
      ...hold(),
      signal: controller.signal,
      sleep: slept,
    }).catch((e: unknown) => e);
    expect(isAppError(failure) && failure.code).toBe("rate_limited");
    expect(isAppError(failure) && failure.details).toMatchObject({
      reason: "connection_busy",
      cause: "queue_full",
    });
    expect(slept).not.toHaveBeenCalled();
    expect(listened).not.toHaveBeenCalled();
    await running.release();
    await (await need(await waiting)).release();
  });

  it("si el turno no llega a tiempo, responde 'demasiadas peticiones' y deja su lugar en la cola", async () => {
    const policy = { ...POLICY, maxConcurrent: 1, maxWaitMs: 300 };
    const running = await need(await acquireSlot(db, connectionId, policy, hold()));
    const failure = await acquireSlot(db, connectionId, policy, hold()).catch((e: unknown) => e);
    expect(isAppError(failure) && failure.details).toMatchObject({ cause: "queue_timeout" });
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running"]);
    await running.release();
  });

  it("quien deja de esperar sale con 'cancelled' y deja su lugar", async ({ signal }) => {
    const policy = { ...POLICY, maxConcurrent: 1 };
    const running = await need(await acquireSlot(db, connectionId, policy, hold()));
    const controller = new AbortController();
    // Sleeps until the signal the queue passes it is activated: if the queue does not pass it, the
    // wait fails for that very reason and not for the deadline. Seeing that the default wait also
    // listens to it is the test of `pause`, further below.
    const waiting = acquireSlot(db, connectionId, policy, {
      ...hold(),
      signal: controller.signal,
      sleep: untilAborted,
    });
    // If the queue fails before waiting (for example, because it sleeps without listening to the
    // signal), its error is seen and not the test deadline.
    await whileQueued(untilWaiting(connectionId, 1, signal), waiting);
    controller.abort();
    const failure = await waiting.catch((e: unknown) => e);
    expect(isAppError(failure) && failure.details).toMatchObject({ reason: "cancelled" });
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running"]);
    await running.release();
  });

  it("un lugar de un proceso que se cayó vence solo", async () => {
    const policy = { ...POLICY, maxConcurrent: 1 };
    await need(await acquireSlot(db, connectionId, policy, hold()));
    await db.execute(sql`update query_slot set expires_at = now() - interval '1 second'`);
    const next = await need(
      await acquireSlot(db, connectionId, policy, { ...hold(), holdMs: 1000, wait: false }),
    );
    expect(await rowsOf(connectionId)).toHaveLength(1);
    await next.release();
  });

  it("con muchas peticiones a la vez nunca pasan más que el tope, entre dos instancias", async ({
    signal,
  }) => {
    // More requests than slots, all at once and between two instances: three take a slot and two
    // wait. What makes one too many visible is someone arriving or looking at the queue **with the
    // cap full**, and that is a fact the test waits for, not a stroke of the clock's luck. Before
    // the slots were released as soon as the cap filled, and whether someone looked right then was
    // decided by the poll and the number of requests: with the cap raised by one, the 12-request
    // test went red 10 of 10 and the 8 with notices one, 7 of 10. Now, each time the cap fills:
    //   1. nobody releases their slot until all those missing are in the queue (they arrived with the
    //      cap full) and each looked at the queue again (renewed their turn) with the cap full;
    //   2. then a single slot is released: the first of the queue receives it, the cap fills
    //      again with that handover inside and those left see it full again.
    // They are few requests on purpose: each look is a step under the connection lock, which is
    // what a slow database delays, and here no look is left to luck.
    const policy: SlotPolicy = { maxConcurrent: 3, maxWaiting: 40, maxWaitMs: 60_000 };
    const total = 5;
    const freed = releases();
    const stop = new AbortController();
    const ends = endsWith(signal, stop);
    let now = 0;
    let peak = 0;
    let started = 0;
    let done = 0;
    /**
     * The turn of each one that waits, with the database's exact time (it changes each time it
     * looks).
     */
    const turns = async () => {
      const found = await db.execute<{ id: string; expires: string }>(
        sql`select id, expires_at::text as expires from query_slot
            where connection_id = ${connectionId} and state = 'waiting'`,
      );
      return new Map(found.rows.map((row) => [row.id, row.expires]));
    };
    // The fact of each full cap, one for each number of missing requests (`pending`): it does not
    // repeat, because to fill again the cap has to start one more. The step that renews a turn runs
    // under the connection lock, after the step that filled the cap: what it saw is the full cap. A
    // turn that no longer waits received a slot with the cap full, and that is said by the check of
    // whoever received it. The notice hurries the look; without it it arrives all the same, with
    // the queue poll.
    const looked = new Map<number, Promise<void>>();
    const allLookedWhileFull = (pending: number) => {
      let fact = looked.get(pending);
      if (!fact) {
        fact = (async () => {
          await untilWaiting(connectionId, pending, ends);
          const before = await turns();
          freed.notify();
          for (;;) {
            ends.throwIfAborted();
            const after = await turns();
            if ([...before].every(([id, expires]) => after.get(id) !== expires)) return;
            await new Promise((resolve) => setTimeout(resolve, 2));
          }
        })();
        looked.set(pending, fact);
      }
      return fact;
    };
    try {
      await Promise.all(
        Array.from({ length: total }, async (_, index) => {
          const slot = await need(
            await acquireSlot(index % 2 === 0 ? db : other, connectionId, policy, {
              ...hold(),
              signal: ends,
              sleep: freed.sleepFor(),
            }),
          );
          try {
            now += 1;
            started += 1;
            peak = Math.max(peak, now);
            const inTable = (await rowsOf(connectionId)).filter(
              (r) => r.state === "running",
            ).length;
            expect(inTable).toBeLessThanOrEqual(3);
            // Each keeps their slot until there is nobody left to fill the cap (the queue at the
            // end) or until, with the cap full, those missing saw it full; and then only one
            // releases it: the others see the cap is no longer full and keep holding theirs. They
            // are facts, not deadlines: with a 20 ms clock, a loaded machine did not let two
            // coincide and the clash was never seen. If the fact does not arrive, the loop exits
            // with the end of the test and releases its slot.
            for (;;) {
              while (now < 3 && started < total) {
                ends.throwIfAborted();
                await new Promise((resolve) => setTimeout(resolve, 2));
              }
              if (started === total) break;
              await allLookedWhileFull(total - started);
              if (now === 3) break;
            }
            now -= 1;
            done += 1;
          } finally {
            await slot.release();
            freed.notify();
          }
        }),
      );
    } finally {
      stop.abort();
    }
    expect(done).toBe(total);
    // It reached the cap and never passed it.
    expect(peak).toBe(3);
    // And the full cap was looked at each time it filled: with two waiting and, after the first
    // handover, with one. If not, the test would have passed without looking at what it looks
    // after.
    expect([...looked.keys()]).toEqual([2, 1]);
    expect(await rowsOf(connectionId)).toHaveLength(0);
  });

  it("una conexión que no existe no tiene lugares", async () => {
    const failure = await acquireSlot(db, uuidv7(), POLICY, hold()).catch((e: unknown) => e);
    expect(isAppError(failure) && failure.code).toBe("not_found");
  });
});

describe("una cola que no se traba (revisión)", () => {
  it("quien se cayó esperando no deja a los demás detrás: su turno vence pronto aunque la espera sea larga", async ({
    signal,
  }) => {
    // The wait is one minute: much more than the test deadline, which is the only thing that cuts
    // it. Whoever waits their whole wait instead of receiving the slot makes it fail by deadline.
    const policy: SlotPolicy = { maxConcurrent: 1, maxWaiting: 3, maxWaitMs: 60_000 };
    expect(WAITING_TTL_MS).toBeLessThan(policy.maxWaitMs);
    const running = await need(await acquireSlot(db, connectionId, policy, hold()));
    /**
     * The turn that waits first and how long it has left, with the database clock (the one that
     * expires it).
     */
    const firstTurn = async () => {
      const found = await db.execute<{ id: string; expires: string; ms: number }>(
        sql`select id, expires_at::text as expires,
                   (extract(epoch from (expires_at - now())) * 1000)::float8 as ms
            from query_slot where state = 'waiting' and connection_id = ${connectionId}
            order by id limit 1`,
      );
      const turn = found.rows[0];
      if (!turn) throw new Error("expected a waiting turn");
      return turn;
    };
    // An instance gets in the queue and dies: its database stops responding and it does not get to
    // leave.
    const dying = createDatabase(t.url, { poolMax: 1 });
    let dead = false;
    const kill = async () => {
      if (dead) return;
      dead = true;
      await closeDatabase(dying);
    };
    const lost = acquireSlot(dying, connectionId, policy, hold()).catch((e: unknown) => e);
    let entered: Awaited<ReturnType<typeof firstTurn>>;
    try {
      await untilWaiting(connectionId, 1, signal);
      // On entering the queue, its turn lives at most `WAITING_TTL_MS`...
      entered = await firstTurn();
      expect(entered.ms).toBeLessThanOrEqual(WAITING_TTL_MS);
      // ...and also after renewing it. It dies with the turn already renewed at least once (the
      // fact is that its expiry changed, not that a while passed): a turn that on renewal lasted
      // what a slot lasts, or the whole wait, would leave those who come behind stopped.
      while ((await firstTurn()).expires === entered.expires) {
        // If the renewal never arrives, the test ends by its deadline and this wait with it.
        signal.throwIfAborted();
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    } finally {
      await kill();
    }
    await lost;
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running", "waiting"]);
    const abandoned = await firstTurn();
    expect(abandoned.id).toBe(entered.id);
    expect(abandoned.ms).toBeLessThanOrEqual(WAITING_TTL_MS);
    await running.release();

    // Whoever arrives afterwards gets behind the abandoned turn, with the connection already
    // free...
    const next = acquireSlot(other, connectionId, policy, { ...hold(), signal });
    await untilWaiting(connectionId, 2, signal);
    // ...and receives the slot as soon as that turn expires, without arriving again and without
    // exhausting their wait. The clock of that row is moved forward instead of sleeping 5 s with
    // the real clock.
    await db.execute(
      sql`update query_slot set expires_at = now() - interval '1 second' where id = ${abandoned.id}`,
    );
    const slot = await need(await next);
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running"]);
    await slot.release();
  });

  it("quien perdió su fila mientras esperaba vuelve a la cola en vez de fallar", async ({
    signal,
  }) => {
    const policy = { ...POLICY, maxConcurrent: 1 };
    const running = await need(await acquireSlot(db, connectionId, policy, hold()));
    const waiting = acquireSlot(other, connectionId, policy, { ...hold(), signal });
    waiting.catch(() => {});
    await untilWaiting(connectionId, 1, signal);
    // The cleanup took it as expired (for example, after a long pause of its process).
    await db.execute(sql`delete from query_slot where state = 'waiting'`);
    // That whoever was waiting has come back to the queue before releasing the slot. If instead it
    // fails (does not come back) or receives a slot with the connection full (skipped the cap),
    // that is seen and not the test deadline, nor a green.
    await whileQueued(untilWaiting(connectionId, 1, signal), waiting);
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running", "waiting"]);
    await running.release();
    const slot = await need(await waiting);
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running"]);
    await slot.release();
  });
});

/**
 * A transaction of another process that stays open with what it did until the test closes it. If
 * the test ends by its deadline (the code under test hung), `signal` closes it too: without that it
 * would stay taken and the test database could not be dropped.
 */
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

/** Waits for the fact: that some database statement is waiting for a lock. */
async function untilBlocked(signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    const found = await db.execute<{ waiting: number }>(
      sql`select count(*)::int as waiting from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if ((found.rows[0]?.waiting ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("el candado de la conexión no espera sin plazo", () => {
  it("una transacción abierta que inserta una fila que apunta a la conexión no frena el reparto", async ({
    signal,
  }) => {
    const held = await holdOpen(
      [
        `insert into query_person_lock (user_id) values ('${people[0]}') on conflict do nothing`,
        `insert into query_slot (id, connection_id, user_id, max_concurrent, max_per_person, state, expires_at)
         values ('${uuidv7()}', '${connectionId}', '${people[0]}', 2, 2, 'waiting', now() + interval '1 hour')`,
      ],
      signal,
    );
    try {
      // With the insert still uncommitted. Without a deadline of its own, this hangs and the test
      // deadline cuts it, not a clock the test measures.
      const slot = await need(await acquireSlot(db, connectionId, POLICY, hold()));
      expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running"]);
      await slot.release();
    } finally {
      await held.close();
    }
  });

  const LOCKERS = {
    "una transacción que tiene tomada la fila de la conexión": (id: string) =>
      `select id from connection where id = '${id}' for update`,
    "una transacción que cambia la fila de la conexión": (id: string) =>
      `update connection set name = 'Otro nombre' where id = '${id}'`,
  };
  for (const [name, locker] of Object.entries(LOCKERS)) {
    it(`con ${name}, vuelve como una espera vencida y no deja su turno`, async ({ signal }) => {
      const held = await holdOpen([locker(connectionId)], signal);
      try {
        // More than one stretch of waiting for the lock: the deadline is that of `maxWaitMs`, not
        // that of the stretch.
        const policy = { ...POLICY, maxWaitMs: LOCK_WAIT_MS * 2 };
        const failure = await acquireSlot(db, connectionId, policy, hold()).catch(
          (e: unknown) => e,
        );
        expect(isAppError(failure) && failure.code).toBe("rate_limited");
        expect(isAppError(failure) && failure.details).toMatchObject({
          reason: "connection_busy",
          cause: "queue_timeout",
        });
      } finally {
        await held.close();
      }
      expect(await rowsOf(connectionId)).toHaveLength(0);
    });

    it(`con ${name}, quien no espera recibe nada, sin esperar el plazo de la cola`, async ({
      signal,
    }) => {
      const held = await holdOpen([locker(connectionId)], signal);
      try {
        // The queue wait is one minute: waiting it out ends by the test deadline.
        const policy = { ...POLICY, maxWaitMs: 60_000 };
        expect(
          await acquireSlot(db, connectionId, policy, { ...hold(), holdMs: 1000, wait: false }),
        ).toBeNull();
      } finally {
        await held.close();
      }
      expect(await rowsOf(connectionId)).toHaveLength(0);
    });
  }

  it("quien deja de esperar mientras el candado está tomado sale con 'cancelled'", async ({
    signal,
  }) => {
    const held = await holdOpen(
      [`select id from connection where id = '${connectionId}' for update`],
      signal,
    );
    try {
      const controller = new AbortController();
      const policy = { ...POLICY, maxWaitMs: 60_000 };
      const waiting = acquireSlot(db, connectionId, policy, {
        ...hold(),
        signal: controller.signal,
      });
      await untilBlocked(signal);
      controller.abort();
      const failure = await waiting.catch((e: unknown) => e);
      expect(isAppError(failure) && failure.details).toMatchObject({ reason: "cancelled" });
    } finally {
      await held.close();
    }
    expect(await rowsOf(connectionId)).toHaveLength(0);
  });

  it("quien espera su turno lo conserva mientras el candado está tomado y recibe el lugar al soltarse", async ({
    signal,
  }) => {
    const policy = { ...POLICY, maxConcurrent: 1, maxWaitMs: 60_000 };
    const running = await need(await acquireSlot(db, connectionId, policy, hold()));
    const waiting = acquireSlot(other, connectionId, policy, { ...hold(), signal });
    waiting.catch(() => {});
    await untilWaiting(connectionId, 1, signal);
    const held = await holdOpen(
      [`select id from connection where id = '${connectionId}' for update`],
      signal,
    );
    try {
      await running.release();
      await untilBlocked(signal);
    } finally {
      await held.close();
    }
    const slot = await need(await waiting);
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running"]);
    await slot.release();
  });
});

describe("la espera de la cola", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancelar despierta en seguida a quien duerme, sin esperar el siguiente sondeo", async () => {
    // With a fake clock the poll never arrives by itself: if `pause` did not listen to the signal,
    // the wait would stay asleep and this test would see it without measuring time. Before, without
    // that line the eleven tests passed: they came out with `cancelled` all the same, up to 250 ms
    // later.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const controller = new AbortController();
    let woke = false;
    const sleeping = pause(250, controller.signal).then(() => {
      woke = true;
    });
    expect(vi.getTimerCount()).toBe(1);
    expect(woke).toBe(false);
    controller.abort();
    // One turn of the real event loop is enough for any chain of already resolved promises.
    await new Promise((resolve) => setImmediate(resolve));
    expect(woke).toBe(true);
    // And it does not leave the poll timer alive.
    expect(vi.getTimerCount()).toBe(0);
    await sleeping;
  });

  it("la espera por omisión de la cola escucha la señal de quien espera", async ({ signal }) => {
    // Without `sleep`: the queue sleeps with `pause`. The fact that it already slept once is waited
    // for (its turn was renewed: after sleeping it looks at the queue again) and it is looked at
    // that in that wait it listened to the signal. A default wait that does not listen to it (a
    // bare `setTimeout`) fails here for that, and not for the test deadline.
    const policy = { ...POLICY, maxConcurrent: 1 };
    const running = await need(await acquireSlot(db, connectionId, policy, hold()));
    const controller = new AbortController();
    const listened = vi.spyOn(controller.signal, "addEventListener");
    const waiting = acquireSlot(db, connectionId, policy, { ...hold(), signal: controller.signal });
    waiting.catch(() => {});
    await whileQueued(untilWaiting(connectionId, 1, signal), waiting);
    const turn = async () =>
      (await rowsOf(connectionId)).find((row) => row.state === "waiting")?.expiresAt.getTime();
    const entered = await turn();
    while ((await turn()) === entered) {
      signal.throwIfAborted();
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(listened).toHaveBeenCalledWith("abort", expect.any(Function), { once: true });
    controller.abort();
    const failure = await waiting.catch((e: unknown) => e);
    expect(isAppError(failure) && failure.details).toMatchObject({ reason: "cancelled" });
    await running.release();
  });

  it("quien espera mira la cola cada 25 a 250 ms, ni más seguido ni más espaciado", async ({
    signal,
  }) => {
    // How often whoever waits looks at the queue (ADR 0034) decides how long it takes to receive
    // the released slot and how often it renews its turn. Before, without meaning to, the deadline
    // of "never more than the cap pass" looked after it: its handovers waited for that poll, and
    // with the poll ten times more spaced it passed the deadline. Since handovers come from notices
    // no test saw it. Now the fact is looked at, without a clock: the queue tells its wait how long
    // to sleep, and this wait notes it and returns at once. On the sixth time it stops waiting.
    const policy = { ...POLICY, maxConcurrent: 1 };
    const running = await need(await acquireSlot(db, connectionId, policy, hold()));
    const controller = new AbortController();
    const asked: number[] = [];
    const failure = await acquireSlot(db, connectionId, policy, {
      ...hold(),
      signal: AbortSignal.any([controller.signal, signal]),
      sleep: async (ms) => {
        asked.push(ms);
        if (asked.length === 6) controller.abort();
      },
    }).catch((e: unknown) => e);
    expect(isAppError(failure) && failure.details).toMatchObject({ reason: "cancelled" });
    // Six times are enough to reach the poll cap (25, 50, 100, 200 and from there 250).
    expect(asked).toHaveLength(6);
    expect(Math.min(...asked)).toBeGreaterThanOrEqual(25);
    expect(Math.max(...asked)).toBeLessThanOrEqual(250);
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running"]);
    await running.release();
  });

  describe("whoever releases a slot calls who it goes to (ADR 0480)", () => {
    // Nobody here looks again by themselves: they only sleep until they are called.
    const asleep = () => ({ ...hold(), sleep: untilAborted });

    it("each slot that is released is taken, also when several are released at once", async ({
      signal,
    }) => {
      const running = await Promise.all(
        [1, 2].map(async () => need(await acquireSlot(db, connectionId, POLICY, hold()))),
      );
      const taken: string[] = [];
      const waiting: Promise<Awaited<ReturnType<typeof need>>>[] = [];
      for (const name of ["first", "second", "third"]) {
        waiting.push(
          acquireSlot(db, connectionId, POLICY, asleep()).then(async (slot) => {
            taken.push(name);
            return need(slot);
          }),
        );
        await untilWaiting(connectionId, waiting.length, signal);
      }
      await Promise.all(running.map((slot) => slot.release()));
      const [first, second] = await Promise.all(waiting.slice(0, 2));
      expect(taken.toSorted()).toEqual(["first", "second"]);
      expect((await rowsOf(connectionId)).filter((row) => row.state === "waiting")).toHaveLength(1);
      await first?.release();
      const third = await waiting[2];
      await Promise.all([second?.release(), third?.release()]);
      expect(await rowsOf(connectionId)).toHaveLength(0);
    });

    it("the slot of a person on one connection lets them in on another", async ({ signal }) => {
      const own = { ...hold(), sleep: untilAborted };
      const policy = { ...POLICY, maxPerPerson: 1 };
      const elsewhere = uuidv7();
      const [row] = await db.select().from(connection).where(eq(connection.id, connectionId));
      if (row === undefined) throw new Error("the connection is not there");
      await db.insert(connection).values({ ...row, id: elsewhere, name: "Bodega" });
      const running = await need(await acquireSlot(db, connectionId, policy, own));
      const waiting = acquireSlot(db, elsewhere, policy, own);
      await untilWaiting(elsewhere, 1, signal);
      await running.release();
      await (await need(await waiting)).release();
      expect(await rowsOf(elsewhere)).toHaveLength(0);
    });

    it("whoever was called and leaves calls the next one", async ({ signal }) => {
      const policy = { ...POLICY, maxConcurrent: 1 };
      const running = await need(await acquireSlot(db, connectionId, policy, hold()));
      const gone = new AbortController();
      const first = acquireSlot(db, connectionId, policy, {
        ...hold(),
        signal: gone.signal,
        // It leaves just when it is called, before looking at whose the slot is.
        sleep: async (ms, called) => {
          await untilAborted(ms, called);
          gone.abort();
        },
      }).catch((error: unknown) => error);
      await untilWaiting(connectionId, 1, signal);
      const second = acquireSlot(db, connectionId, policy, asleep());
      await untilWaiting(connectionId, 2, signal);
      await running.release();
      expect(await first).toMatchObject({ details: { reason: "cancelled" } });
      await (await need(await second)).release();
      expect(await rowsOf(connectionId)).toHaveLength(0);
    });

    it("who waits for room in the queue of a page is called when there is room", async ({
      signal,
    }) => {
      const own = { ...asleep(), patient: true };
      const policy = { ...POLICY, maxConcurrent: 1, maxWaitingPerPerson: 1 };
      const running = await need(await acquireSlot(db, connectionId, policy, own));
      const inQueue = acquireSlot(db, connectionId, policy, own);
      await untilWaiting(connectionId, 1, signal);
      let slept = false;
      const outside = acquireSlot(db, connectionId, policy, {
        ...own,
        sleep: (ms, called) => {
          slept = true;
          return untilAborted(ms, called);
        },
      });
      while (!slept) await new Promise((resolve) => setTimeout(resolve, 2));
      await running.release();
      await (await need(await inQueue)).release();
      await (await need(await outside)).release();
      expect(await rowsOf(connectionId)).toHaveLength(0);
    });

    it("a slot deleted together with its long query calls too", async ({ signal }) => {
      const policy = { ...POLICY, maxConcurrent: 1 };
      const running = await need(await acquireSlot(db, connectionId, policy, hold()));
      const waiting = acquireSlot(db, connectionId, policy, asleep());
      await untilWaiting(connectionId, 1, signal);
      await db.delete(querySlot).where(eq(querySlot.id, running.id));
      callWaiting();
      await (await need(await waiting)).release();
      expect(await rowsOf(connectionId)).toHaveLength(0);
    });
  });

  it("sin señal activa, la espera dura lo que le toca y no antes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let woke = false;
    const sleeping = pause(250, new AbortController().signal).then(() => {
      woke = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(woke).toBe(false);
    vi.advanceTimersByTime(250);
    await sleeping;
    expect(woke).toBe(true);
  });
});
