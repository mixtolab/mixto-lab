import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeCacheConformance } from "../testing/cache-conformance";
import { createManualClock } from "../testing/clock";
import { createMemoryCache } from "./memory";
import { createPostgresCache } from "./postgres";
import type { Cache } from "./types";

describeCacheConformance(
  "en memoria",
  async () => {
    const clock = createManualClock();
    return { cache: createMemoryCache({ now: clock.now }), clock };
  },
  { shared: false },
);

let test: TestDatabase;
beforeAll(async () => {
  test = await createTestDatabase();
});
afterAll(async () => {
  await test.drop();
});

describeCacheConformance(
  "en Postgres",
  async () => {
    await test.db.execute(sql`truncate cache_entry`);
    const clock = createManualClock();
    return {
      cache: createPostgresCache(test.db, { now: clock.now }),
      clock,
      sibling: () => createPostgresCache(test.db, { now: clock.now }),
    };
  },
  { shared: true },
);

describe("caché en memoria", () => {
  it("al llegar al tope saca la entrada usada hace más tiempo", async () => {
    const cache = createMemoryCache({ maxEntries: 2 });
    await cache.set("a", 1);
    await cache.set("b", 2);
    await cache.get("a");
    await cache.set("c", 3);
    expect(await cache.get("a")).toBe(1);
    expect(await cache.get("b")).toBeUndefined();
    expect(await cache.get("c")).toBe(3);
  });
});

describe("caché en Postgres", () => {
  it("sin reloj propio usa la hora de la base", async () => {
    await test.db.execute(sql`truncate cache_entry`);
    const cache = createPostgresCache(test.db);
    await cache.set("k", "v", { ttlMs: 60_000 });
    const rows = await test.db.execute<{ left: number }>(
      sql`select extract(epoch from expires_at - now()) as left from cache_entry where key = 'k'`,
    );
    const left = Number(rows.rows[0]?.left);
    expect(left).toBeGreaterThan(55);
    expect(left).toBeLessThanOrEqual(60);
    expect(await cache.get("k")).toBe("v");
  });
});

