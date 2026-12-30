/**
 * Shapes outside the process thread (ADR 0175), with the real thread: the same file the app carries
 * (`shape-worker.ts`), compiled here because it does not go through Next. What is tested:
 *
 * - what comes out of the thread is what comes out of `shapeResult` in the process thread, also the
 *   errors of a shape that cannot be applied;
 * - while a heavy shape runs, the process keeps serving its timers;
 * - a shape that passes its thread's memory cap is an error with its own text, the other
 *   shapes of the request come out fine and the process goes on;
 * - whoever stops waiting ends the thread.
 *
 * The data is made up.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { isAppError, loadConfig, type PageShape, SIZE_MACHINES, SIZE_NAMES } from "@mixto/core";
import { resultMemoryBytes, type ShapeContext, type ShapeRequest, shapeResult } from "@mixto/query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShapeJob } from "./shape-protocol";
import {
  SHAPE_ATTEMPTS_MAX,
  ShapeRunner,
  type ShapeRunnerOptions,
  shapePoolOf,
} from "./shape-runner";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";
import { RoomFull } from "./worker-pool";

const LOADER = { workerOptions: await compiledWorker(SHAPE_WORKER) };
/**
 * A test group: two 1 GiB threads and 1 GiB for the rows in progress, except what each test
 * changes.
 */
const FAST = { ...LOADER, size: 2, memoryMb: 1024, rowsMb: 1024 };

const runners: ShapeRunner[] = [];
const runnerOf = (options: Partial<ShapeRunnerOptions> = {}): ShapeRunner => {
  const runner = new ShapeRunner({ ...FAST, ...options });
  runners.push(runner);
  return runner;
};
afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.close()));
});

const DAY_MS = 86_400_000;
const columns = [
  { name: "tienda", type: "text" as const },
  { name: "momento", type: "datetime" as const },
  { name: "monto", type: "decimal" as const },
  { name: "cliente", type: "integer" as const },
];
const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, i) => [
    `Tienda ${i % 7}`,
    new Date(Date.UTC(2026, 0, 1) + (i % 90) * DAY_MS + i * 1000).toISOString().replace(".000", ""),
    `${i % 1000}.${String(i % 100).padStart(2, "0")}`,
    i % 211,
  ]);
/** Who asks, made up. */
const OWNER = "persona-a";
const context: ShapeContext = { timezone: "Etc/GMT+3", locale: "es", variables: {} };
const jobOf = (count: number, shapes: [string, ShapeRequest][]): ShapeJob => ({
  input: { columns, rows: rowsOf(count), truncated: false },
  shapes,
  context,
});

const byStore: ShapeRequest = {
  shape: {
    groupBy: ["tienda"],
    measures: [{ name: "total", agg: "sum", field: "monto" }],
    calculated: [{ name: "parte", op: "share", field: "total" }],
    sort: [{ field: "total", direction: "desc" }],
  },
  slots: { campos: ["tienda", "total", "parte"] },
};
const untilMarch: ShapeRequest = {
  shape: {
    filters: [{ field: "momento", op: "lte", value: { kind: "value", value: "2026-03-01" } }],
    measures: [{ name: "n", agg: "count_rows" }],
  },
  slots: { campos: ["n"] },
};
const unknownField: ShapeRequest = {
  shape: { measures: [{ name: "x", agg: "sum", field: "no_existe" }] },
  slots: { campos: ["x"] },
};

/** The heaviest the schema lets one name: one group per row, 50 distinct and 50 shares. */
const HEAVY: PageShape = {
  groupBy: ["momento", "tienda"],
  measures: Array.from({ length: 50 }, (_, i) => ({
    name: `m${i}`,
    agg: "count_distinct" as const,
    field: "cliente",
  })),
  calculated: Array.from({ length: 50 }, (_, i) => ({
    name: `s${i}`,
    op: "share" as const,
    field: `m${i}`,
  })),
  sort: [{ field: "m0", direction: "desc" }],
};
const heavy: ShapeRequest = { shape: HEAVY, slots: { campos: ["tienda", "m0", "s0"] } };

