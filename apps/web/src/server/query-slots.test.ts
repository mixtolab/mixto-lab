/**
 * Concurrencia por conexión (tarea 11 de F1), con la base de verdad. Cada "instancia" es una
 * conexión propia a la misma base: lo que se reparte vive en las filas, no en la memoria.
 */
import { isAppError, uuidv7 } from "@mixto/core";
import { closeDatabase, connection, createDatabase, type Database, querySlot } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireSlot,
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

// Una espera de un minuto: las pruebas que no miran el reloj no deben fallar por él. Con cada
// sentencia de la base 120 ms más lenta (medido en la revisión), una espera de 2 s hacía
// fallar "perdió su fila" por `queue_timeout` y no por lo que cuida. Las que sí cuidan la espera
// de la cola ponen la suya (`queue_timeout`, y las del candado).
const POLICY: SlotPolicy = { maxConcurrent: 2, maxWaiting: 3, maxWaitMs: 60_000 };

// Desde la tarea 24 cada petición es de una persona. Estas pruebas cuidan el tope de la conexión y
// el orden de la cola, no a la persona: cada petición es de una persona distinta (como eran antes,
// sin dueño), así que los topes por persona no entran en ellas. Los de la persona están en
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
 * Un aviso de "se soltó un lugar" para quien espera en la cola: la prueba que quiere ver varios
 * relevos no espera los 250 ms del producto entre uno y otro ni sondea sin parar (cada sondeo es
 * una sentencia más sobre la fila de la conexión, y con la base lenta atrasa a todos). Cada
 * espera sale al próximo aviso, o en seguida si hubo uno desde que miró la cola por última vez
 * (así ninguno se pierde), y de todos modos al sondeo del producto: el aviso solo apura, ningún
 * resultado depende de él.
 */
function releases() {
  let generation = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    generation += 1;
    for (const wake of [...listeners]) wake();
  };
  /** La espera de una sola petición: lleva la cuenta de los avisos que ya vio. */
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

/** Una espera que solo termina cuando se activa la señal: ve que la cola se la pasa y la escucha. */
const untilAborted: NonNullable<SlotOptions["sleep"]> = (_ms, signal) =>
  new Promise<void>((resolve, reject) => {
    if (!signal) return reject(new Error("the queue slept without a signal"));
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });

