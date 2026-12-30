/**
 * The request limit by fixed window (ADR 0125): the order of the keys, what is deducted and what is
 * not. The tests of each surface (the return from the provider and the connection tests) are in
 * `oidc.test.ts` and `../connection-test-limit.test.ts`.
 */
import { createLogger, uuidv7 } from "@mixto/core";
import { authThrottle, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { admit, oidcCallbackRules, type RateRule } from "./rate-limit";

let t: TestDatabase;
let db: Database;
const logger = createLogger({ level: "error", sink: () => {} });
const HOUR = 60 * 60_000;
const at = new Date("2031-06-07T08:00:00Z");

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});

const rule = (over: Partial<RateRule> & Pick<RateRule, "by">): RateRule => ({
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

const run = (rules: RateRule[]) => admit({ db, logger, now: () => at }, rules);

describe("el orden y el descuento de las reglas", () => {
  it("si una regla rechaza, lo contado antes se descuenta: la petición no se hizo", async () => {
    const personal = rule({ by: "person" });
    const shared = rule({ by: "connection", max: 1 });
    expect((await run([personal, shared])).ok).toBe(true);
    expect(await failuresOf(personal.key)).toBe(1);
    const rejected = await run([personal, shared]);
    expect(rejected).toMatchObject({ ok: false, by: "connection", subject: "alguien" });
    // The personal one stayed as it was before the rejection.
    expect(await failuresOf(personal.key)).toBe(1);
  });

  it("una regla personal agotada no toca a las compartidas que le siguen", async () => {
    const personal = rule({ by: "person", max: 1 });
    const shared = rule({ by: "connection", max: 5 });
    await run([personal, shared]);
    expect(await run([personal, shared])).toMatchObject({ ok: false, by: "person" });
    expect(await failuresOf(shared.key)).toBe(1);
  });

  it("dice hasta cuándo no cabe y cuántos segundos faltan", async () => {
    const only = rule({ by: "person", max: 1 });
    await run([only]);
    expect(await run([only])).toMatchObject({
      ok: false,
      until: new Date(at.getTime() + HOUR),
      retryAfterSeconds: 3600,
    });
  });

  it("al terminar bien solo se descuentan las reglas que no cuentan lo bueno", async () => {
    const keeps = rule({ by: "flow", refundOnSuccess: false });
    const refunds = rule({ by: "address", refundOnSuccess: true });
    const everyone = rule({ by: "global", refundOnSuccess: true });
    const admission = await run([everyone, refunds, keeps]);
    if (!admission.ok) throw new Error("tenía que caber");
    await admission.refundSuccess();
    expect(await failuresOf(keeps.key)).toBe(1);
    expect(await failuresOf(refunds.key)).toBe(0);
    expect(await failuresOf(everyone.key)).toBe(0);
  });

  it("descontar lo bueno devuelve el cupo: tantas entradas buenas como se quiera no bloquean", async () => {
    const address = rule({ by: "address", max: 1, refundOnSuccess: true });
    for (let i = 0; i < 10; i += 1) {
      const admission = await run([address]);
      if (!admission.ok) throw new Error("las entradas buenas no gastan cupo");
      await admission.refundSuccess();
    }
    expect((await run([address])).ok).toBe(true);
    expect(await run([address])).toMatchObject({ ok: false, by: "address" });
  });

  it("si la base falla al contar una regla, lo contado antes se devuelve y el error sale", async () => {
    const first = rule({ by: "person" });
    const second = rule({ by: "connection" });
    // A database that counts the first rule and fails on the second.
    let inserts = 0;
    const flaky = new Proxy(db, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (property !== "insert" || typeof value !== "function") return value;
        return (...args: unknown[]) => {
          inserts += 1;
          if (inserts === 2) throw new Error("la base se cayó");
          return Reflect.apply(value, target, args);
        };
      },
    });
    await expect(admit({ db: flaky, logger, now: () => at }, [first, second])).rejects.toThrow(
      "la base se cayó",
    );
    expect(await failuresOf(first.key)).toBe(0);
  });
});

describe("la limpieza de ventanas viejas", () => {
  it("al dejar pasar una petición se borran las ventanas que ya cerraron, y solo esas", async () => {
    const old = rule({ by: "person" });
    const recent = rule({ by: "person" });
    const dayAgo = new Date(at.getTime() - 24 * HOUR);
    const thirtyMinutesAgo = new Date(at.getTime() - 30 * 60_000);
    await admit({ db, logger, now: () => dayAgo }, [old]);
    await admit({ db, logger, now: () => thirtyMinutesAgo }, [recent]);
    // A one-hour window that started 30 minutes ago is still open: it is not touched.
    await run([rule({ by: "person" })]);
    expect(await failuresOf(old.key)).toBeUndefined();
    expect(await failuresOf(recent.key)).toBe(1);
  });

  it("la que cerró hace un momento ya no cuenta para nadie: se borra sin esperar un margen", async () => {
    // Before, the cleanup left five minutes of margin in case the process clock was skewed. It is
    // no longer needed: windows are cut with the same time they are counted with (the database's,
    // or the one injected here). That the process clock decides nothing is tested by
    // `rate-limit-clock.test.ts`, without injecting the time.
    const justClosed = rule({ by: "person" });
    const stillOpen = rule({ by: "person" });
    await admit({ db, logger, now: () => new Date(at.getTime() - HOUR - 2 * 60_000) }, [
      justClosed,
    ]);
    await admit({ db, logger, now: () => new Date(at.getTime() - HOUR + 2 * 60_000) }, [stillOpen]);
    await run([rule({ by: "person" })]);
    expect(await failuresOf(justClosed.key)).toBeUndefined();
    expect(await failuresOf(stillOpen.key)).toBe(1);
  });
});

describe("las llaves de la vuelta del proveedor", () => {
  const limits = { perFlow: 3, perAddress: 20, global: 200 };

  it("sin dirección no hay llave de dirección", () => {
    expect(oidcCallbackRules(limits, { flowCookie: "c", address: null }).map((r) => r.by)).toEqual([
      "global",
      "flow",
    ]);
    expect(
      oidcCallbackRules(limits, { flowCookie: "c", address: "198.51.100.1" }).map((r) => r.by),
    ).toEqual(["global", "address", "flow"]);
  });

  it("la llave del flujo es una huella: la cookie no queda en la tabla", () => {
    const [, flow] = oidcCallbackRules(limits, {
      flowCookie: "cookie-sellada-inventada",
      address: null,
    });
    expect(flow?.key).toMatch(/^o:f:[0-9a-f]{64}$/);
    expect(flow?.key).not.toContain("cookie-sellada-inventada");
  });

  it("solo la dirección y todos descuentan lo bueno; el flujo no", () => {
    const rules = oidcCallbackRules(limits, { flowCookie: "c", address: "198.51.100.1" });
    expect(rules.map((r) => [r.by, r.refundOnSuccess])).toEqual([
      ["global", true],
      ["address", true],
      ["flow", false],
    ]);
  });
});