describe("las formas salen del hilo con lo mismo que en el hilo del proceso", () => {
  it("cada forma da lo que da `shapeResult`, y un error de forma llega como error de forma", async () => {
    const job = jobOf(5000, [
      ["tiendas", byStore],
      ["marzo", untilMarch],
      ["roto", unknownField],
    ]);
    const outcomes = await runnerOf().run(job, OWNER);
    expect([...outcomes.keys()]).toEqual(["tiendas", "marzo", "roto"]);
    expect(outcomes.get("tiendas")).toEqual({
      ok: true,
      result: shapeResult(job.input, byStore, context),
    });
    expect(outcomes.get("marzo")).toEqual({
      ok: true,
      result: shapeResult(job.input, untilMarch, context),
    });
    const broken = outcomes.get("roto");
    expect(broken?.ok).toBe(false);
    if (broken === undefined || broken.ok) throw new Error("It should have failed");
    expect(isAppError(broken.error)).toBe(true);
    expect(broken.error).toMatchObject({
      code: "validation_failed",
      details: { reason: "shape_not_applicable", problem: "unknown_field" },
    });
  });

  it("el hilo no cambia las filas del pedido ni guarda nada entre dos pedidos", async () => {
    const runner = runnerOf({ size: 1 });
    const job = jobOf(1000, [["tiendas", byStore]]);
    const before = structuredClone(job.input);
    const first = await runner.run(job, OWNER);
    const second = await runner.run(job, OWNER);
    expect(job.input).toEqual(before);
    expect(second).toEqual(first);
    expect(runner.stats().live).toBe(1);
  });
});

describe("mientras una forma pesada corre, el proceso sigue atendiendo", () => {
  it("un temporizador de 1 ms sigue disparando durante la forma", async () => {
    const runner = runnerOf();
    // With the thread already started: what is counted are the firings during the shape, not those
    // while the thread starts.
    await runner.run(jobOf(1, [["tiendas", byStore]]), OWNER);
    const job = jobOf(5000, [["pesada", heavy]]);
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 1);
    try {
      const outcomes = await runner.run(job, OWNER);
      expect(outcomes.get("pesada")?.ok).toBe(true);
    } finally {
      clearInterval(timer);
    }
    // Done in the process thread, the shape would be a single block: no firing in between.
    expect(ticks).toBeGreaterThan(10);
  });
});

/**
 * Rows with which the heavy shape does not fit in a 128 MiB thread. With 60,000 it is no longer
 * enough: since the engine works by columns (ADR 0189) the heavy shape fits in 128 MiB with those
 * rows.
 */
const TOO_BIG_ROWS = 300_000;

describe("una forma que no cabe en su hilo", () => {
  it("pasa el tope de memoria: error con su texto, las demás formas salen bien", async () => {
    const runner = runnerOf({ memoryMb: 128, size: 1 });
    const job = jobOf(TOO_BIG_ROWS, [
      ["antes", byStore],
      ["pesada", heavy],
      ["despues", untilMarch],
    ]);
    const outcomes = await runner.run(job, OWNER);
    expect(outcomes.get("antes")).toEqual({
      ok: true,
      result: shapeResult(job.input, byStore, context),
    });
    const failed = outcomes.get("pesada");
    expect(failed?.ok).toBe(false);
    if (failed === undefined || failed.ok) throw new Error("It should have failed");
    expect(failed.error).toMatchObject({
      code: "validation_failed",
      message: "The shape needs more memory than a worker has",
      details: { reason: "shape_too_heavy", limit: "memory", max: 128 },
    });
    // The one that came after ran in a new thread.
    expect(outcomes.get("despues")).toEqual({
      ok: true,
      result: shapeResult(job.input, untilMarch, context),
    });
    expect([...outcomes.keys()]).toEqual(["antes", "pesada", "despues"]);
  }, 30_000);

  it("si caen tantos hilos como admite el pedido, las formas que faltan salen sin correr", async () => {
    const runner = runnerOf({ memoryMb: 128, size: 1, restartsMax: 1 });
    const job = jobOf(TOO_BIG_ROWS, [
      ["uno", heavy],
      ["dos", untilMarch],
    ]);
    const outcomes = await runner.run(job, OWNER);
    expect(outcomes.get("uno")).toMatchObject({
      ok: false,
      error: { details: { limit: "memory" } },
    });
    expect(outcomes.get("dos")).toMatchObject({
      ok: false,
      error: { details: { reason: "shape_too_heavy", skipped: true } },
    });
  }, 30_000);
});

