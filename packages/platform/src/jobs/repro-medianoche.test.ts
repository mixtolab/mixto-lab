/**
 * Una fila `query_run.pruned` por día y por espacio, también cuando una corrida trae la hora de
 * ayer (ADR 0135). Parte del recorrido del informe de la frontera F1-3 (grave 2) y suma las
 * pruebas del candado, de la señal de corte y de dos corridas vivas a la vez. Los espacios y las
 * cantidades son inventados; la hora de la base se maneja con un reloj de prueba.
 */
import { createLogger, uuidv7 } from "@mixto/core";
import {
  auditLog,
  type Database,
  type DatabaseExecutor,
  queryRunPruneDay,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { housekeepingJob } from "./builtin";
import { closePruneDays, lockPruneDays, pruneQueryRuns } from "./query-run-prune";

const DAY = 24 * 3600_000;
const RETENTION = 90 * DAY;
const nowX = new Date("2030-03-10T23:59:50.000Z"); // la corrida X se tomó el día D
const nowY = new Date("2030-03-11T00:05:00.000Z"); // la corrida Y, el día D+1

let t: TestDatabase;
let db: Database;
beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});
beforeEach(async () => {
  await db.execute(sql`truncate query_run, query_run_prune_day`);
});

async function newWorkspace(): Promise<string> {
  const id = uuidv7();
  await db.insert(workspace).values({
    id,
    slug: `ws-${id.slice(-10)}`,
    name: "Espacio de prueba",
    timezone: "Etc/UTC",
    locale: "es",
    currency: "XTS",
    weekStart: 1,
  });
  return id;
}

async function insertOld(workspaceId: string, count: number, now: Date): Promise<void> {
  await db.execute(sql`
    insert into query_run (id, workspace_id, origin, status, duration_ms, created_at)
    select gen_random_uuid(), ${workspaceId}, 'editor', 'succeeded', 5,
           ${now.toISOString()}::timestamptz - ${RETENTION + 2 * DAY} * interval '1 millisecond'
    from generate_series(1, ${count})`);
}

/** Un reloj de la base que la prueba mueve a mano: la base "ya está en" la hora que se le dé. */
function testClock(initial: Date) {
  const state = { at: initial };
  return { state, read: async (_tx: DatabaseExecutor): Promise<Date> => state.at };
}

async function closedDays(workspaceId: string): Promise<{ day: string; runs: number }[]> {
  const rows = await db
    .select({ after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "query_run.pruned")))
    .orderBy(asc(auditLog.at), asc(auditLog.id));
  return rows.map((row) => row.after as { day: string; runs: number });
}

