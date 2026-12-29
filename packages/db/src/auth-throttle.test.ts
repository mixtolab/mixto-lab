import { uuidv7 } from "@mixto/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  clearAttempts,
  countAttempt,
  countInWindow,
  pruneThrottle,
  pruneWindows,
  releaseAttempt,
  releaseInWindow,
  type ThrottlePolicy,
  throttleState,
  type WindowPolicy,
} from "./auth-throttle";
import type { Database } from "./client";
import { authThrottle, user } from "./schema";
import { createTestDatabase, type TestDatabase } from "./test-database";

let t: TestDatabase;
let db: Database;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});

const MINUTE = 60_000;
const POLICY: ThrottlePolicy = { maxFailures: 10, windowMs: 15 * MINUTE, lockMs: 15 * MINUTE };
const START = new Date("2031-03-04T10:00:00Z");
const at = (ms: number) => new Date(START.getTime() + ms);
const newKey = () => `e:${uuidv7()}`;

async function fail(key: string, times: number, from = 0) {
  for (let i = 0; i < times; i += 1) {
    expect(await countAttempt(db, key, POLICY, at(from + i * 1000))).toEqual({ blocked: false });
  }
}

describe("intentos fallidos seguidos", () => {
  it("diez fallos seguidos bloquean el siguiente", async () => {
    const key = newKey();
    await fail(key, 10);
    const eleventh = await countAttempt(db, key, POLICY, at(11_000));
    expect(eleventh).toEqual({ blocked: true, until: at(9000 + POLICY.lockMs) });
    expect(await throttleState(db, key, at(11_000))).toEqual(eleventh);
  });

  it("nueve fallos no bloquean", async () => {
    const key = newKey();
    await fail(key, 9);
    expect(await throttleState(db, key, at(10_000))).toEqual({ blocked: false });
  });

  it("un intento bloqueado no alarga el bloqueo", async () => {
    const key = newKey();
    await fail(key, 10);
    const until = at(9000 + POLICY.lockMs);
    for (const ms of [20_000, 5 * MINUTE, 14 * MINUTE]) {
      expect(await countAttempt(db, key, POLICY, at(ms))).toEqual({ blocked: true, until });
    }
  });

  it("al vencer el bloqueo se puede intentar otra vez, con la cuenta en cero", async () => {
    const key = newKey();
    await fail(key, 10);
    const after = 9000 + POLICY.lockMs;
    expect(await throttleState(db, key, at(after))).toEqual({ blocked: false });
    await fail(key, 10, after);
    expect((await countAttempt(db, key, POLICY, at(after + 11_000))).blocked).toBe(true);
  });

  it("un intento bueno borra la cuenta", async () => {
    const key = newKey();
    await fail(key, 9);
    await clearAttempts(db, key);
    await fail(key, 9, 10_000);
    expect(await throttleState(db, key, at(20_000))).toEqual({ blocked: false });
  });

  it("fallos separados por más de la ventana no son seguidos", async () => {
    const key = newKey();
    await fail(key, 9);
    await fail(key, 9, 8000 + POLICY.windowMs + 1);
    const [row] = await db.select().from(authThrottle).where(eq(authThrottle.key, key));
    expect(row?.failures).toBe(9);
    expect(row?.blockedUntil).toBeNull();
  });

  it("cada clave lleva su cuenta", async () => {
    const one = newKey();
    const other = newKey();
    await fail(one, 10);
    expect(await countAttempt(db, other, POLICY, at(11_000))).toEqual({ blocked: false });
  });

  it("veinte intentos a la vez: pasan diez y el resto queda bloqueado", async () => {
    const key = newKey();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => countAttempt(db, key, POLICY, START)),
    );
    expect(results.filter((r) => !r.blocked)).toHaveLength(10);
    expect(results.filter((r) => r.blocked)).toHaveLength(10);
  });

  it("un intento que se cruza con el borrado de otro bueno igual se cuenta", async () => {
    const key = newKey();
    await fail(key, 3);
    let crossed: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      await clearAttempts(tx, key);
      // The other attempt arrives when the row was already deleted but the delete is not yet
      // committed: it finds it, waits, and on committing the delete it is no longer there.
      crossed = countAttempt(db, key, POLICY, at(5000));
      await tx.execute("select pg_sleep(0.1)");
    });
    expect(await crossed).toEqual({ blocked: false });
    const [row] = await db.select().from(authThrottle).where(eq(authThrottle.key, key));
    expect(row).toMatchObject({ failures: 1, blockedUntil: null });
  });

  it("descontar un intento que no fue fallo deja la cuenta como estaba", async () => {
    const key = newKey();
    await fail(key, 3);
    await releaseAttempt(db, key, POLICY);
    const [row] = await db.select().from(authThrottle).where(eq(authThrottle.key, key));
    expect(row).toMatchObject({ failures: 2, blockedUntil: null });
    // It never goes below zero, and subtracting a key that does not exist does nothing.
    for (let i = 0; i < 5; i += 1) await releaseAttempt(db, key, POLICY);
    const [emptied] = await db.select().from(authThrottle).where(eq(authThrottle.key, key));
    expect(emptied?.failures).toBe(0);
    await releaseAttempt(db, newKey(), POLICY);
  });

  it("si el intento que llegó al máximo no fue fallo, descontarlo levanta el bloqueo", async () => {
    const key = newKey();
    await fail(key, 10);
    expect((await throttleState(db, key, at(10_000))).blocked).toBe(true);
    await releaseAttempt(db, key, POLICY);
    expect(await throttleState(db, key, at(10_000))).toEqual({ blocked: false });
    // Nine real failures were left: one more blocks again.
    expect(await countAttempt(db, key, POLICY, at(11_000))).toEqual({ blocked: false });
    expect((await countAttempt(db, key, POLICY, at(12_000))).blocked).toBe(true);
  });

  it("la limpieza borra lo viejo y respeta los bloqueos vigentes y lo reciente", async () => {
    const old = newKey();
    const locked = newKey();
    const recent = newKey();
    await fail(old, 3);
    await fail(locked, 10);
    await fail(recent, 1, 30 * MINUTE);
    // At 5 minutes, with the cutoff at "now": the block of `locked` is still in force.
    await pruneThrottle(db, at(5 * MINUTE), at(5 * MINUTE));
    const left = async (key: string) =>
      (await db.select().from(authThrottle).where(eq(authThrottle.key, key))).length;
    expect(await left(old)).toBe(0);
    expect(await left(locked)).toBe(1);
    expect(await left(recent)).toBe(1);
  });
});