describe("una forma que tarda más que su plazo", () => {
  it("es un error con su texto propio, y el hilo se termina", async () => {
    const runner = runnerOf({ stepMs: 250, size: 1 });
    const outcomes = await runner.run(jobOf(60_000, [["pesada", heavy]]), OWNER);
    expect(outcomes.get("pesada")).toMatchObject({
      ok: false,
      error: {
        code: "validation_failed",
        message: "The shape did not finish within the time limit",
        details: { reason: "shape_too_heavy", limit: "time", max: 250 },
      },
    });
    await vi.waitFor(() => expect(runner.stats().live).toBe(0));
  });
});

describe("quien deja de esperar", () => {
  it("termina el hilo, y el siguiente pedido arranca uno limpio", async () => {
    const runner = runnerOf({ size: 1 });
    const abort = new AbortController();
    const pending = runner.run(jobOf(60_000, [["pesada", heavy]]), OWNER, abort.signal);
    const ended = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.waitFor(() => expect(runner.stats().busy).toBe(1));
    abort.abort();
    expect(await ended).toMatchObject({ code: "conflict", details: { reason: "cancelled" } });
    await vi.waitFor(() => expect(runner.stats().live).toBe(0));
    const outcomes = await runner.run(jobOf(100, [["marzo", untilMarch]]), OWNER);
    expect(outcomes.get("marzo")?.ok).toBe(true);
  });
});

describe("un error del motor que es del pedido entero", () => {
  it("una zona que no existe llega con su razón, no como caída del hilo", async () => {
    const runner = runnerOf({ size: 1 });
    const job: ShapeJob = {
      ...jobOf(100, [["marzo", untilMarch]]),
      context: { ...context, timezone: "Zona/Inventada" },
    };
    const error = await runner.run(job, OWNER).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(isAppError(error)).toBe(true);
    expect(error).toMatchObject({ code: "internal", details: { reason: "invalid_timezone" } });
    // The thread did not fall: it keeps serving the next request.
    const outcomes = await runner.run(jobOf(100, [["marzo", untilMarch]]), OWNER);
    expect(outcomes.get("marzo")?.ok).toBe(true);
    expect(runner.stats().live).toBe(1);
  });

  it("un idioma que no existe llega con su razón", async () => {
    const runner = runnerOf({ size: 1 });
    const job: ShapeJob = {
      ...jobOf(100, [["tiendas", byStore]]),
      context: { ...context, locale: "no-es-un-idioma-de-verdad-xx" },
    };
    const error = await runner.run(job, OWNER).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toMatchObject({ code: "internal", details: { reason: "invalid_locale" } });
  });
});

describe("el plazo total del pedido", () => {
  it("pasado, las formas que faltan salen con `skipped` y las que ya salieron se quedan", async () => {
    // A request of 40 heavy shapes (each takes hundreds of ms) with a short total deadline: the
    // deadline cuts it at some shape. It does not matter at which; what it returns matters.
    const runner = runnerOf({ size: 1, deadlineMs: 1_500 });
    const job = jobOf(60_000, [
      ["primera", untilMarch],
      ...Array.from({ length: 40 }, (_, i): [string, ShapeRequest] => [`pesada-${i}`, heavy]),
    ]);
    const outcomes = await runner.run(job, OWNER);
    expect([...outcomes.keys()]).toEqual(job.shapes.map(([name]) => name));
    // Each shape has its whole result or its error: none is left halfway. Those that came out are
    // those of `shapeResult`, and from the first the deadline left unrun on, all are like that.
    let skipping = false;
    for (const [name, request] of job.shapes) {
      const outcome = outcomes.get(name);
      if (outcome?.ok === true) {
        expect(skipping).toBe(false);
        expect(outcome.result).toEqual(shapeResult(job.input, request, context));
      } else {
        expect(outcome?.error).toMatchObject({
          code: "validation_failed",
          details: { reason: "shape_too_heavy", limit: "time", max: 1_500, skipped: true },
        });
        skipping = true;
      }
    }
    expect(outcomes.get("pesada-39")?.ok).toBe(false);
    await vi.waitFor(() => expect(runner.stats().live).toBe(0));
  }, 60_000);
});

