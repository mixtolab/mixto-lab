import { Worker } from "node:worker_threads";
import { AppError } from "@mixto/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compiledWorker } from "./testing/compiled-worker";
import {
  RoomFull,
  TurnRequest,
  WorkerFailed,
  WorkerPool,
  type WorkerPoolOptions,
} from "./worker-pool";

const FILE = new URL("./testing/pool-worker.ts", import.meta.url);
// The test thread is TypeScript (uses `serveJobs`): it runs compiled, as in `shape-runner.test.ts`.
const COMPILED = await compiledWorker(FILE);

/** How many threads are really alive (started and not exited), and the most there ever were. */
interface Census {
  live: number;
  most: number;
}

const pools: WorkerPool[] = [];
function poolOf(options: Partial<WorkerPoolOptions> = {}, census?: Census): WorkerPool {
  const pool = new WorkerPool({
    spawn: (resourceLimits) => {
      const worker = new Worker(FILE, { resourceLimits, ...COMPILED });
      if (census !== undefined) {
        census.live += 1;
        census.most = Math.max(census.most, census.live);
        worker.once("exit", () => {
          census.live -= 1;
        });
      }
      return worker;
    },
    size: 2,
    memoryMb: 256,
    queueMax: 4,
    queuePerOwnerMax: 4,
    waitMs: 30_000,
    stepMs: 30_000,
    sliceMs: 0,
    bytesMax: MIB,
    roomWaitMs: 30_000,
    roomPatienceMs: 30_000,
    ...options,
  });
  pools.push(pool);
  return pool;
}

const MIB = 1024 * 1024;
const A = { owner: "persona-a" };
const B = { owner: "persona-b" };

afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
});

/** A flag shared with a thread that waits for it: without it the thread does not go on. */
function gate() {
  const buffer = new SharedArrayBuffer(4);
  const flag = new Int32Array(buffer);
  return {
    buffer,
    open() {
      Atomics.store(flag, 0, 1);
      Atomics.notify(flag, 0);
    },
  };
}

/** A promise someone fulfils from outside. */
function later() {
  let settle: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

/** Runs a job that stays waiting for the flag and notifies when it has started. */
function hold(
  pool: WorkerPool,
  door: ReturnType<typeof gate>,
  signal?: AbortSignal,
  owner: string = A.owner,
) {
  const started = later();
  const finished = pool.run({ do: "hold", flag: door.buffer }, () => started.settle(), {
    owner,
    signal,
  });
  return { begun: started.promise, finished };
}

/**
 * A long job, as whoever asks follows it: opens it, and if the thread returns the turn asks again
 * with the same job until the thread says `fin`, which is when whoever tests raises the flag. It
 * counts the stretches it had; `onTramo` knows which job each one belongs to.
 */
function long(
  pool: WorkerPool,
  door: ReturnType<typeof gate>,
  owner: string,
  onTramo: () => void = () => undefined,
) {
  const started = later();
  const abort = new AbortController();
  let tramos = 0;
  const job = pool.open(owner, 0);
  const finished = (async () => {
    try {
      let over = false;
      while (!over) {
        await pool.run(
          { do: "long", flag: door.buffer },
          (value) => {
            if (value === "tramo") {
              tramos += 1;
              onTramo();
              started.settle();
            }
            if (value === "fin") over = true;
          },
          { job, signal: abort.signal },
        );
      }
      return tramos;
    } finally {
      pool.release(job);
    }
  })();
  return { begun: started.promise, finished, abort };
}

const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("It did not fail");
};

