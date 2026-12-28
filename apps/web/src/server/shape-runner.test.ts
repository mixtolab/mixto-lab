/**
 * Las formas fuera del hilo del proceso (ADR 0175), con el hilo de verdad: el mismo
 * archivo que la app lleva (`shape-worker.ts`), compilado aquí porque no
 * pasa por Next. Lo que se prueba:
 *
 * - lo que sale del hilo es lo que sale de `shapeResult` en el hilo del proceso, también los
 *   errores de una forma que no se puede aplicar;
 * - mientras una forma pesada corre, el proceso sigue atendiendo sus temporizadores;
 * - una forma que pasa el tope de memoria de su hilo es un error con su texto propio, las demás
 *   formas del pedido salen bien y el proceso sigue;
 * - quien deja de esperar termina el hilo.
 *
 * Los datos son inventados.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { isAppError, loadConfig, type PageShape, SIZE_MACHINES, SIZE_NAMES } from "@mixto/core";
import { resultMemoryBytes, type ShapeContext, type ShapeRequest, shapeResult } from "@mixto/query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShapeJob } from "./shape-protocol";
import { ShapeRunner, type ShapeRunnerOptions, shapePoolOf } from "./shape-runner";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

const LOADER = { workerOptions: await compiledWorker(SHAPE_WORKER) };
/**
 * Un grupo de prueba: dos hilos de 1 GiB y 1 GiB para las filas en curso, salvo lo que cada prueba
 * cambie.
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
/** Quien pide, inventado. */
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

/** Lo más pesado que el esquema deja nombrar: un grupo por fila, 50 distintos y 50 participaciones. */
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
    // Con el hilo ya arrancado: lo que se cuenta son los disparos durante la forma, no los de
    // mientras el hilo parte.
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
    // Hecha en el hilo del proceso, la forma sería un solo bloque: ningún disparo entre medio.
    expect(ticks).toBeGreaterThan(10);
  });
});