describe("cuántos hilos y cuánta memoria", () => {
  it("salen de la talla de la instalación, y cada uno se puede fijar aparte", () => {
    for (const size of SIZE_NAMES) {
      expect(shapePoolOf({ INSTALLATION_SIZE: size })).toEqual({
        size: SIZE_MACHINES[size].shapeWorkers,
        memoryMb: SIZE_MACHINES[size].shapeWorkerMemoryMb,
        rowsMb: SIZE_MACHINES[size].shapeRowsMb,
      });
    }
    expect(shapePoolOf({ INSTALLATION_SIZE: "small", SHAPE_WORKERS: 3 })).toEqual({
      size: 3,
      memoryMb: SIZE_MACHINES.small.shapeWorkerMemoryMb,
      rowsMb: SIZE_MACHINES.small.shapeRowsMb,
    });
    expect(shapePoolOf({ INSTALLATION_SIZE: "large", SHAPE_WORKER_MEMORY_MB: 700 })).toEqual({
      size: SIZE_MACHINES.large.shapeWorkers,
      memoryMb: 700,
      rowsMb: SIZE_MACHINES.large.shapeRowsMb,
    });
    expect(shapePoolOf({ INSTALLATION_SIZE: "medium", SHAPE_ROWS_MB: 200 })).toEqual({
      size: SIZE_MACHINES.medium.shapeWorkers,
      memoryMb: SIZE_MACHINES.medium.shapeWorkerMemoryMb,
      rowsMb: 200,
    });
  });

  it("la configuración los lee, y sin decir nada la talla es la chica", () => {
    // A minimal configuration, made up (the same shape as in `connector-network.test.ts`).
    const base = {
      DATABASE_URL: "postgres://app:app@localhost:5432/app",
      APP_URL: "https://localhost:8443",
      AUTH_SECRET: "a".repeat(32),
      TICK_SECRET: "b".repeat(32),
      MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
      FILES_DIR: "/tmp/files",
    };
    const read = (extra: Record<string, string>) => {
      try {
        return shapePoolOf(loadConfig({ ...base, ...extra }));
      } catch (error) {
        return error;
      }
    };
    expect(
      read({
        INSTALLATION_SIZE: "",
        SHAPE_WORKERS: "",
        SHAPE_WORKER_MEMORY_MB: "",
        SHAPE_ROWS_MB: "",
      }),
    ).toEqual(shapePoolOf({ INSTALLATION_SIZE: "small" }));
    expect(read({ SHAPE_ROWS_MB: "300" })).toMatchObject({ rowsMb: 300 });
    expect(read({ SHAPE_ROWS_MB: "0" })).toMatchObject({ code: "config_invalid" });
    expect(
      read({ INSTALLATION_SIZE: "medium", SHAPE_WORKERS: "", SHAPE_WORKER_MEMORY_MB: "" }),
    ).toEqual(shapePoolOf({ INSTALLATION_SIZE: "medium" }));
    expect(read({ INSTALLATION_SIZE: "enorme" })).toMatchObject({ code: "config_invalid" });
    // With a small cap, V8 aborts the whole process instead of ending the thread: it is not
    // allowed.
    expect(read({ SHAPE_WORKER_MEMORY_MB: "96" })).toMatchObject({ code: "config_invalid" });
  });
});

