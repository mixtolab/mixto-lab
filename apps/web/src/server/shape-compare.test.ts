/**
 * La comparación de período dentro del hilo de formas (ADR 0264), con el hilo de verdad. Lo que se
 * prueba:
 *
 * - lo que sale del hilo es lo que da el motor (`comparePeriod`) sobre las mismas filas;
 * - una comparación que no se puede hacer, que no cabe o que mata al hilo deja la forma con sus
 *   datos actuales y solo la comparación con su razón;
 * - comparar no le quita la cifra a otro pedido: lo que pesan los otros períodos se suelta cuando
 *   otro necesita el lugar;
 * - nada queda pesando.
 *
 * Los datos son inventados.
 */
import {
  comparePeriod,
  planShift,
  resultMemoryBytes,
  type ShapeContext,
  type ShapeRequest,
} from "@mixto/query";
import { afterEach, describe, expect, it } from "vitest";
import type { CompareTask, ShapeJob } from "./shape-protocol";
import { ShapeRunner, type ShapeRunnerOptions } from "./shape-runner";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

const LOADER = { workerOptions: await compiledWorker(SHAPE_WORKER) };
const FAST = { ...LOADER, size: 1, memoryMb: 1024, rowsMb: 1024 };

const runners: ShapeRunner[] = [];
const runnerOf = (options: Partial<ShapeRunnerOptions> = {}): ShapeRunner => {
  const runner = new ShapeRunner({ ...FAST, ...options });
  runners.push(runner);
  return runner;
};
afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.close()));
});

const OWNER = "persona-a";
const DAY_MS = 86_400_000;
const context: ShapeContext = { timezone: "Etc/UTC", locale: "es", variables: {} };
const columns = [
  { name: "dia", type: "date" as const },
  { name: "tienda", type: "text" as const },
  { name: "monto", type: "decimal" as const },
];
/** `count` filas repartidas en los primeros 20 días desde `from`. */
const rowsFrom = (from: string, count: number) =>
  Array.from({ length: count }, (_, i) => [
    new Date(Date.parse(from) + (i % 20) * DAY_MS).toISOString().slice(0, 10),
    `Tienda ${i}`,
    `${(i % 90) + 1}.00`,
  ]);
const CURRENT = { from: "2031-03-01", to: "2031-03-31" };
const BEFORE = "2031-02-01";
const monthBefore = { kind: "shift", amount: 1, unit: "month" } as const;

const total: ShapeRequest = {
  shape: { measures: [{ name: "total", agg: "sum", field: "monto" }] },
  slots: { value: ["total"] },
};
const byDay: ShapeRequest = {
  shape: {
    groupBy: ["dia"],
    measures: [{ name: "total", agg: "sum", field: "monto" }],
    sort: [{ field: "dia", direction: "asc" }],
  },
  slots: { x: ["dia"], y: ["total"] },
};
/** Un grupo por fila y 50 medidas con su participación: con muchas filas no cabe en 128 MiB. */
const heavy: ShapeRequest = {
  shape: {
    groupBy: ["dia", "tienda"],
    measures: Array.from({ length: 50 }, (_, i) => ({
      name: `m${i}`,
      agg: "count_distinct" as const,
      field: "monto",
    })),
    calculated: Array.from({ length: 50 }, (_, i) => ({
      name: `s${i}`,
      op: "share" as const,
      field: `m${i}`,
    })),
  },
  slots: { campos: ["tienda", "m0", "s0"] },
};
const TOO_BIG_ROWS = 300_000;

const task: CompareTask = {
  kind: "period",
  plan: { kind: "shift", alignment: monthBefore, current: CURRENT },
  other: 0,
  path: "/widgets/0/data/compare",
  rangeColumn: "dia",
};

const jobOf = (
  shapes: [string, ShapeRequest, CompareTask?][],
  { current = 40, before = 40 } = {},
): ShapeJob => ({
  input: { columns, rows: rowsFrom(CURRENT.from, current), truncated: false },
  shapes: shapes.map(([name, shape]) => [name, shape] as const),
  context,
  compare: {
    datasetMeasures: new Set(["monto"]),
    tasks: new Map(
      shapes.flatMap(([name, , compare]) => (compare ? [[name, compare] as const] : [])),
    ),
    others: [{ columns, rows: rowsFrom(BEFORE, before), truncated: false }],
  },
});

/** Lo que el motor da sobre las mismas filas, separado como lo entrega el hilo. */
function expected(job: ShapeJob, shape: ShapeRequest) {
  const other = job.compare?.others[0] ?? null;
  const { current, measures, rows } = comparePeriod(
    {
      request: shape,
      context,
      datasetMeasures: new Set(["monto"]),
      path: task.path,
      rangeColumn: "dia",
    },
    job.input,
    other,
    planShift(monthBefore, CURRENT),
  );
  const values = rows.map((row) => row.values.map((value) => value.comparison));
  return { ok: true, result: current, compared: { ok: true, aligned: { measures, values } } };
}