/**
 * Filas con las que la forma pesada no cabe en un hilo de 128 MiB. Con 60.000 ya no alcanza: desde
 * que el motor trabaja por columnas (ADR 0189) la forma pesada cabe en 128 MiB con esas filas.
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
    // La que venía después corrió en un hilo nuevo.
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
    // El hilo no cayó: sigue sirviendo al siguiente pedido.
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
    // Un pedido de 40 formas pesadas (cada una tarda cientos de ms) con un plazo total corto: el
    // plazo lo corta en alguna forma. No importa en cuál; importa lo que devuelve.
    const runner = runnerOf({ size: 1, deadlineMs: 1_500 });
    const job = jobOf(60_000, [
      ["primera", untilMarch],
      ...Array.from({ length: 40 }, (_, i): [string, ShapeRequest] => [`pesada-${i}`, heavy]),
    ]);
    const outcomes = await runner.run(job, OWNER);
    expect([...outcomes.keys()]).toEqual(job.shapes.map(([name]) => name));
    // Cada forma tiene su resultado entero o su error: ninguna queda a medias. Las que salieron
    // son las de `shapeResult`, y desde la primera que el plazo dejó sin correr, todas son así.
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
    // Una configuración mínima, inventada (la misma forma que en `connector-network.test.ts`).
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
    // Con un tope chico, V8 aborta el proceso entero en vez de terminar el hilo: no se deja.
    expect(read({ SHAPE_WORKER_MEMORY_MB: "96" })).toMatchObject({ code: "config_invalid" });
  });
});

describe("una persona no deja sin formas a las demás", () => {
  // Una vez por cada máquina distinta de las tallas (1 hilo en la chica, 2 en las otras).
  const sizes = SIZE_NAMES.filter(
    (size, at) =>
      SIZE_NAMES.findIndex(
        (other) => JSON.stringify(SIZE_MACHINES[other]) === JSON.stringify(SIZE_MACHINES[size]),
      ) === at,
  );
  for (const size of sizes) {
    it(`con los valores de fábrica de la talla ${size}, la forma chica de otra persona sale mientras corren dos pedidos pesados`, async () => {
      // La reproducción de la revisión: dos pedidos de la persona A, con 12 formas pesadas
      // cada uno sobre 100.000 filas, ocupan los hilos. Antes, la forma de 2 filas de B esperaba
      // hasta que A terminaba y fallaba a los 15 s con `rate_limited`.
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
      // B salió antes de que terminara cualquiera de los pedidos de A.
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
  /** Un pedido de 2.500 filas: pesa entre medio MiB y uno, así caben uno solo en 1 MiB. */
  const mediumJob = () => jobOf(2_500, [["pesada", heavy]]);

  it("el pedido que no cabe falla en el acto con `rate_limited` y su razón, y el proceso sigue", async () => {
    const weight = resultMemoryBytes(mediumJob().input);
    expect(weight).toBeGreaterThan(0.5 * 1024 * 1024);
    expect(weight).toBeLessThan(1024 * 1024);
    const runner = runnerOf({ size: 1, rowsMb: 1 });
    // El primero pesa desde que llega hasta que termina, corra o espere: su peso se toma antes de
    // que el segundo llegue, sin depender de cuánto tarde. Al final lo corta su señal, si no terminó.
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
    // Lo rechazado no quedó pesando, y una cuenta chica de otra persona sí entra.
    expect(runner.reservedBytes()).toBe(weight);
    const small = await runner.run(jobOf(2, [["cuenta", count]]), "persona-b");
    expect(small.get("cuenta")).toMatchObject({ ok: true });
    stop.abort();
    expect(["terminó", "cortado"]).toContain(await first);
    expect(runner.reservedBytes()).toBe(0);
    // El grupo sigue sirviendo con todo el lugar libre.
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
    // Ningún hilo arrancó, y nada quedó pesando.
    expect(runner.stats().live).toBe(0);
    expect(runner.reservedBytes()).toBe(0);
  });

  it("un pedido cuya tabla pesa más que sus filas crece a lo que pesa: si no cabría ni solo, cada forma lo dice", async () => {
    const runner = runnerOf({ size: 1, rowsMb: 1 });
    // 300 columnas y filas de una celda: las filas caben en 1 MiB, la tabla (una marca por fila en
    // cada columna) no.
    const wide = Array.from({ length: 300 }, (_, i) => ({ name: `c${i}`, type: "float" as const }));
    const job: ShapeJob = {
      input: { columns: wide, rows: Array.from({ length: 4000 }, (_, i) => [i]), truncated: false },
      shapes: [["cuenta", count]],
      context,
    };
    expect(resultMemoryBytes(job.input)).toBeLessThan(1024 * 1024);
    const pending = runner.run(job, OWNER);
    // Se abre con el peso de sus filas, en el acto.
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

describe("las filas de un pedido (ADR 0189)", () => {
  /** El recolector de basura, para ver qué queda vivo. */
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
    // El pedido espera hasta que se corta al final: su primer turno no vence en la prueba.
    const runner = runnerOf({ size: 1, waitMs: 120_000 });
    const stops = [new AbortController(), new AbortController()];
    // Un pedido de la misma persona ocupa el único hilo con seis formas pesadas: entre pedidos de
    // una misma persona no hay turnos, así que el de la prueba espera a que se corte este. Cada
    // forma tarda alrededor de un segundo; armar la tabla de 60.000 filas, milisegundos.
    const busy = runner.run(
      jobOf(
        60_000,
        Array.from({ length: 6 }, (_, i): [string, ShapeRequest] => [`pesada-${i}`, heavy]),
      ),
      OWNER,
      stops[0]?.signal,
    );
    await vi.waitFor(() => expect(runner.stats().busy).toBe(1));
    // Las filas del pedido solo las conoce el pedido: aquí queda nada más que una referencia débil.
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
    // Devuelve si siguen vivas, no las filas: `expect.poll` guarda lo último que devolvió mientras
    // espera la vuelta siguiente, y eso las retendría.
    await expect
      .poll(
        () => {
          gc();
          return rows.deref() !== undefined;
        },
        { timeout: 10_000 },
      )
      .toBe(false);
    // Las filas se soltaron con el pedido todavía en curso: sigue en la cola, con su peso reservado.
    // Mientras corre en su hilo tampoco las tiene: ya no las guardaba al esperar, y nada las vuelve
    // a tomar (una referencia débil vacía no revive).
    expect(settled).toBe(false);
    expect(runner.stats().queued).toBe(1);
    expect(runner.reservedBytes()).toBeGreaterThan(0);
    for (const stop of stops) stop.abort();
    await Promise.allSettled([busy, ended]);
  }, 60_000);
});