describe("una persona no deja sin formas a las demás", () => {
  // Once for each distinct machine of the sizes (1 thread in the small one, 2 in the others).
  const sizes = SIZE_NAMES.filter(
    (size, at) =>
      SIZE_NAMES.findIndex(
        (other) => JSON.stringify(SIZE_MACHINES[other]) === JSON.stringify(SIZE_MACHINES[size]),
      ) === at,
  );
  for (const size of sizes) {
    it(`con los valores de fábrica de la talla ${size}, la forma chica de otra persona sale mientras corren dos pedidos pesados`, async () => {
      // The reproduction of the review: two requests of person A, with 12 heavy shapes each over
      // 100,000 rows, occupy the threads. Before, B's 2-row shape waited until A finished and
      // failed at 15 s with `rate_limited`.
      const pool = shapePoolOf({ INSTALLATION_SIZE: size });
      const runner = runnerOf({ ...LOADER, ...pool });
      const heavyJob = jobOf(
        100_000,
        Array.from({ length: 12 }, (_, i): [string, ShapeRequest] => [`pesada-${i}`, heavy]),
      );
      const finished: string[] = [];
      const stops = [new AbortController(), new AbortController()];
      const heavyRuns = stops.map((stop, i) =>
        runner.run(heavyJob, "persona-a", stop.signal).then(
          () => finished.push(`a${i}`),
          () => finished.push(`a${i} cortado`),
        ),
      );
      await vi.waitFor(() => expect(runner.stats().busy).toBe(pool.size), { timeout: 20_000 });
      const small = await runner.run(
        jobOf(2, [
          [
            "cuenta",
            { shape: { measures: [{ name: "n", agg: "count_rows" }] }, slots: { campos: ["n"] } },
          ],
        ]),
        "persona-b",
      );
      finished.push("b");
      expect(small.get("cuenta")).toMatchObject({ ok: true });
      // B came out before any of A's requests finished.
      expect(finished).toEqual(["b"]);
      for (const stop of stops) stop.abort();
      await Promise.all(heavyRuns);
    }, 60_000);
  }
});