describe("el grupo de hilos", () => {
  it("entrega las partes en el orden en que el hilo las produce", async () => {
    const pool = poolOf();
    const parts: unknown[] = [];
    await pool.run(
      { do: "echo", values: [1, "dos", { tres: 3 }] },
      (value) => parts.push(value),
      A,
    );
    expect(parts).toEqual([1, "dos", { tres: 3 }]);
    expect(pool.stats()).toEqual({ live: 1, busy: 0, queued: 0 });
  });

  it("reutiliza el hilo libre: dos trabajos seguidos usan uno", async () => {
    const pool = poolOf();
    await pool.run({ do: "echo", values: [] }, () => undefined, A);
    await pool.run({ do: "echo", values: [] }, () => undefined, A);
    expect(pool.stats().live).toBe(1);
  });

  it("una petición que no se puede copiar al hilo falla sin dejar un hilo ocupado", async () => {
    const pool = poolOf();
    const error = await rejection(pool.run({ do: "echo", values: [() => 1] }, () => undefined, A));
    expect(error).toBeInstanceOf(Error);
    // The thread that received nothing ends and leaves the group.
    await vi.waitFor(() => expect(pool.stats()).toEqual({ live: 0, busy: 0, queued: 0 }));
  });

  it("quien deja de esperar termina el hilo, y el siguiente trabajo arranca uno limpio", async () => {
    const pool = poolOf({ size: 1 });
    const door = gate();
    const abort = new AbortController();
    const job = hold(pool, door, abort.signal);
    await job.begun;
    expect(pool.stats()).toEqual({ live: 1, busy: 1, queued: 0 });
    abort.abort();
    const error = await rejection(job.finished);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: "conflict", details: { reason: "cancelled" } });
    // The thread was not left doing the job: it ended and left the group.
    await vi.waitFor(() => expect(pool.stats().live).toBe(0));
    const parts: unknown[] = [];
    await pool.run({ do: "echo", values: ["otra vez"] }, (value) => parts.push(value), A);
    expect(parts).toEqual(["otra vez"]);
  });

  it("una señal que ya llegó cortada no arranca ningún hilo", async () => {
    const pool = poolOf();
    const error = await rejection(
      pool.run({ do: "echo", values: [] }, () => undefined, { ...A, signal: AbortSignal.abort() }),
    );
    expect(error).toMatchObject({ details: { reason: "cancelled" } });
    expect(pool.stats().live).toBe(0);
  });

  it("un hilo que pasa su tope de memoria termina con su propia falla, y el proceso sigue", async () => {
    const pool = poolOf({ memoryMb: 48 });
    const error = await rejection(pool.run({ do: "allocate" }, () => undefined, A));
    expect(error).toBeInstanceOf(WorkerFailed);
    expect(error).toMatchObject({ failure: { kind: "memory" }, delivered: 0 });
    await vi.waitFor(() => expect(pool.stats().live).toBe(0));
    const parts: unknown[] = [];
    await pool.run({ do: "echo", values: [1] }, (value) => parts.push(value), A);
    expect(parts).toEqual([1]);
  });

  it("un hilo que no entrega nada en el plazo se termina y el trabajo falla", async () => {
    const pool = poolOf({ stepMs: 150 });
    const error = await rejection(pool.run({ do: "never" }, () => undefined, A));
    expect(error).toMatchObject({ failure: { kind: "time" }, delivered: 0 });
    await vi.waitFor(() => expect(pool.stats().live).toBe(0));
  });

  it("cada parte que llega reinicia el plazo: se acota el paso, no la suma", async () => {
    const pool = poolOf({ stepMs: 5_000 });
    const parts: unknown[] = [];
    await pool.run(
      { do: "echo", values: Array.from({ length: 50 }, (_, i) => i) },
      (value) => parts.push(value),
      A,
    );
    expect(parts).toHaveLength(50);
  });

  it("un hilo que cae por otra cosa falla como caído, sin tumbar al proceso", async () => {
    const pool = poolOf();
    const error = await rejection(pool.run({ do: "throw" }, () => undefined, A));
    expect(error).toMatchObject({ failure: { kind: "crashed", message: "boom" } });
    await vi.waitFor(() => expect(pool.stats().live).toBe(0));
  });

  it("un hilo libre que cae sale del grupo y el siguiente trabajo arranca otro", async () => {
    const pool = poolOf({ size: 1 });
    await pool.run({ do: "done-then-exit" }, () => undefined, A);
    await vi.waitFor(() => expect(pool.stats().live).toBe(0));
    const parts: unknown[] = [];
    await pool.run({ do: "echo", values: ["vivo"] }, (value) => parts.push(value), A);
    expect(parts).toEqual(["vivo"]);
  });

  it("con todos los hilos ocupados el trabajo espera y entra cuando se libera uno", async () => {
    const pool = poolOf({ size: 1 });
    const first = gate();
    const second = gate();
    const one = hold(pool, first);
    await one.begun;
    const two = hold(pool, second);
    await vi.waitFor(() => expect(pool.stats().queued).toBe(1));
    first.open();
    await one.finished;
    await two.begun;
    // The same thread passed to the one waiting: another was not started.
    expect(pool.stats()).toEqual({ live: 1, busy: 1, queued: 0 });
    second.open();
    await two.finished;
  });

  it("con la cola llena el trabajo nuevo falla de inmediato, sin perder lo que espera", async () => {
    const pool = poolOf({ size: 1, queueMax: 1 });
    const doors = [gate(), gate(), gate()];
    const running = hold(pool, doors[0] ?? gate());
    await running.begun;
    const waiting = hold(pool, doors[1] ?? gate());
    await vi.waitFor(() => expect(pool.stats().queued).toBe(1));
    const error = await rejection(hold(pool, doors[2] ?? gate()).finished);
    expect(error).toMatchObject({ code: "rate_limited", details: { reason: "shape_queue_full" } });
    doors[0]?.open();
    await running.finished;
    await waiting.begun;
    doors[1]?.open();
    await waiting.finished;
  });

  it("quien deja de esperar su turno sale de la cola", async () => {
    const pool = poolOf({ size: 1 });
    const door = gate();
    const running = hold(pool, door);
    await running.begun;
    const abort = new AbortController();
    const waiting = hold(pool, gate(), abort.signal);
    await vi.waitFor(() => expect(pool.stats().queued).toBe(1));
    abort.abort();
    expect(await rejection(waiting.finished)).toMatchObject({ details: { reason: "cancelled" } });
    expect(pool.stats()).toEqual({ live: 1, busy: 1, queued: 0 });
    door.open();
    await running.finished;
  });

  it("el turno tiene plazo: pasado, el trabajo falla y deja la cola", async () => {
    const pool = poolOf({ size: 1, waitMs: 100 });
    const door = gate();
    const running = hold(pool, door);
    await running.begun;
    const error = await rejection(hold(pool, gate()).finished);
    expect(error).toMatchObject({
      code: "rate_limited",
      details: { reason: "shape_queue_timeout" },
    });
    expect(pool.stats().queued).toBe(0);
    door.open();
    await running.finished;
  });

  it("cerrar el grupo termina los hilos y rechaza lo que espera", async () => {
    const pool = poolOf({ size: 1 });
    const running = hold(pool, gate());
    await running.begun;
    const waiting = hold(pool, gate());
    await vi.waitFor(() => expect(pool.stats().queued).toBe(1));
    // Whoever waits already looks at each job before closing: no failure is left without a
    // listener.
    const waitingEnded = rejection(waiting.finished);
    const runningEnded = rejection(running.finished);
    await pool.close();
    expect(await waitingEnded).toMatchObject({ details: { reason: "cancelled" } });
    expect(await runningEnded).toBeInstanceOf(WorkerFailed);
    expect(pool.stats()).toEqual({ live: 0, busy: 0, queued: 0 });
  });
});

