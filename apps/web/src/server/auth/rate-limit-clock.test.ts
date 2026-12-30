/**
 * The request limit does not depend on the process clock (review, ADR 0125). Windows are measured
 * with the database time, and their cleanup too: a process with a skewed clock cannot delete a
 * current window, neither its own nor another instance's.
 *
 * Here `now` is not injected: it runs as in the app, with the database time, and only the process
 * clock is moved forward or back.
 */
import { createLogger, uuidv7 } from "@mixto/core";
import { authThrottle, type Database, pruneThrottle } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LONGEST_THROTTLE_WINDOW_MS } from "./policy";
import { admit, type RateRule } from "./rate-limit";

let t: TestDatabase;
let db: Database;
const logger = createLogger({ level: "error", sink: () => {} });
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});
afterEach(() => {
  vi.useRealTimers();
});

const rule = (over: Partial<RateRule> = {}): RateRule => ({
  by: "person",
  subject: "alguien",
  key: `x:${uuidv7()}`,
  max: 2,
  windowMs: HOUR,
  refundOnSuccess: false,
  ...over,
});

const failuresOf = async (key: string) =>
  (
    await db
      .select()
      .from(authThrottle)
      .where(eq(authThrottle.key, `w:${key}`))
  )[0]?.failures;

/** Skews this process's clock; the database's stays on time. */
const shiftProcessClock = (ms: number) =>
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });

describe.each([
  ["adelantado diez minutos", 10 * MINUTE],
  ["adelantado setenta minutos", 70 * MINUTE],
  ["adelantado un día", 24 * HOUR],
  ["atrasado setenta minutos", -70 * MINUTE],
])("con el reloj del proceso %s", (_name, shift) => {
  it("el tope se cumple igual: pasan `max` y la siguiente se rechaza", async () => {
    const only = rule();
    shiftProcessClock(shift);
    expect((await admit({ db, logger }, [only])).ok).toBe(true);
    expect((await admit({ db, logger }, [only])).ok).toBe(true);
    expect(await admit({ db, logger }, [only])).toMatchObject({ ok: false, by: "person" });
    expect(await failuresOf(only.key)).toBe(3);
  });

  it("la espera que se le dice a quien pide es la que falta de verdad", async () => {
    const only = rule({ max: 1 });
    shiftProcessClock(shift);
    expect((await admit({ db, logger }, [only])).ok).toBe(true);
    const rejected = await admit({ db, logger }, [only]);
    if (rejected.ok) throw new Error("la segunda no cabe");
    // The window is one hour and has just opened: almost all of it is left.
    expect(rejected.retryAfterSeconds).toBeGreaterThan(59 * 60);
    expect(rejected.retryAfterSeconds).toBeLessThanOrEqual(60 * 60);
  });

  it("dejar pasar una petición no borra la ventana vigente de otra llave", async () => {
    const other = rule({ max: 1 });
    // Another instance counts it, with its clock on time.
    expect((await admit({ db, logger }, [other])).ok).toBe(true);
    shiftProcessClock(shift);
    expect((await admit({ db, logger }, [rule()])).ok).toBe(true);
    expect(await failuresOf(other.key)).toBe(1);
    expect(await admit({ db, logger }, [other])).toMatchObject({ ok: false, by: "person" });
  });

  it("la limpieza de la entrada con contraseña y la de las tareas no tocan una ventana", async () => {
    const live = rule({ max: 1 });
    expect((await admit({ db, logger }, [live])).ok).toBe(true);
    shiftProcessClock(shift);
    // As `throttle.ts` runs it after a good sign-in, with the process time.
    const at = new Date();
    await pruneThrottle(db, new Date(at.getTime() - LONGEST_THROTTLE_WINDOW_MS), at);
    expect(await failuresOf(live.key)).toBe(1);
  });
});

describe("la limpieza de las ventanas, con la hora de la base", () => {
  it("una ventana que cerró hace más que la más larga se borra al dejar pasar una petición", async () => {
    const closed = rule();
    expect((await admit({ db, logger }, [closed])).ok).toBe(true);
    // It is aged in the database: it started two hours ago.
    await db
      .update(authThrottle)
      .set({ lastAttemptAt: new Date(Date.now() - 2 * HOUR) })
      .where(eq(authThrottle.key, `w:${closed.key}`));
    const live = rule();
    expect((await admit({ db, logger }, [live])).ok).toBe(true);
    expect(await failuresOf(closed.key)).toBeUndefined();
    expect(await failuresOf(live.key)).toBe(1);
  });
});