describe("las filas de los pedidos en curso tienen tope", () => {
  const count: ShapeRequest = {
    shape: { measures: [{ name: "n", agg: "count_rows" }] },
    slots: { campos: ["n"] },
  };
  /** A request of 2,500 rows: it weighs between half a MiB and one, so only one fits in 1 MiB. */
  const mediumJob = () => jobOf(2_500, [["pesada", heavy]]);

  it("el pedido que no cabe falla en el acto con `rate_limited` y su razón, y el proceso sigue", async () => {
    const weight = resultMemoryBytes(mediumJob().input);
    expect(weight).toBeGreaterThan(0.5 * 1024 * 1024);
    expect(weight).toBeLessThan(1024 * 1024);
    const runner = runnerOf({ size: 1, rowsMb: 1 });
    // The first weighs from the time it arrives until it finishes, whether running or waiting: its
    // weight is taken before the second arrives, without depending on how long it takes. In the end
    // its signal cuts it, if it did not finish.
    const stop = new AbortController();
    const first = runner
      .run(
        jobOf(
          2_500,
          Array.from({ length: 40 }, (_, i): [string, ShapeRequest] => [`p${i}`, heavy]),
        ),
        "persona-a",
        stop.signal,
      )
      .then(
        () => "terminó",
        () => "cortado",
      );
    expect(runner.reservedBytes()).toBe(weight);
    const refused = await runner.run(mediumJob(), "persona-b").then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({
      code: "rate_limited",
      details: { reason: "shape_rows_full", max: 1 },
    });
    // What was rejected was not left weighing, and a small count of another person does get in.
    expect(runner.reservedBytes()).toBe(weight);
    const small = await runner.run(jobOf(2, [["cuenta", count]]), "persona-b");
    expect(small.get("cuenta")).toMatchObject({ ok: true });
    stop.abort();
    expect(["terminó", "cortado"]).toContain(await first);
    expect(runner.reservedBytes()).toBe(0);
    // The group keeps serving with all the space free.
    const again = await runner.run(mediumJob(), "persona-b");
    expect(again.get("pesada")).toMatchObject({ ok: true });
    expect(runner.reservedBytes()).toBe(0);
  }, 60_000);

  it("un pedido que no cabría ni solo no corre: cada forma lo dice", async () => {
    const runner = runnerOf({ size: 1, rowsMb: 1 });
    const job = jobOf(20_000, [
      ["cuenta", count],
      ["pesada", heavy],
    ]);
    expect(resultMemoryBytes(job.input)).toBeGreaterThan(1024 * 1024);
    const outcomes = await runner.run(job, OWNER);
    expect([...outcomes.keys()]).toEqual(["cuenta", "pesada"]);
    for (const outcome of outcomes.values()) {
      expect(outcome).toMatchObject({
        ok: false,
        error: {
          code: "validation_failed",
          details: { reason: "shape_too_heavy", limit: "rows", max: 1, skipped: true },
        },
      });
    }
    // No thread started, and nothing was left weighing.
    expect(runner.stats().live).toBe(0);
    expect(runner.reservedBytes()).toBe(0);
  });

  it("un pedido cuya tabla pesa más que sus filas crece a lo que pesa: si no cabría ni solo, cada forma lo dice", async () => {
    const runner = runnerOf({ size: 1, rowsMb: 1 });
    // 300 columns and one-cell rows: the rows fit in 1 MiB, the table (one mark per row in each
    // column) does not.
    const wide = Array.from({ length: 300 }, (_, i) => ({ name: `c${i}`, type: "float" as const }));
    const job: ShapeJob = {
      input: { columns: wide, rows: Array.from({ length: 4000 }, (_, i) => [i]), truncated: false },
      shapes: [["cuenta", count]],
      context,
    };
    expect(resultMemoryBytes(job.input)).toBeLessThan(1024 * 1024);
    const pending = runner.run(job, OWNER);
    // It opens with the weight of its rows, right away.
    expect(runner.reservedBytes()).toBe(resultMemoryBytes(job.input));
    const outcomes = await pending;
    expect(outcomes.get("cuenta")).toMatchObject({
      ok: false,
      error: { details: { reason: "shape_too_heavy", limit: "rows", max: 1, skipped: true } },
    });
    expect(runner.stats().live).toBe(0);
    expect(runner.reservedBytes()).toBe(0);
  });

  it("quien deja de esperar mientras se arma la tabla corta el pedido, y nada queda pesando", async () => {
    const runner = runnerOf({ size: 1 });
    const stop = new AbortController();
    const pending = runner.run(jobOf(20_000, [["cuenta", count]]), OWNER, stop.signal);
    expect(runner.reservedBytes()).toBeGreaterThan(0);
    stop.abort();
    await expect(pending).rejects.toMatchObject({
      code: "conflict",
      details: { reason: "cancelled" },
    });
    expect(runner.stats().live).toBe(0);
    expect(runner.reservedBytes()).toBe(0);
  });
});