describe("el reparto entre dueños", () => {
  it("con dos dueños, el segundo recibe un hilo antes de que terminen los trabajos largos del primero", async () => {
    const pool = poolOf({ size: 2 });
    const door = gate();
    const first = long(pool, door, A.owner);
    const second = long(pool, door, A.owner);
    await Promise.all([first.begun, second.begun]);
    expect(pool.stats()).toMatchObject({ live: 2, busy: 2 });
    // The two threads belong to person A, and their jobs do not finish while the flag is low.
    const parts: unknown[] = [];
    await pool.run({ do: "echo", values: ["de B"] }, (value) => parts.push(value), B);
    expect(parts).toEqual(["de B"]);
    // A's jobs continue: they returned the turn and went back to the queue, they did not finish.
    door.open();
    const tramos = await Promise.all([first.finished, second.finished]);
    expect(tramos.some((count) => count > 1)).toBe(true);
  });

  it("el hilo libre va al dueño con menos hilos, no al que llegó primero", async () => {
    const pool = poolOf({ size: 2 });
    const doors = [gate(), gate(), gate(), gate()];
    const [one, two, three, four] = doors;
    if (one === undefined || two === undefined || three === undefined || four === undefined) {
      throw new Error("four doors");
    }
    const a1 = hold(pool, one);
    const a2 = hold(pool, two);
    await Promise.all([a1.begun, a2.begun]);
    const order: string[] = [];
    const a3 = hold(pool, three);
    void a3.begun.then(() => order.push("a3"));
    await vi.waitFor(() => expect(pool.stats().queued).toBe(1));
    const b1 = hold(pool, four, undefined, B.owner);
    void b1.begun.then(() => order.push("b1"));
    await vi.waitFor(() => expect(pool.stats().queued).toBe(2));
    one.open();
    await a1.finished;
    await b1.begun;
    // A had one thread and B none: the thread went to B although A arrived earlier.
    expect(order).toEqual(["b1"]);
    expect(pool.stats().queued).toBe(1);
    four.open();
    await b1.finished;
    await a3.begun;
    for (const door of [two, three]) door.open();
    await Promise.all([a2.finished, a3.finished]);
  });

  it("con un solo hilo, los pedidos que una persona ya tenía en la cola no pasan antes que otra", async () => {
    const pool = poolOf({ size: 1, queueMax: 8, queuePerOwnerMax: 8 });
    const door = gate();
    let tramosOfA = 0;
    const countA = () => {
      tramosOfA += 1;
    };
    const first = long(pool, door, A.owner, countA);
    await first.begun;
    // A has the only thread and three more requests in the queue, which arrived before B.
    const rest = [1, 2, 3].map(() => long(pool, door, A.owner, countA));
    await vi.waitFor(() => expect(pool.stats().queued).toBe(3));
    // What counts are A's stretches that start between B arriving and B coming out.
    const tramosBefore = tramosOfA;
    let tramosWhenB = -1;
    await pool.run(
      { do: "echo", values: ["de B"] },
      () => {
        tramosWhenB = tramosOfA;
      },
      B,
    );
    // The thread that frees up goes to B, not to another request of A (at most one already had the
    // thread given when B arrived). With the tiebreak by order of arrival, B waited one stretch for
    // each request of A that was in the queue before them: 3 or 4.
    expect(tramosWhenB - tramosBefore).toBeLessThanOrEqual(1);
    door.open();
    await Promise.all([first.finished, ...rest.map((job) => job.finished)]);
  });

  it("un dueño no llena la cola: pasado su tope, su trabajo nuevo falla y el de otro entra", async () => {
    const pool = poolOf({ size: 1, queueMax: 4, queuePerOwnerMax: 1 });
    const doors = [gate(), gate(), gate()];
    const running = hold(pool, doors[0] ?? gate());
    await running.begun;
    const waiting = hold(pool, doors[1] ?? gate());
    await vi.waitFor(() => expect(pool.stats().queued).toBe(1));
    const error = await rejection(hold(pool, gate()).finished);
    expect(error).toMatchObject({
      code: "rate_limited",
      details: { reason: "shape_person_queue_full", max: 1 },
    });
    const other = hold(pool, doors[2] ?? gate(), undefined, B.owner);
    await vi.waitFor(() => expect(pool.stats().queued).toBe(2));
    for (const door of doors) door.open();
    await Promise.all([running.finished, waiting.finished, other.finished]);
  });

  it("un trabajo que sigue no pasa por el tope de la cola: ya tenía lugar", async () => {
    const pool = poolOf({ size: 1, queueMax: 1, queuePerOwnerMax: 1 });
    // A job of B that already had its first turn.
    const job = pool.open(B.owner, 0);
    const abort = new AbortController();
    await pool.run({ do: "echo", values: [] }, () => undefined, { job, signal: abort.signal });
    const doors = [gate(), gate()];
    const running = hold(pool, doors[0] ?? gate());
    await running.begun;
    const waiting = hold(pool, doors[1] ?? gate(), undefined, B.owner);
    await vi.waitFor(() => expect(pool.stats().queued).toBe(1));
    const parts: unknown[] = [];
    const resumed = pool.run({ do: "echo", values: ["sigue"] }, (value) => parts.push(value), {
      job,
      signal: abort.signal,
    });
    await vi.waitFor(() => expect(pool.stats().queued).toBe(2));
    for (const door of doors) door.open();
    await Promise.all([running.finished, waiting.finished, resumed]);
    pool.release(job);
    expect(parts).toEqual(["sigue"]);
  });

  it("con una sola persona y 10 pedidos, el primero termina antes de que empiece el último", async () => {
    // Between requests of the same person there are no turns: the one with the thread goes on until
    // it finishes even though the others wait. With turns, the first returned the thread after its
    // first step (the other nine were already waiting) and went back to the queue behind all.
    const pool = poolOf({ size: 1, queueMax: 16, queuePerOwnerMax: 16 });
    const STEPS = 3;
    const events: string[] = [];
    const requests = Array.from({ length: 10 }, async (_, index) => {
      const job = pool.open(A.owner, 0);
      const abort = new AbortController();
      try {
        let next = 0;
        while (next < STEPS) {
          await pool.run(
            { do: "steps", from: next, count: STEPS },
            (step) => {
              if (step === 0) events.push(`empieza ${index}`);
              next = Number(step) + 1;
            },
            { job, signal: abort.signal },
          );
        }
        events.push(`termina ${index}`);
      } finally {
        pool.release(job);
      }
    });
    await Promise.all(requests);
    expect(events.indexOf("termina 0")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("termina 0")).toBeLessThan(events.indexOf("empieza 9"));
    // And each comes out whole before the next: nobody else was waiting.
    expect(events).toEqual(
      Array.from({ length: 10 }, (_, index) => [`empieza ${index}`, `termina ${index}`]).flat(),
    );
  });

  it("cancelar en ráfaga nunca deja más hilos vivos que el tope", async () => {
    const census: Census = { live: 0, most: 0 };
    const pool = poolOf({ size: 2, queueMax: 64, queuePerOwnerMax: 64 }, census);
    for (let round = 0; round < 5; round += 1) {
      const lanes = Array.from({ length: 8 }, (_, lane) => {
        const abort = new AbortController();
        const job = hold(pool, gate(), abort.signal, `persona-${lane}`);
        return { abort, ended: rejection(job.finished), begun: job.begun };
      });
      await vi.waitFor(() => expect(pool.stats()).toMatchObject({ busy: 2, queued: 6 }));
      // The two that run are cut while others wait: those waiting receive a thread only when the
      // one ending has exited, because it counts until then.
      const [first, second, third, fourth] = lanes;
      first?.abort.abort();
      second?.abort.abort();
      await Promise.all([third?.begun, fourth?.begun]);
      for (const lane of lanes) lane.abort.abort();
      await Promise.all(lanes.map((lane) => lane.ended));
      expect(pool.stats().live).toBeLessThanOrEqual(2);
    }
    expect(census.most).toBeLessThanOrEqual(2);
    // And after the burst the group keeps serving.
    const parts: unknown[] = [];
    await pool.run({ do: "echo", values: ["vivo"] }, (value) => parts.push(value), A);
    expect(parts).toEqual(["vivo"]);
    expect(census.most).toBeLessThanOrEqual(2);
  });
});