/**
 * Una señal que se activa cuando termina la prueba, por su plazo o por la falla de una comprobación,
 * o cuando `stop` se activa: lo que la prueba dejó esperando (una cola, un bucle) termina con ella.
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
 * Espera el hecho, no un plazo: vuelve cuando la conexión tiene esas filas `waiting`, o sale con la
 * señal de la prueba cuando esta se acaba (su plazo, o `stop`), para que el bucle no siga después.
 * Antes cada prueba dormía 100 o 150 ms con el reloj real y suponía que en ese tiempo la otra
 * petición ya estaba en la cola; con la máquina cargada no siempre estaba (ADR 0042, punto 3).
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
 * Espera `fact` mientras `queued` sigue esperando su turno. Si `queued` termina antes, eso es lo que
 * se ve, sea como sea que termine: con su error, o **con un lugar** que no le tocaba. Una carrera a
 * secas (`Promise.race([fact, queued])`) daba por llegado el hecho cuando la petición recibía el
 * lugar, y la prueba seguía como si nada: quien perdió su fila y se saltaba el tope pasaba en
 * verde.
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
    // Lo que la prueba deja esperando (los dos que esperan, el bucle de abajo y la conexión que
    // tiene tomada) termina cuando ella termina, con éxito o sin él.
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
      // Si la prueba falla antes de esperarlo, su cancelación no queda como rechazo sin atender.
      run.catch(() => {});
      return run;
    };
    // El segundo tiene una base propia, de una sola conexión, que la prueba ocupa: mientras la
    // tenga ocupada no puede mirar la cola, así que al soltarse el lugar solo el tercero lo mira.
    // Sin esto, quién mira primero lo decidía el reloj y la prueba pasaba aunque el tercero se
    // colara (lo que antes lograban los 150 ms de dormir, sin garantía).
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
        // El turno del tercero es el último de la cola; cada vez que mira, lo renueva. Si ya no
        // está esperando (se coló), `thirdTurn` devuelve `undefined`.
        const thirdId = (await rowsOf(connectionId))
          .filter((row) => row.state === "waiting")
          .at(-1)?.id;
        const thirdTurn = async () =>
          (await rowsOf(connectionId))
            .find((row) => row.id === thirdId && row.state === "waiting")
            ?.expiresAt.getTime();
        await first.release();
        freed.notify();
        // El tercero mira la cola con el lugar libre y el segundo todavía sin poder: tiene que
        // dejarlo, porque no es el primero. Cada vez que mira, renueva su turno. La primera
        // renovación después de soltar puede ser de una vuelta que empezó antes de soltar; la
        // segunda ya salió de una vuelta que empezó con el lugar libre.
        let renewals = 0;
        let last = await thirdTurn();
        while (renewals < 2) {
          const turn = await thirdTurn();
          if (turn !== last) {
            renewals += 1;
            last = turn;
          }
          // Si el tercero se coló, su fila ya no espera: se sale y las comprobaciones lo dicen.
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
    // Una espera de un minuto: si la respuesta esperara, la prueba se acabaría por su plazo
    // antes (no se mide con el reloj cuánto tardó, que con la máquina cargada no es estable).
    const policy = { ...POLICY, maxConcurrent: 1, maxWaiting: 1, maxWaitMs: 60_000 };
    const running = await need(await acquireSlot(db, connectionId, policy, hold()));
    const waiting = acquireSlot(db, connectionId, policy, { ...hold(), signal });
    waiting.catch(() => {});
    await untilWaiting(connectionId, 1, signal);
    // "Sin esperar" es un hecho y no una medida: toda espera de la cola pasa
    // por el `sleep` que recibe, y quien se rechaza no lo llama ni una vez. Antes se pedía que
    // tardara menos de un segundo; después, que no escuchara la señal. Se piden las dos cosas
    //: `pause` sigue a mano dentro de la cola, y una pausa hecha con ella a
    // secas no pasa por `sleep`, pero sí escucha la señal. Mirando solo el `sleep`, esa pausa
    // pasaba en verde y la prueba de antes la veía.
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
    // Duerme hasta que se active la señal que la cola le pasa: si la cola no la pasa, la espera
    // falla por eso mismo y no por el plazo. Ver que la espera por omisión también la escucha
    // es la prueba de `pause`, más abajo.
    const waiting = acquireSlot(db, connectionId, policy, {
      ...hold(),
      signal: controller.signal,
      sleep: untilAborted,
    });
    // Si la cola falla antes de esperar (por ejemplo, porque duerme sin escuchar la señal), se ve
    // su error y no el plazo de la prueba.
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
    // Más peticiones que lugares, todas a la vez y entre dos instancias: tres toman lugar y dos
    // esperan. Lo que hace ver un tope de más es que alguien llegue o mire la cola **con el tope
    // lleno**, y eso es un hecho que la prueba espera, no una suerte del reloj.
    // Antes los lugares se soltaban apenas se llenaba el tope, y que alguien mirara justo entonces
    // lo decidían el sondeo y la cantidad de peticiones: con el tope subido en uno, la prueba de
    // 12 peticiones daba rojo 10 de 10 y la de 8 con avisos, 7 de 10. Ahora, cada vez que el tope
    // se llena:
    //   1. nadie suelta su lugar hasta que todas las que faltan están en la cola (llegaron con el
    //      tope lleno) y cada una miró la cola otra vez (renovó su turno) con el tope lleno;
    //   2. después se suelta un solo lugar: la primera de la cola lo recibe, el tope vuelve a
    //      llenarse con ese relevo adentro y las que quedan lo miran lleno de nuevo.
    // Son pocas peticiones a propósito: cada mirada es un paso bajo el candado de la conexión, que
    // es lo que una base lenta atrasa, y aquí ninguna mirada se deja a la suerte.
    const policy: SlotPolicy = { maxConcurrent: 3, maxWaiting: 40, maxWaitMs: 60_000 };
    const total = 5;
    const freed = releases();
    const stop = new AbortController();
    const ends = endsWith(signal, stop);
    let now = 0;
    let peak = 0;
    let started = 0;
    let done = 0;
    /** El turno de cada una que espera, con la hora exacta de la base (cambia cada vez que mira). */
    const turns = async () => {
      const found = await db.execute<{ id: string; expires: string }>(
        sql`select id, expires_at::text as expires from query_slot
            where connection_id = ${connectionId} and state = 'waiting'`,
      );
      return new Map(found.rows.map((row) => [row.id, row.expires]));
    };
    // El hecho de cada tope lleno, uno por cada cantidad de peticiones que faltan (`pending`): no
    // se repite, porque para volver a llenarse el tope tiene que empezar una más. El paso que
    // renueva un turno corre bajo el candado de la conexión, después del paso que llenó el tope:
    // lo que vio es el tope lleno. Un turno que ya no espera recibió un lugar con el tope lleno, y
    // eso lo dice la comprobación de quien lo recibió. El aviso apura la mirada; sin él llega
    // igual, con el sondeo de la cola.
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
            // Cada una guarda su lugar hasta que ya no queda quien llene el tope (la cola del
            // final) o hasta que, con el tope lleno, las que faltan lo miraron lleno; y entonces
            // lo suelta una sola: las otras ven que el tope ya no está lleno y siguen guardando el
            // suyo. Son hechos, no plazos: con un reloj de 20 ms, una máquina cargada no dejaba
            // que dos coincidieran y el choque nunca se veía. Si el hecho no llega, el bucle sale
            // con el fin de la prueba y suelta su lugar.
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
    // Llegó al tope y nunca lo pasó.
    expect(peak).toBe(3);
    // Y el tope lleno se miró cada vez que se llenó: con dos esperando y, tras el primer relevo,
    // con una. Si no, la prueba habría pasado sin mirar lo que cuida.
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
    // La espera es de un minuto: mucho más que el plazo de la prueba, que es lo único que la
    // corta. Quien espere su espera entera en vez de recibir el lugar la hace fallar por plazo.
    const policy: SlotPolicy = { maxConcurrent: 1, maxWaiting: 3, maxWaitMs: 60_000 };
    expect(WAITING_TTL_MS).toBeLessThan(policy.maxWaitMs);
    const running = await need(await acquireSlot(db, connectionId, policy, hold()));
    /** El turno que espera primero y cuánto le queda, con el reloj de la base (el que lo vence). */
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
    // Una instancia se pone en la cola y muere: su base deja de responder y no alcanza a irse.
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
      // Al entrar a la cola, su turno vive a lo más `WAITING_TTL_MS`...
      entered = await firstTurn();
      expect(entered.ms).toBeLessThanOrEqual(WAITING_TTL_MS);
      // ...y también después de renovarlo. Muere con el turno ya renovado al menos una vez (el
      // hecho es que cambió su vencimiento, no que pasó un rato): un turno que al renovarse
      // durara lo que dura un lugar, o la espera entera, dejaría detenidos a los que vienen
      // detrás.
      while ((await firstTurn()).expires === entered.expires) {
        // Si la renovación no llega nunca, la prueba se acaba por su plazo y esta espera con ella.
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

    // Quien llega después se pone detrás del turno abandonado, con la conexión ya libre...
    const next = acquireSlot(other, connectionId, policy, { ...hold(), signal });
    await untilWaiting(connectionId, 2, signal);
    // ...y recibe el lugar apenas ese turno vence, sin llegar de nuevo y sin agotar su espera.
    // Se adelanta el reloj de esa fila en vez de dormir 5 s con el reloj real.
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
    // La limpieza la dio por vencida (por ejemplo, tras una pausa larga de su proceso).
    await db.execute(sql`delete from query_slot where state = 'waiting'`);
    // Que quien esperaba haya vuelto a la cola antes de soltar el lugar. Si en cambio falla (no
    // vuelve) o recibe un lugar con la conexión llena (se saltó el tope), se ve eso y no el plazo
    // de la prueba, ni un verde.
    await whileQueued(untilWaiting(connectionId, 1, signal), waiting);
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running", "waiting"]);
    await running.release();
    const slot = await need(await waiting);
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running"]);
    await slot.release();
  });
});