describe("comparar en el hilo de formas", () => {
  it("cada forma da lo que da el motor, y la que no se compara sale como siempre", async () => {
    const runner = runnerOf();
    const job = jobOf([
      ["total", total, task],
      ["serie", byDay, task],
      ["sola", total],
    ]);
    const outcomes = await runner.run(job, OWNER);
    expect([...outcomes.keys()]).toEqual(["total", "serie", "sola"]);
    expect(outcomes.get("total")).toEqual(expected(job, total));
    expect(outcomes.get("serie")).toEqual(expected(job, byDay));
    const alone = outcomes.get("sola");
    expect(alone?.ok && alone.compared).toBeUndefined();
    expect(runner.reservedBytes()).toBe(0);
  });

  it("lo que no se puede comparar sale con sus datos y su razón", async () => {
    const outcomes = await runnerOf().run(
      jobOf([["total", total, { kind: "measure", field: "no_existe", path: task.path }]]),
      OWNER,
    );
    expect(outcomes.get("total")).toMatchObject({
      ok: true,
      result: { rows: [[expect.any(String)]] },
      compared: { ok: false, error: { code: "validation_failed" } },
    });
  });

  it("si con el otro período no cabe, la cifra sale igual y solo la comparación lo dice", async () => {
    const runner = runnerOf({ rowsMb: 1 });
    const outcomes = await runner.run(jobOf([["total", total, task]], { before: 20_000 }), OWNER);
    expect(outcomes.get("total")).toMatchObject({
      ok: true,
      compared: {
        ok: false,
        error: { details: { reason: "shape_too_heavy", limit: "rows", max: 1 } },
      },
    });
    expect(runner.reservedBytes()).toBe(0);
  });

  it("una comparación que mata al hilo se vuelve a pedir sin comparar", async () => {
    const runner = runnerOf({ memoryMb: 128 });
    const outcomes = await runner.run(
      jobOf(
        [
          ["pesada", heavy, task],
          ["total", total, task],
        ],
        { before: TOO_BIG_ROWS },
      ),
      OWNER,
    );
    expect(outcomes.get("pesada")).toMatchObject({
      ok: true,
      compared: { ok: false, error: { details: { limit: "memory", max: 128 } } },
    });
    const next = outcomes.get("total");
    expect(next?.ok).toBe(true);
    expect([...outcomes.keys()]).toEqual(["pesada", "total"]);
    expect(runner.reservedBytes()).toBe(0);
  }, 60_000);

  it("si caen tantos hilos comparando como admite el pedido, deja de comparar y entrega las cifras", async () => {
    const runner = runnerOf({ memoryMb: 128, restartsMax: 1 });
    const outcomes = await runner.run(
      jobOf(
        [
          ["pesada", heavy, task],
          ["total", total, task],
        ],
        { before: TOO_BIG_ROWS },
      ),
      OWNER,
    );
    expect(outcomes.get("pesada")).toMatchObject({ ok: true, compared: { ok: false } });
    expect(outcomes.get("total")).toMatchObject({
      ok: true,
      compared: { ok: false, error: { details: { skipped: true } } },
    });
  }, 60_000);

  /** Lo que pesa un período de `ROWS` filas, y un tope que admite `times` de esos, en MiB. */
  const ROWS = 5_000;
  const roomFor = (times: number): number => {
    const { input } = jobOf([["total", total, task]], { current: ROWS });
    return (resultMemoryBytes(input) * times) / (1024 * 1024);
  };

  for (const [quien, other] of [
    ["la misma persona", OWNER],
    ["otra persona", "persona-b"],
  ] as const) {
    it(`dos pedidos comparados a la vez, de ${quien}: cada uno recibe su cifra`, async () => {
      // Caben los dos sin comparar (2 períodos) y no con las dos comparaciones (4).
      const runner = runnerOf({ rowsMb: roomFor(2.5) });
      const job = () => jobOf([["total", total, task]], { current: ROWS, before: ROWS });
      const outcomes = await Promise.all([runner.run(job(), OWNER), runner.run(job(), other)]);
      for (const outcome of outcomes) expect(outcome.get("total")?.ok).toBe(true);
      expect(runner.reservedBytes()).toBe(0);
    });
  }

  it("con lugar para una sola comparación, la segunda cifra llega sin comparar", async () => {
    const runner = runnerOf({ rowsMb: roomFor(3.5) });
    const job = () => jobOf([["total", total, task]], { current: ROWS, before: ROWS });
    const [first, second] = await Promise.all([runner.run(job(), OWNER), runner.run(job(), OWNER)]);
    expect(first?.get("total")).toMatchObject({ ok: true, compared: { ok: true } });
    expect(second?.get("total")).toMatchObject({ ok: true, compared: { ok: false } });
    expect(runner.reservedBytes()).toBe(0);
  });
});