/** Cuántas conexiones esperan el turno de un espacio (`for no key update` sobre su fila). */
async function waitingOnTurn(): Promise<number> {
  const rows = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and query ilike '%for no key update%' and pid <> pg_backend_pid()`,
  );
  return Number(rows.rows[0]?.n);
}

async function untilWaitingOnTurn(settled: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (settled()) throw new Error("La operación terminó sin esperar el turno");
    if ((await waitingOnTurn()) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("La operación nunca llegó a esperar el turno");
}

describe("una fila por día y por espacio con una corrida que trae la hora de ayer", () => {
  it("la suma tardía de X no reabre el día que Y ya cerró", async () => {
    const id = await newWorkspace();
    const clock = testClock(nowX);
    // 1. X borra su primer lote: suma 30 al día D.
    await insertOld(id, 30, nowX);
    expect(await pruneQueryRuns(db, nowX, RETENTION, { clock: clock.read })).toBe(30);
    // 2. Y corre entera y cierra el día D con 30. La base ya está en D+1.
    clock.state.at = nowY;
    await pruneQueryRuns(db, nowY, RETENTION, { clock: clock.read });
    expect(await closePruneDays(db, nowY)).toBe(1);
    // 3. X sigue con su hora del día D y borra más historial vencido: va al día abierto.
    await insertOld(id, 20, nowX);
    expect(await pruneQueryRuns(db, nowX, RETENTION, { clock: clock.read })).toBe(20);
    expect(await db.select().from(queryRunPruneDay)).toMatchObject([
      { day: "2030-03-11", runs: 20 },
    ]);
    // 4. Los cierres siguientes cierran cada día una sola vez.
    expect(await closePruneDays(db, new Date("2030-03-11T01:05:00.000Z"))).toBe(0);
    expect(await closePruneDays(db, new Date("2030-03-12T01:05:00.000Z"))).toBe(1);

    const days = await closedDays(id);
    expect(days.filter((row) => row.day === "2030-03-10")).toHaveLength(1);
    expect(days).toEqual(
      [
        { day: "2030-03-10", runs: 30 },
        { day: "2030-03-11", runs: 20 },
      ].map((row) => expect.objectContaining(row)),
    );
    expect(days.reduce((sum, row) => sum + row.runs, 0)).toBe(50);
  });
});

describe("el candado entre la suma y el cierre", () => {
  it("la suma elige su día con la hora de la base leída después de tomar el candado", async () => {
    const id = await newWorkspace();
    const clock = testClock(nowX);
    await insertOld(id, 4, nowX);
    let released!: () => void;
    const hold = new Promise<void>((resolve) => {
      released = resolve;
    });
    let held!: () => void;
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    // Quien tiene el candado (un cierre) lo suelta cuando ya pasó la medianoche.
    const holder = db.transaction(async (tx) => {
      await lockPruneDays(tx, id);
      held();
      await hold;
    });
    await isHeld;
    let done = false;
    const prune = pruneQueryRuns(db, nowX, RETENTION, { clock: clock.read }).then((n) => {
      done = true;
      return n;
    });
    await untilWaitingOnTurn(() => done);
    clock.state.at = nowY; // pasa la medianoche mientras la suma espera
    released();
    await holder;
    expect(await prune).toBe(4);
    expect(await db.select().from(queryRunPruneDay)).toMatchObject([
      { day: "2030-03-11", runs: 4 },
    ]);
  });

  it("el cierre espera a la suma que ya empezó, y no cierra sin ella", async () => {
    const id = await newWorkspace();
    const clock = testClock(nowX);
    await insertOld(id, 6, nowX);
    await pruneQueryRuns(db, nowX, RETENTION, { clock: clock.read }); // día D con 6
    let released!: () => void;
    const hold = new Promise<void>((resolve) => {
      released = resolve;
    });
    let held!: () => void;
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    // Una suma en curso: tiene el candado y suma 5 más al día D antes de soltarlo.
    const adder = db.transaction(async (tx) => {
      await lockPruneDays(tx, id);
      held();
      await hold;
      await tx
        .update(queryRunPruneDay)
        .set({ runs: sql`${queryRunPruneDay.runs} + 5` })
        .where(eq(queryRunPruneDay.workspaceId, id));
    });
    await isHeld;
    let done = false;
    const close = closePruneDays(db, nowY).then((n) => {
      done = true;
      return n;
    });
    await untilWaitingOnTurn(() => done);
    released();
    await adder;
    expect(await close).toBe(1);
    expect(await closedDays(id)).toEqual([
      expect.objectContaining({ day: "2030-03-10", runs: 11 }),
    ]);
  });
});

describe("el turno es la fila del espacio, no un número suelto", () => {
  it("un turno tomado no hace esperar a otro espacio ni a quien inserta historial del mismo", async () => {
    const a = await newWorkspace();
    const b = await newWorkspace();
    await insertOld(b, 3, nowX);
    let released!: () => void;
    const hold = new Promise<void>((resolve) => {
      released = resolve;
    });
    let held!: () => void;
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    const advisory: number[] = [];
    // Los candados de aviso de esta conexión (el semáforo de las pruebas ya trae los suyos): tomar
    // el turno no suma ninguno.
    const countAdvisory = async (tx: DatabaseExecutor): Promise<number> => {
      const rows = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()`,
      );
      return Number(rows.rows[0]?.n);
    };
    const holder = db.transaction(async (tx) => {
      const before = await countAdvisory(tx);
      await lockPruneDays(tx, a);
      advisory.push((await countAdvisory(tx)) - before);
      held();
      await hold;
    });
    await isHeld;
    try {
      // Otro espacio suma y cierra sin esperar; el historial del espacio tomado se puede insertar.
      expect(await pruneQueryRuns(db, nowX, RETENTION)).toBe(3);
      expect(await closePruneDays(db, nowY)).toBe(1);
      await insertOld(a, 2, nowX);
    } finally {
      released();
      await holder;
    }
    expect(advisory).toEqual([0]);
    expect(await closedDays(b)).toEqual([expect.objectContaining({ runs: 3 })]);
  });
});