/**
 * Una transacción de otro proceso que se queda abierta con lo que hizo hasta que la prueba la
 * cierra. Si la prueba se acaba por su plazo (el código que se prueba se colgó), `signal` la
 * cierra también: sin eso quedaría tomada y la base de la prueba no se podría borrar.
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

/** Espera el hecho: que alguna sentencia de la base está esperando un candado. */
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
      // Con la inserción todavía sin confirmar. Sin plazo propio, esto se cuelga y lo corta el
      // plazo de la prueba, no un reloj que la prueba mida.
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
        // Más de un tramo de espera del candado: el plazo es el de `maxWaitMs`, no el del tramo.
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
        // La espera de la cola es de un minuto: esperarla se acaba por el plazo de la prueba.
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
    // Con un reloj de mentira el sondeo nunca llega por sí solo: si `pause` no escuchara la señal,
    // la espera quedaría dormida y esta prueba lo vería sin medir tiempo. Antes, sin esa línea
    // pasaban las once pruebas: se salía igual con `cancelled`, hasta 250 ms más tarde.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const controller = new AbortController();
    let woke = false;
    const sleeping = pause(250, controller.signal).then(() => {
      woke = true;
    });
    expect(vi.getTimerCount()).toBe(1);
    expect(woke).toBe(false);
    controller.abort();
    // Una vuelta del ciclo de eventos real alcanza para toda cadena de promesas ya resuelta.
    await new Promise((resolve) => setImmediate(resolve));
    expect(woke).toBe(true);
    // Y no deja el temporizador del sondeo vivo.
    expect(vi.getTimerCount()).toBe(0);
    await sleeping;
  });

  it("la espera por omisión de la cola escucha la señal de quien espera", async ({ signal }) => {
    // Sin `sleep`: la cola duerme con `pause`. Se espera el hecho de que ya durmió una vez (su
    // turno se renovó: después de dormir mira la cola otra vez) y se mira que en esa espera
    // escuchó la señal. Una espera por omisión que no la escuche (un `setTimeout` a secas) falla
    // aquí por eso, y no por el plazo de la prueba.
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
    // Cada cuánto mira la cola quien espera (ADR 0034) decide cuánto tarda en recibir el lugar que
    // se soltó y cada cuánto renueva su turno. Antes lo cuidaba, sin quererlo, el plazo de "nunca
    // pasan más del tope": sus relevos esperaban ese sondeo, y con el sondeo diez veces más
    // espaciado se pasaba de plazo. Desde que los relevos salen por avisos ninguna prueba lo veía
    //. Ahora se mira el hecho, sin reloj: la cola le dice a su espera cuánto
    // dormir, y esta espera lo anota y vuelve en seguida. A la sexta vez deja de esperar.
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
    // Seis veces alcanzan para llegar al tope del sondeo (25, 50, 100, 200 y de ahí 250).
    expect(asked).toHaveLength(6);
    expect(Math.min(...asked)).toBeGreaterThanOrEqual(25);
    expect(Math.max(...asked)).toBeLessThanOrEqual(250);
    expect((await rowsOf(connectionId)).map((row) => row.state)).toEqual(["running"]);
    await running.release();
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