describe("lo que pesan los trabajos abiertos", () => {
  it("lo de sobra entra solo si cabe, no rechaza a nadie y es lo primero que se quita", () => {
    const pool = poolOf({ bytesMax: 1000 });
    const evicted: string[] = [];
    const first = pool.open(A.owner, 300);
    expect(pool.spare(first, 800, () => evicted.push("primero"))).toBe(false);
    expect(pool.spare(first, 300, () => evicted.push("primero"))).toBe(true);
    // What is surplus does not count toward its owner's half: another of theirs gets in.
    const second = pool.open(A.owner, 100);
    expect(pool.spare(second, 300, () => evicted.push("segundo"))).toBe(true);
    expect(pool.reservedBytes()).toBe(1000);
    // Another needs the space: the newest is removed, and only until it fits.
    const third = pool.open(B.owner, 200);
    expect(evicted).toEqual(["segundo"]);
    expect(pool.reservedBytes()).toBe(900);
    pool.grow(third, 500);
    expect(evicted).toEqual(["segundo", "primero"]);
    expect(pool.reservedBytes()).toBe(900);
    for (const job of [first, second, third]) pool.release(job);
    expect(pool.reservedBytes()).toBe(0);
  });

  it("lo de sobra cambia de peso, y al cerrar su trabajo deja de contar", () => {
    const pool = poolOf({ bytesMax: 1000 });
    const job = pool.open(A.owner, 100);
    const evict = () => undefined;
    expect(pool.spare(job, 600, evict)).toBe(true);
    expect(pool.spare(job, 900, evict)).toBe(true);
    expect(pool.spare(job, 901, evict)).toBe(false);
    expect(pool.reservedBytes()).toBe(1000);
    expect(pool.spare(job, 0, evict)).toBe(true);
    expect(pool.reservedBytes()).toBe(100);
    pool.spare(job, 500, evict);
    pool.release(job);
    expect(pool.reservedBytes()).toBe(0);
    expect(() => pool.spare(job, 1, evict)).toThrow("The job is not open");
  });

  it("sumados, no pasan de `bytesMax`: el que no cabe falla en el acto, y entra cuando otro cierra", () => {
    const pool = poolOf({ bytesMax: MIB });
    const first = pool.open(A.owner, 0.6 * MIB);
    expect(pool.reservedBytes()).toBe(0.6 * MIB);
    let refused: unknown;
    try {
      pool.open(B.owner, 0.6 * MIB);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      code: "rate_limited",
      details: { reason: "shape_rows_full", max: 1 },
    });
    expect(pool.reservedBytes()).toBe(0.6 * MIB);
    pool.release(first);
    // Closing twice does not subtract twice.
    pool.release(first);
    expect(pool.reservedBytes()).toBe(0);
    const second = pool.open(B.owner, 0.6 * MIB);
    expect(pool.reservedBytes()).toBe(0.6 * MIB);
    pool.release(second);
  });

  it("un trabajo abierto crece si cabe; si no, falla en el acto con su razón y sigue con su peso", () => {
    const pool = poolOf({ bytesMax: MIB });
    const first = pool.open(A.owner, 300_000);
    const other = pool.open(B.owner, 300_000);
    // Growing to less than what it weighs does nothing.
    pool.grow(first, 100_000);
    expect(pool.reservedBytes()).toBe(600_000);
    pool.grow(first, 500_000);
    expect(pool.reservedBytes()).toBe(800_000);
    const refusal = (bytes: number): unknown => {
      try {
        pool.grow(first, bytes);
      } catch (error) {
        return error;
      }
      return undefined;
    };
    expect(refusal(800_000)).toMatchObject({
      code: "rate_limited",
      details: { reason: "shape_rows_full", max: 1 },
    });
    expect(refusal(MIB + 1)).toMatchObject({
      code: "validation_failed",
      details: { reason: "shape_rows_too_big", max: 1 },
    });
    expect(pool.reservedBytes()).toBe(800_000);
    // On closing it, it subtracts what it grew, also from its owner's: another of theirs gets in
    // afterwards.
    pool.release(first);
    expect(pool.reservedBytes()).toBe(300_000);
    const again = pool.open(A.owner, 600_000);
    expect(pool.reservedBytes()).toBe(900_000);
    expect(() => pool.grow(first, 600_000)).toThrow("The job is not open");
    for (const job of [other, again]) pool.release(job);
    expect(pool.reservedBytes()).toBe(0);
  });

  it("una persona no abre otro si ya tiene la mitad, y el de otra persona entra", () => {
    const pool = poolOf({ bytesMax: MIB });
    const mine = pool.open(A.owner, 0.5 * MIB);
    let refused: unknown;
    try {
      pool.open(A.owner, 0.1 * MIB);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      code: "rate_limited",
      details: { reason: "shape_person_rows_full", max: 1 },
    });
    const theirs = pool.open(B.owner, 0.4 * MIB);
    expect(pool.reservedBytes()).toBe(0.9 * MIB);
    for (const job of [mine, theirs]) pool.release(job);
    expect(pool.reservedBytes()).toBe(0);
  });

  it("el primer trabajo de una persona entra aunque pese más que la mitad", () => {
    const pool = poolOf({ bytesMax: MIB });
    const big = pool.open(A.owner, 0.9 * MIB);
    expect(pool.reservedBytes()).toBe(0.9 * MIB);
    pool.release(big);
  });

  it("el que pesa más que `bytesMax` solo falla con su razón: no cabría nunca", () => {
    const pool = poolOf({ bytesMax: MIB });
    let refused: unknown;
    try {
      pool.open(A.owner, MIB + 1);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      code: "validation_failed",
      details: { reason: "shape_rows_too_big", max: 1 },
    });
    expect(pool.reservedBytes()).toBe(0);
  });

  it("un trabajo pesa en todas sus vueltas, y deja de pesar cuando se cierra", async () => {
    const pool = poolOf({ size: 1, bytesMax: MIB });
    const door = gate();
    const job = pool.open(A.owner, 0.7 * MIB);
    const abort = new AbortController();
    const started = later();
    let over = false;
    let turns = 0;
    const running = (async () => {
      while (!over) {
        turns += 1;
        await pool.run(
          { do: "long", flag: door.buffer },
          (value) => {
            if (value === "tramo") started.settle();
            if (value === "fin") over = true;
          },
          { job, signal: abort.signal },
        );
      }
    })();
    await started.promise;
    // B asks for the turn: A's job goes back to the queue, and its rows keep weighing.
    await pool.run({ do: "echo", values: ["de B"] }, () => undefined, B);
    expect(pool.reservedBytes()).toBe(0.7 * MIB);
    let refused: unknown;
    try {
      pool.open(B.owner, 0.5 * MIB);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ details: { reason: "shape_rows_full" } });
    door.open();
    await running;
    expect(turns).toBeGreaterThan(1);
    pool.release(job);
    expect(pool.reservedBytes()).toBe(0);
  });
});

