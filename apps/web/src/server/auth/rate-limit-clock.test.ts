/**
 * El límite de peticiones no depende del reloj del proceso (revisión, ADR 0125). Las
 * ventanas se miden con la hora de la base, y su limpieza también: un proceso con el reloj corrido
 * no puede borrar una ventana vigente, ni la suya ni la de otra instancia.
 *
 * Aquí no se inyecta `now`: se corre como en la app, con la hora de la base, y se adelanta o se
 * atrasa solo el reloj del proceso.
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

/** Corre el reloj de este proceso; el de la base sigue en su hora. */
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
    // La ventana es de una hora y se acaba de abrir: falta casi toda.
    expect(rejected.retryAfterSeconds).toBeGreaterThan(59 * 60);
    expect(rejected.retryAfterSeconds).toBeLessThanOrEqual(60 * 60);
  });

  it("dejar pasar una petición no borra la ventana vigente de otra llave", async () => {
    const other = rule({ max: 1 });
    // La cuenta otra instancia, con su reloj en hora.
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
    // Como la corre `throttle.ts` después de una entrada buena, con la hora del proceso.
    const at = new Date();
    await pruneThrottle(db, new Date(at.getTime() - LONGEST_THROTTLE_WINDOW_MS), at);
    expect(await failuresOf(live.key)).toBe(1);
  });
});

describe("la limpieza de las ventanas, con la hora de la base", () => {
  it("una ventana que cerró hace más que la más larga se borra al dejar pasar una petición", async () => {
    const closed = rule();
    expect((await admit({ db, logger }, [closed])).ok).toBe(true);
    // Se la envejece en la base: empezó hace dos horas.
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