describe("a request that can bring its rows again waits its turn (ADR 0309)", () => {
  const count: ShapeRequest = {
    shape: { measures: [{ name: "n", agg: "count_rows" }] },
    slots: { campos: ["n"] },
  };
  /** 2,500 rows: only one fits in 1 MiB. */
  const medium = () => jobOf(2_500, [["cuenta", count]]);
  it("brings them again with the room already reserved, and says what they weighed", async () => {
    const runner = runnerOf({ size: 1, rowsMb: 1 });
    const weight = resultMemoryBytes(medium().input);
    const seen: { reserved: number; waited: boolean }[] = [];
    const ask = (key: string) =>
      runner.inTurn({ owner: OWNER, key }, (place) => {
        seen.push({ reserved: runner.reservedBytes(), waited: place.ticket !== undefined });
        return runner.run(medium(), OWNER, undefined, place);
      });
    const both = await Promise.all([ask("uno"), ask("dos")]);
    for (const outcomes of both) {
      expect(outcomes.get("cuenta")).toMatchObject({ ok: true, result: { rows: [[2500]] } });
    }
    // Two attempts without knowing, and the one that did not fit again, with its room.
    expect(seen.map(({ waited }) => waited)).toEqual([false, false, true]);
    expect(seen[2]?.reserved).toBeGreaterThanOrEqual(weight);
    expect(runner.reservedBytes()).toBe(0);
    expect(runner.expectedWeight("uno")).toBeGreaterThanOrEqual(weight);
    expect(runner.expectedWeight("otro")).toBe(0);
    expect(runner.fitTogether(0, weight)).toBe(true);
    expect(runner.fitTogether(weight, weight)).toBe(false);
  });

  it("does not remember what is light, and forgets the one that stopped being heavy", async () => {
    const runner = runnerOf({ size: 1, rowsMb: 1 });
    const ask = (rows: number) =>
      runner.inTurn({ owner: OWNER, key: "ventas" }, (place) =>
        runner.run(jobOf(rows, [["cuenta", count]]), OWNER, undefined, place),
      );
    await ask(2_500);
    expect(runner.expectedWeight("ventas")).toBeGreaterThan(0);
    await ask(2);
    expect(runner.expectedWeight("ventas")).toBe(0);
  });

  it("several requests of one attempt use its room, one after another", async () => {
    const runner = runnerOf({ size: 1, rowsMb: 1 });
    let attempts = 0;
    const several = () =>
      runner.inTurn({ owner: OWNER }, async (place) => {
        attempts += 1;
        const rows: unknown[] = [];
        for (const size of [1_000, 2_500, 10]) {
          const job = jobOf(size, [["cuenta", count]]);
          const outcome = (await runner.run(job, OWNER, undefined, place)).get("cuenta");
          rows.push(outcome?.ok === true ? outcome.result.rows : outcome?.error.details);
        }
        return rows;
      });
    const expected = [[[1000]], [[2500]], [[10]]];
    expect(await Promise.all([several(), several(), several()])).toEqual([
      expected,
      expected,
      expected,
    ]);
    expect(attempts).toBeGreaterThan(3);
    expect(runner.reservedBytes()).toBe(0);
  });

  it("what fails for another reason fails at once, and leaves nothing reserved", async () => {
    const runner = runnerOf({ size: 1, rowsMb: 1 });
    let attempts = 0;
    const failing = runner.inTurn({ owner: OWNER }, async () => {
      attempts += 1;
      throw new Error("the source fell");
    });
    await expect(failing).rejects.toThrow("the source fell");
    expect(attempts).toBe(1);
    // Also when it fails the second time, with the room it had waited for.
    const first = runner.run(medium(), OWNER);
    const second = runner.inTurn({ owner: OWNER }, async (place) => {
      if (place.ticket !== undefined) throw new Error("the source fell");
      return runner.run(medium(), OWNER, undefined, place);
    });
    await expect(second).rejects.toThrow("the source fell");
    await first;
    expect(runner.reservedBytes()).toBe(0);
  });

  it("one that weighs more each time ends by failing, instead of asking the source forever", async () => {
    const runner = runnerOf({ size: 1, rowsMb: 1 });
    let attempts = 0;
    const growing = runner.inTurn({ owner: OWNER }, async (place) => {
      attempts += 1;
      throw new RoomFull("shape_rows_full", (place.ticket?.bytes ?? 0) + 1_000, { max: 1 });
    });
    await expect(growing).rejects.toMatchObject({
      code: "rate_limited",
      details: { reason: "shape_rows_full" },
    });
    expect(attempts).toBe(SHAPE_ATTEMPTS_MAX);
    expect(runner.reservedBytes()).toBe(0);
  });

  it("the deadline runs from the first turn: waiting behind one's own work does not use it up", async () => {
    const runner = runnerOf({ size: 1, deadlineMs: 1_500 });
    // The first one lasts longer than the deadline, which cuts it: by then the second one, which
    // arrived with it and takes milliseconds, has waited its whole deadline. It has as many rows, so
    // that its table is not ready first and it does not pass ahead.
    const shapes = Array.from({ length: 80 }, (_, i): [string, ShapeRequest] => [`p${i}`, heavy]);
    // Both are made before asking: they arrive at the same moment.
    const jobs = [jobOf(30_000, shapes), jobOf(30_000, [["cuenta", count]])] as const;
    const long = runner.run(jobs[0], OWNER);
    const short = runner.run(jobs[1], OWNER);
    expect((await long).get("p79")).toMatchObject({
      ok: false,
      error: { details: { max: 1_500 } },
    });
    expect((await short).get("cuenta")).toMatchObject({ ok: true });
  }, 60_000);
});