describe("waiting for room before having anything in memory (ADR 0309)", () => {
  /** Who got in, in order: each entry is noted when its promise is fulfilled. */
  function line(pool: WorkerPool) {
    const order: string[] = [];
    const enter = async (name: string, owner: string, bytes: number, signal?: AbortSignal) => {
      const job = await pool.enter(owner, bytes, signal);
      order.push(name);
      return job;
    };
    return { order, enter };
  }
  /** Lets the already fulfilled promises run. */
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  it("gets in when the one in progress leaves, and weighs from then on", async () => {
    const pool = poolOf({});
    const { order, enter } = line(pool);
    const first = pool.open(A.owner, 0.9 * MIB);
    const next = enter("a2", A.owner, 0.8 * MIB);
    await settle();
    expect(order).toEqual([]);
    expect(pool.reservedBytes()).toBe(0.9 * MIB);
    pool.release(first);
    // The room is reserved in the same act: nobody gets ahead between one and the other.
    expect(pool.reservedBytes()).toBe(0.8 * MIB);
    pool.release(await next);
    expect(pool.reservedBytes()).toBe(0);
  });

  it("what fits gets in without waiting, and what would never fit fails at once", async () => {
    const pool = poolOf({});
    const job = await pool.enter(A.owner, MIB);
    expect(pool.reservedBytes()).toBe(MIB);
    await expect(pool.enter(B.owner, MIB + 1)).rejects.toMatchObject({
      code: "validation_failed",
      details: { reason: "shape_rows_too_big" },
    });
    pool.release(job);
  });

  it("another person gets in before the second one of whoever just left", async () => {
    const pool = poolOf({});
    const { order, enter } = line(pool);
    const first = pool.open(A.owner, 0.9 * MIB);
    const waiting = [
      enter("a2", A.owner, 0.9 * MIB),
      enter("a3", A.owner, 0.9 * MIB),
      enter("b1", B.owner, 0.9 * MIB),
      enter("b2", B.owner, 0.9 * MIB),
    ];
    pool.release(first);
    await settle();
    expect(order).toEqual(["b1"]);
    // And from there they take turns.
    for (const index of [2, 0, 3, 1]) {
      const job = await waiting[index];
      if (job !== undefined) pool.release(job);
      await settle();
    }
    expect(order).toEqual(["b1", "a2", "b2", "a3"]);
  });

  it("a small one passes ahead of a large one, until the large one has waited its share", async () => {
    const pool = poolOf({ roomPatienceMs: 40 });
    const { order, enter } = line(pool);
    const others = pool.open("persona-c", 0.4 * MIB);
    const large = enter("large", A.owner, 0.9 * MIB);
    pool.release(pool.open(B.owner, 0.1 * MIB));
    await new Promise((resolve) => setTimeout(resolve, 60));
    // From here on the room that is freed is for the large one: the small ones wait behind it.
    expect(() => pool.open(B.owner, 0.1 * MIB)).toThrow(RoomFull);
    const small = enter("small", B.owner, 0.1 * MIB);
    await settle();
    expect(order).toEqual([]);
    pool.release(others);
    await Promise.all([large, small]);
    expect(order.toSorted()).toEqual(["large", "small"]);
    expect(pool.reservedBytes()).toBeCloseTo(MIB, 0);
  });

  it("whoever waits behind their own work holds nobody back", async () => {
    const pool = poolOf({ roomPatienceMs: 0 });
    const { enter } = line(pool);
    const mine = pool.open(A.owner, 0.6 * MIB);
    const next = enter("a2", A.owner, 0.6 * MIB);
    const theirs = pool.open(B.owner, 0.3 * MIB);
    expect(pool.reservedBytes()).toBeCloseTo(0.9 * MIB, 0);
    for (const job of [mine, theirs]) pool.release(job);
    pool.release(await next);
  });

  it("the wait behind others runs out; the one behind one's own work does not", async () => {
    const pool = poolOf({ roomWaitMs: 40 });
    const { order, enter } = line(pool);
    const mine = pool.open(A.owner, 0.9 * MIB);
    const own = enter("a2", A.owner, 0.9 * MIB);
    const refused = await rejection(pool.enter(B.owner, 0.9 * MIB));
    expect(refused).toMatchObject({
      code: "rate_limited",
      details: { reason: "shape_rows_full", max: 1, waitMs: 40 },
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(order).toEqual([]);
    pool.release(mine);
    pool.release(await own);
    expect(order).toEqual(["a2"]);
  });

  it("whoever stops waiting leaves the line, and lets in those it was holding back", async () => {
    const pool = poolOf({ roomPatienceMs: 0 });
    const { order, enter } = line(pool);
    const others = pool.open("persona-c", 0.4 * MIB);
    const stop = new AbortController();
    const large = rejection(enter("large", A.owner, 0.9 * MIB, stop.signal));
    const small = enter("small", B.owner, 0.1 * MIB);
    await settle();
    expect(order).toEqual([]);
    stop.abort();
    expect(await large).toMatchObject({ code: "conflict", details: { reason: "cancelled" } });
    for (const job of [await small, others]) pool.release(job);
    expect(pool.reservedBytes()).toBe(0);
    await expect(pool.enter(A.owner, 1, stop.signal)).rejects.toMatchObject({
      details: { reason: "cancelled" },
    });
  });

  it("the line has a cap, of everyone and of each person", async () => {
    const pool = poolOf({ queueMax: 3, queuePerOwnerMax: 2 });
    const mine = pool.open(A.owner, MIB);
    const waiting = [A, A, B].map(({ owner }) => rejection(pool.enter(owner, MIB)));
    // The third of the same person looks first at the cap of everyone, which is already full.
    expect(await rejection(pool.enter(B.owner, MIB))).toMatchObject({
      details: { reason: "shape_queue_full", max: 3 },
    });
    await pool.close();
    for (const error of await Promise.all(waiting)) {
      expect(error).toMatchObject({ details: { reason: "cancelled" } });
    }
    pool.release(mine);
    const other = poolOf({ queueMax: 3, queuePerOwnerMax: 1 });
    other.open(A.owner, MIB);
    const first = rejection(other.enter(A.owner, MIB));
    expect(await rejection(other.enter(A.owner, MIB))).toMatchObject({
      details: { reason: "shape_person_queue_full", max: 1 },
    });
    await other.close();
    await first;
  });
});

describe("waiting for the thread that one's own work occupies (ADR 0309)", () => {
  it("does not run out with `ownTurn`; behind another person it does", async () => {
    const pool = poolOf({ size: 1, waitMs: 40 });
    const door = gate();
    const running = hold(pool, door);
    await running.begun;
    const parts: unknown[] = [];
    const echo = (owner: string) =>
      pool.run({ do: "echo", values: [owner] }, (value) => parts.push(value), {
        owner,
        ownTurn: true,
      });
    const mine = echo(A.owner);
    expect(await rejection(echo(B.owner))).toMatchObject({
      code: "rate_limited",
      details: { reason: "shape_queue_timeout", waitMs: 40 },
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(parts).toEqual([]);
    door.open();
    await Promise.all([running.finished, mine]);
    expect(parts).toEqual([A.owner]);
  });
});

describe("un pedido con búferes transferidos (ADR 0189, segunda ronda)", () => {
  /** A `buffer` request whose buffer in each stretch is a new copy of `master`. */
  function turnOf(master: ArrayBuffer, built: ArrayBuffer[], fail = false): TurnRequest {
    return new TurnRequest(() => {
      const buffer = master.slice(0);
      built.push(buffer);
      return {
        request: { do: "buffer", buffer, ...(fail ? { values: [] } : {}) },
        transfer: [buffer],
      };
    });
  }

  it("cada tramo arma su copia, viaja transferida y el hilo la suelta al terminar, también si falla", async () => {
    const pool = poolOf({ size: 1 });
    const master = new Uint8Array(MIB).fill(7).buffer;
    const built: ArrayBuffer[] = [];
    const parts: unknown[] = [];
    await pool.run(turnOf(master, built), (value) => parts.push(value), A);
    // Fails in the thread, after releasing the buffer: the group ends it, and the new thread does
    // not know of the previous buffer.
    await expect(
      pool.run(turnOf(master, built, true), (value) => parts.push(value), A),
    ).rejects.toBeInstanceOf(WorkerFailed);
    await pool.run(turnOf(master, built), (value) => parts.push(value), A);
    await pool.run(turnOf(master, built), (value) => parts.push(value), A);
    expect(parts).toEqual([
      { first: 7, previousDetached: null },
      // The thread released the previous stretch's buffer before notifying it finished.
      { first: 7, previousDetached: true },
      { first: 7, previousDetached: null },
      { first: 7, previousDetached: true },
    ]);
    // Each stretch built its copy and transferred it: in the process it was left detached.
    expect(built).toHaveLength(4);
    expect(built.every((buffer) => buffer.detached)).toBe(true);
    // That of whoever asks does not change: it serves for the next stretch.
    expect(master.detached).toBe(false);
    expect(new Uint8Array(master)[0]).toBe(7);
  });

  it("un pedido que no se puede mandar suelta lo que armó para transferir", async () => {
    const pool = poolOf({ size: 1 });
    const buffer = new ArrayBuffer(MIB);
    const request = new TurnRequest(() => ({
      request: { do: "echo", values: [() => 1] },
      transfer: [buffer],
    }));
    await expect(pool.run(request, () => undefined, A)).rejects.toThrow();
    expect(buffer.detached).toBe(true);
    // The thread keeps serving.
    const parts: unknown[] = [];
    await pool.run({ do: "echo", values: [1] }, (value) => parts.push(value), A);
    expect(parts).toEqual([1]);
  });
});