describe("la señal de corte", () => {
  it("con la señal activada entre dos lotes, la tarea no borra el segundo", async () => {
    const id = await newWorkspace();
    await insertOld(id, 25, nowX);
    const controller = new AbortController();
    // El reloj corre dentro del primer lote: ahí el programador da la tarea por fallida.
    const clock = async (_tx: DatabaseExecutor): Promise<Date> => {
      controller.abort();
      return nowX;
    };
    const removed = await pruneQueryRuns(db, nowX, RETENTION, {
      batchSize: 10,
      signal: controller.signal,
      clock,
    });
    expect(removed).toBe(10);
    const left = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from query_run where workspace_id = ${id}`,
    );
    expect(Number(left.rows[0]?.n)).toBe(15);
    expect(await db.select().from(queryRunPruneDay)).toMatchObject([{ runs: 10 }]);
  });

  it("con la señal ya activada no borra nada ni cierra días", async () => {
    const id = await newWorkspace();
    await insertOld(id, 5, nowX);
    await pruneQueryRuns(db, nowX, RETENTION);
    const controller = new AbortController();
    controller.abort();
    await insertOld(id, 5, nowX);
    expect(await pruneQueryRuns(db, nowX, RETENTION, { signal: controller.signal })).toBe(0);
    expect(await closePruneDays(db, nowY, { signal: controller.signal })).toBe(0);
    expect(await closedDays(id)).toEqual([]);
  });
});

describe("dos corridas vivas a la vez, una con la hora de ayer", () => {
  it("terminan con una fila por día y la misma suma", async () => {
    const id = await newWorkspace();
    const clock = testClock(nowX);
    const rounds = 12;
    const perRound = 7;
    let midnight = false;
    const lateRun = async (): Promise<void> => {
      for (let i = 0; i < rounds; i += 1) {
        await insertOld(id, perRound, nowX);
        // La corrida atrasada conserva la hora de ayer.
        await pruneQueryRuns(db, nowX, RETENTION, { clock: clock.read, batchSize: 3 });
        if (i === 3) midnight = true;
      }
    };
    const freshRun = async (): Promise<void> => {
      for (let i = 0; i < rounds; i += 1) {
        // Una sola lectura por vuelta, y el reloj avanza antes de usar esa hora: el `now` del
        // cierre nunca va por delante de la hora de la base (ADR 0135, "Lo que se supone"). Si la
        // medianoche pasa a mitad de vuelta, la toma la vuelta siguiente.
        const now = midnight ? nowY : nowX;
        clock.state.at = now;
        await pruneQueryRuns(db, now, RETENTION, { clock: clock.read, batchSize: 3 });
        await closePruneDays(db, now);
      }
    };
    await Promise.all([lateRun(), freshRun()]);
    // Lo que quede, también al día siguiente de todo.
    clock.state.at = new Date("2030-03-13T00:00:00.000Z");
    await pruneQueryRuns(db, clock.state.at, RETENTION, { clock: clock.read });
    clock.state.at = new Date("2030-03-14T00:00:00.000Z");
    await closePruneDays(db, clock.state.at);

    const days = await closedDays(id);
    const names = days.map((row) => row.day);
    expect(new Set(names).size).toBe(names.length);
    expect(days.reduce((sum, row) => sum + row.runs, 0)).toBe(rounds * perRound);
    expect(await db.select().from(queryRunPruneDay)).toEqual([]);
  });
});

describe("la tarea de limpieza", () => {
  it("pasa la señal de corte del programador hasta el borrado del historial", async () => {
    const id = await newWorkspace();
    const now = new Date();
    await insertOld(id, 5, now);
    const controller = new AbortController();
    controller.abort();
    await housekeepingJob().run({
      db,
      now,
      signal: controller.signal,
      logger: createLogger({ sink: () => {} }),
      job: { id: uuidv7(), kind: "housekeeping", workspaceId: null, payload: {} },
    });
    const left = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from query_run where workspace_id = ${id}`,
    );
    expect(Number(left.rows[0]?.n)).toBe(5);
  });
});