describe("las filas de un pedido (ADR 0189)", () => {
  /** The garbage collector, to see what stays alive. */
  function collector(): () => void {
    setFlagsFromString("--expose-gc");
    const gc: unknown = runInNewContext("gc");
    if (typeof gc !== "function") throw new Error("The garbage collector is not exposed");
    return () => {
      Reflect.apply(gc, undefined, []);
    };
  }

  it("no quedan guardadas mientras el pedido espera su hilo: solo su tabla", async () => {
    const gc = collector();
    // The request waits until it is cut at the end: its first turn does not expire in the test.
    const runner = runnerOf({ size: 1, waitMs: 120_000 });
    const stops = [new AbortController(), new AbortController()];
    // A request of the same person occupies the only thread with six heavy shapes: between requests
    // of one person there are no turns, so the test one waits for this one to be cut. Each shape
    // takes about a second; building the 60,000-row table, milliseconds.
    const busy = runner.run(
      jobOf(
        60_000,
        Array.from({ length: 6 }, (_, i): [string, ShapeRequest] => [`pesada-${i}`, heavy]),
      ),
      OWNER,
      stops[0]?.signal,
    );
    await vi.waitFor(() => expect(runner.stats().busy).toBe(1));
    // The request rows are known only to the request: here only a weak reference is left.
    const start = (): { readonly rows: WeakRef<object>; readonly pending: Promise<unknown> } => {
      const job = jobOf(60_000, [["pesada", heavy]]);
      return {
        rows: new WeakRef(job.input.rows),
        pending: runner.run(job, OWNER, stops[1]?.signal),
      };
    };
    const { rows, pending } = start();
    let settled = false;
    const ended = pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    // Returns whether they are still alive, not the rows: `expect.poll` keeps the last thing it
    // returned while waiting for the next turn, and that would retain them.
    await expect
      .poll(
        () => {
          gc();
          return rows.deref() !== undefined;
        },
        { timeout: 10_000 },
      )
      .toBe(false);
    // The rows were released with the request still in progress: it is still in the queue, with its
    // weight reserved. While it runs in its thread it does not have them either: it no longer kept
    // them while waiting, and nothing takes them again (an empty weak reference does not revive).
    expect(settled).toBe(false);
    expect(runner.stats().queued).toBe(1);
    expect(runner.reservedBytes()).toBeGreaterThan(0);
    for (const stop of stops) stop.abort();
    await Promise.allSettled([busy, ended]);
  }, 60_000);

  it("nor while it waits for room: they are released before waiting (ADR 0309)", async () => {
    const gc = collector();
    const runner = runnerOf({ size: 1, rowsMb: 1 });
    const stop = new AbortController();
    // Another person fills the room until it is cut.
    const shapes = Array.from({ length: 40 }, (_, i): [string, ShapeRequest] => [`p${i}`, heavy]);
    const busy = runner.run(jobOf(2_500, shapes), "persona-b", stop.signal);
    const reserved = runner.reservedBytes();
    let rows: WeakRef<object> | undefined;
    let attempts = 0;
    const pending = runner.inTurn({ owner: OWNER }, (place) => {
      attempts += 1;
      const job = jobOf(2_500, [["pesada", heavy]]);
      rows = new WeakRef(job.input.rows);
      return runner.run(job, OWNER, stop.signal, place);
    });
    await expect
      .poll(
        () => {
          gc();
          return rows?.deref() !== undefined;
        },
        { timeout: 4_000 },
      )
      .toBe(false);
    expect({ attempts, reserved: runner.reservedBytes() }).toEqual({ attempts: 1, reserved });
    stop.abort();
    await Promise.allSettled([busy, pending]);
    expect(runner.reservedBytes()).toBe(0);
  });
});