describe("el correo se guarda en minúsculas", () => {
  it("la base rechaza un correo con mayúsculas", async () => {
    await expect(
      db.insert(user).values({ name: "Persona de prueba", email: "Alguien@example.test" }),
    ).rejects.toMatchObject({ cause: { constraint: "user_email_lowercase_check" } });
  });
});

describe("ventana fija: a lo más N por ventana", () => {
  const WINDOW: WindowPolicy = { max: 3, windowMs: 60 * MINUTE };
  const newWindowKey = () => `ct:${uuidv7()}`;
  const count = (key: string, ms: number, policy: WindowPolicy = WINDOW) =>
    countInWindow(db, key, policy, at(ms));
  const rowOf = async (key: string) =>
    (
      await db
        .select()
        .from(authThrottle)
        .where(eq(authThrottle.key, `w:${key}`))
    )[0];

  it("deja pasar `max` y rechaza la siguiente hasta que cierra la ventana", async () => {
    const key = newWindowKey();
    for (let i = 0; i < 3; i += 1) expect((await count(key, i * 1000)).blocked).toBe(false);
    // How long is left is said by the database, with the same time it counted with.
    expect(await count(key, 3000)).toEqual({
      blocked: true,
      until: at(60 * MINUTE),
      retryAfterMs: 60 * MINUTE - 3000,
    });
    expect(await count(key, 60 * MINUTE - 1)).toEqual({
      blocked: true,
      until: at(60 * MINUTE),
      retryAfterMs: 1,
    });
    // When the window closes, the quota comes back whole.
    expect(await count(key, 60 * MINUTE)).toEqual({
      blocked: false,
      windowStartedAt: at(60 * MINUTE),
    });
  });

  it("espaciar las peticiones no reinicia la cuenta (a diferencia de la serie de fallos)", async () => {
    const key = newWindowKey();
    // One every 14 minutes: with the streak of failures rule each one would restart the wait.
    for (let i = 0; i < 3; i += 1) expect((await count(key, i * 14 * MINUTE)).blocked).toBe(false);
    expect((await count(key, 42 * MINUTE)).blocked).toBe(true);
  });

  it("rechazar no cuenta ni alarga el bloqueo, por muchos rechazos que lleguen", async () => {
    const key = newWindowKey();
    for (let i = 0; i < 3; i += 1) await count(key, i);
    for (let i = 0; i < 20; i += 1) expect((await count(key, 10_000 + i)).blocked).toBe(true);
    expect((await rowOf(key))?.failures).toBe(4);
    // It ends when the window the first opened closes, not when the last rejection arrived.
    expect((await count(key, 60 * MINUTE)).blocked).toBe(false);
  });

  it("peticiones a la vez no pasan del máximo", async () => {
    const key = newWindowKey();
    const results = await Promise.all(
      Array.from({ length: 40 }, () => countInWindow(db, key, { max: 7, windowMs: 60 * MINUTE })),
    );
    expect(results.filter((r) => !r.blocked)).toHaveLength(7);
    expect(results.filter((r) => r.blocked)).toHaveLength(33);
  });

  it("sin `now` mide con la hora de la base", async () => {
    const key = newWindowKey();
    const first = await countInWindow(db, key, WINDOW);
    if (first.blocked) throw new Error("la primera petición tiene que caber");
    expect(Math.abs(first.windowStartedAt.getTime() - Date.now())).toBeLessThan(60_000);
  });

  it("descontar libera un cupo, también cuando ya había rechazos", async () => {
    const key = newWindowKey();
    const opened = await count(key, 0);
    if (opened.blocked) throw new Error("la primera petición tiene que caber");
    await count(key, 1);
    await count(key, 2);
    expect((await count(key, 3)).blocked).toBe(true);
    await releaseInWindow(db, key, WINDOW, opened.windowStartedAt);
    // Two were left counted: one more fits, and after that it is full again.
    expect((await count(key, 4)).blocked).toBe(false);
    expect((await count(key, 5)).blocked).toBe(true);
  });

  it("descontar no baja de cero", async () => {
    const key = newWindowKey();
    const opened = await count(key, 0);
    if (opened.blocked) throw new Error("la primera petición tiene que caber");
    await releaseInWindow(db, key, WINDOW, opened.windowStartedAt);
    await releaseInWindow(db, key, WINDOW, opened.windowStartedAt);
    expect((await rowOf(key))?.failures).toBe(0);
  });

  it("descontar una petición de una ventana que ya cerró no toca la nueva", async () => {
    const key = newWindowKey();
    const old = await count(key, 0);
    if (old.blocked) throw new Error("la primera petición tiene que caber");
    const next = await count(key, 61 * MINUTE);
    if (next.blocked) throw new Error("la ventana nueva tiene que abrir");
    await releaseInWindow(db, key, WINDOW, old.windowStartedAt);
    expect((await rowOf(key))?.failures).toBe(1);
  });

  it("una llave de ventana y una de serie con el mismo nombre no se mezclan", async () => {
    const key = `shared-${uuidv7()}`;
    const policy: ThrottlePolicy = { maxFailures: 2, windowMs: 15 * MINUTE, lockMs: 15 * MINUTE };
    await countAttempt(db, key, policy, at(0));
    await countAttempt(db, key, policy, at(1));
    expect((await countAttempt(db, key, policy, at(2))).blocked).toBe(true);
    expect((await count(key, 3)).blocked).toBe(false);
  });

  it("la limpieza no borra una ventana que sigue vigente, y sí la que ya cerró", async () => {
    const live = newWindowKey();
    const closed = newWindowKey();
    await count(live, 0);
    await count(closed, -2 * MINUTE);
    // At 58 minutes both are still open. The cleanup cuts at a window's distance.
    await pruneWindows(db, WINDOW.windowMs, at(58 * MINUTE));
    expect(await rowOf(live)).toBeDefined();
    expect(await rowOf(closed)).toBeDefined();
    // At 59, that of `closed` closed a minute ago and that of `live` is still open.
    expect(await pruneWindows(db, WINDOW.windowMs, at(59 * MINUTE))).toBeGreaterThanOrEqual(1);
    expect(await rowOf(live)).toBeDefined();
    expect(await rowOf(closed)).toBeUndefined();
  });

  it("la limpieza de ventanas no toca las series de fallos, por viejas que sean", async () => {
    const series = newKey();
    await countAttempt(db, series, POLICY, at(-24 * 60 * MINUTE));
    await pruneWindows(db, 0, at(0));
    expect(await db.select().from(authThrottle).where(eq(authThrottle.key, series))).toHaveLength(
      1,
    );
  });

  // What follows runs as in the app: without `now`, the windows are measured with the database
  // time. The time whoever cleans brings (its process's) may be skewed: it decides nothing.
  describe("la hora de quien limpia no decide qué ventana sigue vigente", () => {
    const DAY = 24 * 60 * MINUTE;
    const live = async () => {
      const key = newWindowKey();
      const opened = await countInWindow(db, key, WINDOW);
      if (opened.blocked) throw new Error("la primera petición tiene que caber");
      return key;
    };

    it.each([
      ["adelantada una hora", 60 * MINUTE],
      ["adelantada un día", DAY],
      ["atrasada un día", -DAY],
    ])(
      "con la hora del proceso %s, `pruneThrottle` no borra una ventana vigente",
      async (_name, shift) => {
        const key = await live();
        const processNow = new Date(Date.now() + shift);
        // As password sign-in and the tasks call it: cutting at the longest window.
        await pruneThrottle(db, new Date(processNow.getTime() - WINDOW.windowMs), processNow);
        expect((await rowOf(key))?.failures).toBe(1);
      },
    );

    it("`pruneThrottle` borra la ventana que cerró hace más que su distancia, medida en la base", async () => {
      const closed = await live();
      const stillOpen = await live();
      await db
        .update(authThrottle)
        .set({ lastAttemptAt: new Date(Date.now() - 61 * MINUTE) })
        .where(eq(authThrottle.key, `w:${closed}`));
      // The caller's time is a day behind: the distance (one hour) is what counts.
      const processNow = new Date(Date.now() - DAY);
      const removed = await pruneThrottle(
        db,
        new Date(processNow.getTime() - WINDOW.windowMs),
        processNow,
      );
      expect(removed).toBeGreaterThanOrEqual(1);
      expect(await rowOf(closed)).toBeUndefined();
      expect(await rowOf(stillOpen)).toBeDefined();
    });

    it("`pruneThrottle` sigue borrando las series viejas con la hora de quien llama", async () => {
      const old = newKey();
      const recent = newKey();
      await countAttempt(db, old, POLICY, at(0));
      await countAttempt(db, recent, POLICY, at(50 * MINUTE));
      await pruneThrottle(db, at(30 * MINUTE), at(60 * MINUTE));
      expect(await db.select().from(authThrottle).where(eq(authThrottle.key, old))).toEqual([]);
      expect(await db.select().from(authThrottle).where(eq(authThrottle.key, recent))).toHaveLength(
        1,
      );
    });

    it("cuánto falta para que cierre la ventana lo resta la base", async () => {
      const key = newWindowKey();
      const policy: WindowPolicy = { max: 1, windowMs: 60 * MINUTE };
      await countInWindow(db, key, policy);
      const rejected = await countInWindow(db, key, policy);
      if (!rejected.blocked) throw new Error("la segunda no cabe");
      expect(rejected.retryAfterMs).toBeGreaterThan(59 * MINUTE);
      expect(rejected.retryAfterMs).toBeLessThanOrEqual(60 * MINUTE);
    });
  });
});