describe("caché en Postgres: renovar y soltar con conexiones de verdad", () => {
  /**
   * Cuántas conexiones de la base de prueba están esperando un candado de fila. Es lo que se
   * observa para saber que la operación ya está dentro de la base, esperando a la otra: no un
   * plazo.
   */
  async function waitingOnRowLock(): Promise<number> {
    const rows = await test.db.execute<{ waiting: number }>(
      sql`select count(*)::int as waiting from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
    );
    return Number(rows.rows[0]?.waiting);
  }

  async function untilWaiting(settled: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      if (settled()) throw new Error("La operación terminó sin esperar el candado de la fila");
      if ((await waitingOnRowLock()) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("La operación nunca llegó a esperar el candado de la fila");
  }

  /**
   * A tiene el reclamo y vigente. Otra conexión lo cambia a B dentro de una transacción sin
   * confirmar (así B "lo toma" justo mientras A actúa). A lanza `act` desde otra conexión, que
   * se queda esperando la fila. Al confirmar B, la base vuelve a evaluar la condición de A sobre
   * la fila ya cambiada: si la operación hubiera leído antes y escrito después, pisaría a B.
   */
  async function aTardeContraB(act: (cache: Cache) => Promise<boolean>) {
    await test.db.execute(sql`truncate cache_entry`);
    const cache = createPostgresCache(test.db);
    await cache.setIfAbsent("k", "A", { ttlMs: 60_000 });
    const before = await test.db.execute<{ expires_at: string }>(
      sql`select expires_at::text as expires_at from cache_entry where key = 'k'`,
    );
    const holder = await test.db.$client.connect();
    let pending: Promise<boolean> | undefined;
    let finished = false;
    try {
      await holder.query("begin");
      await holder.query(`update cache_entry set value = '"B"' where key = 'k'`);
      pending = act(createPostgresCache(test.db)).finally(() => {
        finished = true;
      });
      await untilWaiting(() => finished);
      await holder.query("commit");
    } catch (error) {
      await holder.query("rollback").catch(() => {});
      throw error;
    } finally {
      holder.release();
    }
    const result = await pending;
    const rows = await test.db.execute<{ value: string; expires_at: string }>(
      sql`select value, expires_at::text as expires_at from cache_entry where key = 'k'`,
    );
    return { result, row: rows.rows[0], expiresBefore: before.rows[0]?.expires_at };
  }

  it("renovar de A, que esperaba la fila mientras B la tomaba, no renueva a B", async () => {
    const { result, row, expiresBefore } = await aTardeContraB((cache) =>
      cache.renewIfOwner("k", "A", { ttlMs: 3_600_000 }),
    );
    expect(result).toBe(false);
    expect(row?.value).toBe('"B"');
    // El plazo no se alargó una hora.
    expect(row?.expires_at).toBe(expiresBefore);
  });

  it("soltar de A, que esperaba la fila mientras B la tomaba, no borra a B", async () => {
    const { result, row } = await aTardeContraB((cache) => cache.releaseIfOwner("k", "A"));
    expect(result).toBe(false);
    expect(row?.value).toBe('"B"');
  });

  it("al revés: si quien esperaba sigue siendo el dueño cuando la otra termina, sí actúa", async () => {
    await test.db.execute(sql`truncate cache_entry`);
    const cache = createPostgresCache(test.db);
    await cache.setIfAbsent("k", "A", { ttlMs: 60_000 });
    const holder = await test.db.$client.connect();
    let finished = false;
    let pending: Promise<boolean> | undefined;
    try {
      await holder.query("begin");
      // Otra operación toca la fila pero deja al mismo dueño.
      await holder.query(`update cache_entry set updated_at = now() where key = 'k'`);
      pending = cache.renewIfOwner("k", "A", { ttlMs: 3_600_000 }).finally(() => {
        finished = true;
      });
      await untilWaiting(() => finished);
      await holder.query("commit");
    } catch (error) {
      await holder.query("rollback").catch(() => {});
      throw error;
    } finally {
      holder.release();
    }
    expect(await pending).toBe(true);
    const rows = await test.db.execute<{ left: number }>(
      sql`select extract(epoch from expires_at - now()) as left from cache_entry where key = 'k'`,
    );
    expect(Number(rows.rows[0]?.left)).toBeGreaterThan(3_000);
  });

  it("dos dueños que renuevan y sueltan a la vez, cada uno por su conexión, no se pisan", async () => {
    // B es dueño de verdad antes de la ráfaga: el reclamo de A venció (el reloj es el de la
    // prueba) y B lo tomó. Así la ráfaga cruza dos dueños: las renovaciones y sueltas de A caen
    // sobre un reclamo que ya es de B, y las de B sobre el suyo. Con un solo dueño en la fila
    // no se vería si la comparación decide algo.
    await test.db.execute(sql`truncate cache_entry`);
    const clock = createManualClock();
    const fresh = () => createPostgresCache(test.db, { now: clock.now });
    await fresh().setIfAbsent("k", "A", { ttlMs: 1000 });
    clock.advance(1000);
    expect(await fresh().setIfAbsent("k", "B", { ttlMs: 60_000 })).toBe(true);
    const renewals = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        // A pide una hora; B, su plazo de siempre: si A renovara, se vería en el plazo.
        fresh().renewIfOwner("k", i % 2 === 0 ? "A" : "B", {
          ttlMs: i % 2 === 0 ? 3_600_000 : 60_000,
        }),
      ),
    );
    expect(renewals).toEqual(Array.from({ length: 30 }, (_, i) => i % 2 === 1));
    expect(await fresh().get("k")).toBe("B");
    const releases = await Promise.all(
      Array.from({ length: 30 }, (_, i) => fresh().releaseIfOwner("k", i % 2 === 0 ? "A" : "B")),
    );
    // Solo uno de los quince "B" borra; ningún "A" toca el reclamo de B.
    expect(releases.filter(Boolean)).toHaveLength(1);
    expect(releases.some((done, i) => done && i % 2 === 0)).toBe(false);
    expect(await fresh().get("k")).toBeUndefined();
  });

  it("el plazo de B es el suyo: ninguna renovación de A, en la ráfaga, se lo alarga", async () => {
    await test.db.execute(sql`truncate cache_entry`);
    const clock = createManualClock();
    const fresh = () => createPostgresCache(test.db, { now: clock.now });
    await fresh().setIfAbsent("k", "A", { ttlMs: 1000 });
    clock.advance(1000);
    await fresh().setIfAbsent("k", "B", { ttlMs: 60_000 });
    // Solo renueva A, y todas por conexiones distintas: ninguna es del dueño.
    const renewals = await Promise.all(
      Array.from({ length: 30 }, () => fresh().renewIfOwner("k", "A", { ttlMs: 3_600_000 })),
    );
    expect(renewals.filter(Boolean)).toHaveLength(0);
    clock.advance(59_999);
    expect(await fresh().get("k")).toBe("B");
    clock.advance(1);
    expect(await fresh().get("k")).toBeUndefined();
  });

  it("si A suelta justo cuando B reclama, B queda con su reclamo", async () => {
    // A emitió su suelta cuando su reclamo todavía valía (su reloj es el de su sentencia). Antes
    // de que la base la evalúe, B reclama lo vencido y todavía no confirma: la suelta de A se
    // queda esperando la fila. Al confirmar B, la base vuelve a evaluar la condición de A sobre
    // la fila de B, que está vigente: lo único que impide que la borre es comparar el dueño.
    await test.db.execute(sql`truncate cache_entry`);
    const clockA = createManualClock();
    const clockB = createManualClock();
    const cacheA = createPostgresCache(test.db, { now: clockA.now });
    await cacheA.setIfAbsent("k", "A", { ttlMs: 1000 });
    clockB.advance(1000);
    let finished = false;
    let release: Promise<boolean> | undefined;
    await test.db.transaction(async (tx) => {
      expect(
        await createPostgresCache(tx, { now: clockB.now }).setIfAbsent("k", "B", { ttlMs: 60_000 }),
      ).toBe(true);
      release = cacheA.releaseIfOwner("k", "A").finally(() => {
        finished = true;
      });
      await untilWaiting(() => finished);
    });
    expect(await release).toBe(false);
    expect(await createPostgresCache(test.db, { now: clockB.now }).get("k")).toBe("B");
  });

  it("lo mismo con la renovación de A: B queda con su reclamo y su plazo", async () => {
    await test.db.execute(sql`truncate cache_entry`);
    const clockA = createManualClock();
    const clockB = createManualClock();
    const cacheA = createPostgresCache(test.db, { now: clockA.now });
    await cacheA.setIfAbsent("k", "A", { ttlMs: 1000 });
    clockB.advance(1000);
    let finished = false;
    let renewal: Promise<boolean> | undefined;
    await test.db.transaction(async (tx) => {
      expect(
        await createPostgresCache(tx, { now: clockB.now }).setIfAbsent("k", "B", { ttlMs: 60_000 }),
      ).toBe(true);
      renewal = cacheA.renewIfOwner("k", "A", { ttlMs: 3_600_000 }).finally(() => {
        finished = true;
      });
      await untilWaiting(() => finished);
    });
    expect(await renewal).toBe(false);
    const cacheB = createPostgresCache(test.db, { now: clockB.now });
    expect(await cacheB.get("k")).toBe("B");
    clockB.advance(60_000);
    expect(await cacheB.get("k")).toBeUndefined();
  });
});
