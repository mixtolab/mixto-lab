/**
 * The security events of the sign-in (SR-07, ADR 0122), against a real database: a sign-in that
 * works, a sign-out, a failed attempt and a blocked attempt each leave their line, with the person
 * and the route, and none carries the password, the token or the typed email. The data is made up.
 */
import { createHash } from "node:crypto";
import { createLogger } from "@mixto/core";
import { account, authThrottle, type Database, session } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AuthConfig, createAuth } from "./auth";
import { hashPassword } from "./password-hash";
import { EMAIL_THROTTLE, SECURITY_LOG_LIMITS } from "./policy";
import { createSecurityLog } from "./security-log";
import { type AuthService, createAuthService, type WithHeaders } from "./service";
import { createUserWithPassword } from "./users";

// They count attempts and cross sessions: they run the same scrypt with a small cost. And it lets
// something run just after checking a password: that way a test changes the saved one at the moment
// a sign-in has already taken it as good.
const hooks = vi.hoisted(() => ({ afterVerify: null as null | (() => Promise<void>) }));
vi.mock("./password-hash", async (importOriginal) => {
  const cheap = (await import("./testing/cheap-password-hash")).withCheapCost(
    await importOriginal(),
  );
  return {
    ...cheap,
    verifyPassword: async (hash: string, password: string) => {
      const ok = await cheap.verifyPassword(hash, password);
      const run = hooks.afterVerify;
      hooks.afterVerify = null;
      await run?.();
      return ok;
    },
  };
});

let t: TestDatabase;
let db: Database;

const CONFIG: AuthConfig = {
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "s".repeat(40),
  CLIENT_IP_HEADER: undefined,
  TRUSTED_PROXIES: [],
};
const PASSWORD = "una clave bien larga 1";
const WRONG = "otra clave que nadie usa 9";
const START = new Date("2031-03-04T10:00:00Z").getTime();

type Line = Record<string, unknown>;

/**
 * What a test uses to sign in and to read the log: its lines, its clock and a service that writes
 * only there. None of this is shared between tests (ADR 0168): a test that Vitest cuts by deadline
 * does not have its loop stopped, and with the lists in the module it kept writing into those the
 * next test was already counting.
 */
function openLog(
  options: {
    level?: "debug" | "info";
    config?: AuthConfig;
    resolveAddress?: () => null;
    /** Whether the service notes the address the request brings. By default, yes. */
    addressFromHeader?: boolean;
  } = {},
) {
  let at = START;
  const lines: Line[] = [];
  const raw: string[] = [];
  const logger = createLogger({
    level: options.level ?? "debug",
    sink: (line) => {
      raw.push(line);
      lines.push(JSON.parse(line) as Line);
    },
  });
  const now = () => new Date(at);
  const securityLog = createSecurityLog({ logger, now, timers: false });
  const auth = createAuth({
    db,
    config: options.config ?? CONFIG,
    logger,
    now,
    securityLog,
    ...(options.resolveAddress ? { resolveAddress: options.resolveAddress } : {}),
  });
  const service: AuthService = createAuthService(auth, db, logger, {
    securityLog,
    ...(options.addressFromHeader === false
      ? {}
      : { addressOf: (headers: Headers) => headers.get("x-test-address") }),
  });
  return {
    service,
    securityLog,
    lines,
    raw,
    named: (msg: string) => lines.filter((line) => line.msg === msg),
    everything: () => raw.join("\n"),
    /**
     * Moves forward the clock of the log and of the limit: it is the only thing that moves their
     * windows.
     */
    advance(ms: number) {
      at += ms;
    },
  };
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});
beforeEach(async () => {
  await db.delete(authThrottle);
});

let counter = 0;
async function newPerson() {
  counter += 1;
  return createUserWithPassword(db, {
    email: `persona.registro${counter}@example.test`,
    name: `Persona ${counter}`,
    password: PASSWORD,
  });
}

const request = (extra: Record<string, string> = {}) =>
  new Headers({
    "x-request-id": "req-prueba-0001",
    "x-mixto-path": "/login",
    "x-test-address": "198.51.100.7",
    ...extra,
  });

function cookiesFrom(response: WithHeaders<unknown>): Headers {
  const pairs = response.responseHeaders
    .getSetCookie()
    .map((line) => line.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="));
  return new Headers(pairs.length > 0 ? { cookie: pairs.join("; ") } : {});
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("entrar con contraseña", () => {
  it("una entrada que funciona deja auth.signed_in con la persona y la ruta", async () => {
    const log = openLog();
    const person = await newPerson();
    const signedIn = await log.service.signIn(
      { email: person.email, password: PASSWORD },
      request(),
    );
    expect(signedIn.result).toEqual({ ok: true, userId: person.id });

    expect(log.named("auth.signed_in")).toEqual([
      expect.objectContaining({
        level: "info",
        userId: person.id,
        method: "password",
        route: "/login",
        requestId: "req-prueba-0001",
        address: "198.51.100.7",
      }),
    ]);
    expect(log.named("auth.sign_in_failed")).toHaveLength(0);
  });

  it("no lleva la contraseña, el token de la sesión, la cookie ni el correo", async () => {
    const log = openLog();
    const person = await newPerson();
    const signedIn = await log.service.signIn(
      { email: person.email, password: PASSWORD },
      request(),
    );
    const cookie = cookiesFrom(signedIn).get("cookie") ?? "";
    const token = decodeURIComponent(cookie.split("=")[1] ?? "").split(".")[0] ?? "";
    expect(token.length).toBeGreaterThan(10);
    const written = log.everything();
    expect(written).not.toContain(PASSWORD);
    expect(written).not.toContain(token);
    expect(written).not.toContain(person.email);
  });

  it("una entrada que la librería dio por buena pero que ya no vale se anota como fallo, no como entrada", async () => {
    const log = openLog();
    const person = await newPerson();
    // While the password is being checked, something else changes it (a recovery link): the session
    // born with the previous one is not valid.
    hooks.afterVerify = async () => {
      await db
        .update(account)
        .set({ password: await hashPassword("una clave distinta 7") })
        .where(eq(account.userId, person.id));
    };
    const attempt = await log.service.signIn(
      { email: person.email, password: PASSWORD },
      request(),
    );
    expect(attempt.result).toEqual({ ok: false, reason: "invalid_credentials" });
    expect(log.named("auth.signed_in")).toHaveLength(0);
    expect(log.named("auth.sign_in_failed")).toEqual([
      expect.objectContaining({ reason: "session_superseded", userId: person.id }),
    ]);
  });
});

describe("intentos fallidos", () => {
  it("contraseña equivocada de una cuenta que existe: auth.sign_in_failed con su persona", async () => {
    const log = openLog();
    const person = await newPerson();
    await log.service.signIn({ email: person.email, password: WRONG }, request());
    expect(log.named("auth.sign_in_failed")).toEqual([
      expect.objectContaining({
        level: "warn",
        reason: "invalid_credentials",
        known: true,
        userId: person.id,
        route: "/login",
        requestId: "req-prueba-0001",
        address: "198.51.100.7",
      }),
    ]);
    expect(log.everything()).not.toContain(WRONG);
    expect(log.everything()).not.toContain(person.email);
  });

  it("un correo que no existe también se anota, sin persona y sin el correo", async () => {
    const log = openLog();
    await log.service.signIn({ email: "nadie.registro@example.test", password: WRONG }, request());
    const [line] = log.named("auth.sign_in_failed");
    expect(line).toMatchObject({ known: false, reason: "invalid_credentials" });
    expect(line).not.toHaveProperty("userId");
    expect(log.everything()).not.toContain("nadie.registro");
  });

  it("cinco intentos bajo el bloqueo dejan cinco líneas, una por intento", async () => {
    const log = openLog();
    const person = await newPerson();
    for (let i = 0; i < 5; i += 1) {
      await log.service.signIn({ email: person.email, password: WRONG }, request());
    }
    expect(log.named("auth.sign_in_failed")).toHaveLength(5);
    expect(log.named("auth.sign_in_failed").every((line) => line.userId === person.id)).toBe(true);
  });

  it("si lo escrito en el campo del correo es una contraseña pegada por error, ni ella ni su huella llegan al registro", async () => {
    const log = openLog();
    const pasted = "Mi-Clave-Secreta-Pegada-123";
    await log.service.signIn({ email: pasted, password: pasted }, request());
    await log.service.signIn({ email: `${pasted}@example.test`, password: WRONG }, request());
    const written = log.everything();
    expect(log.named("auth.sign_in_failed")).toHaveLength(2);
    for (const secret of [pasted, pasted.toLowerCase(), WRONG]) {
      expect(written).not.toContain(secret);
      expect(written).not.toContain(sha(secret));
      expect(written).not.toContain(`e:${sha(secret)}`);
    }
    // Nor the fingerprint with which the limit counts the email's attempts.
    expect(written).not.toContain(sha(`${pasted.toLowerCase()}@example.test`));
  });

  it("el correo o la contraseña vacíos también se anotan", async () => {
    const log = openLog();
    await log.service.signIn({ email: "", password: WRONG }, request());
    await log.service.signIn({ email: "alguien@example.test", password: "" }, request());
    expect(log.named("auth.sign_in_failed")).toHaveLength(2);
  });

  it("sin la cabecera de dirección configurada no se anota ninguna dirección", async () => {
    const log = openLog();
    const headers = request();
    headers.delete("x-test-address");
    await log.service.signIn({ email: "nadie@example.test", password: WRONG }, headers);
    expect(log.named("auth.sign_in_failed")[0]).not.toHaveProperty("address");
  });

  it("un intento que el límite rechaza deja auth.sign_in_blocked, una vez, y el resto en el resumen", async () => {
    const log = openLog();
    const person = await newPerson();
    for (let i = 0; i < EMAIL_THROTTLE.maxFailures; i += 1) {
      await log.service.signIn({ email: person.email, password: WRONG }, request());
    }
    for (let i = 0; i < 20; i += 1) {
      const blocked = await log.service.signIn({ email: person.email, password: WRONG }, request());
      expect(blocked.result).toMatchObject({ ok: false, reason: "too_many_attempts" });
    }
    expect(log.named("auth.sign_in_blocked")).toHaveLength(1);
    expect(log.named("auth.sign_in_blocked")[0]).toMatchObject({ by: "email" });
    // A blocked attempt is not one more failure: it is not counted twice.
    expect(log.named("auth.sign_in_failed")).toHaveLength(EMAIL_THROTTLE.maxFailures);
    log.advance(61_000);
    await log.service.signIn({ email: "otra.persona@example.test", password: WRONG }, request());
    expect(log.everything()).not.toContain(sha(person.email));
  });
});

describe("salir", () => {
  it("al salir queda auth.signed_out con la persona y la ruta", async () => {
    const log = openLog();
    const person = await newPerson();
    const signedIn = await log.service.signIn(
      { email: person.email, password: PASSWORD },
      request(),
    );
    log.lines.length = 0;
    log.raw.length = 0;
    const cookies = cookiesFrom(signedIn);
    cookies.set("x-request-id", "req-salida-0001");
    cookies.set("x-mixto-path", "/api/auth/sign-out");
    await log.service.signOut(cookies);
    expect(log.named("auth.signed_out")).toEqual([
      expect.objectContaining({
        level: "info",
        userId: person.id,
        route: "/api/auth/sign-out",
        requestId: "req-salida-0001",
      }),
    ]);
    const token =
      decodeURIComponent((cookies.get("cookie") ?? "").split("=")[1] ?? "").split(".")[0] ?? "";
    expect(log.everything()).not.toContain(token);
  });

  it("salir sin sesión no es una salida: no deja línea", async () => {
    const log = openLog();
    await log.service.signOut(new Headers());
    expect(log.named("auth.signed_out")).toHaveLength(0);
  });

  it("si la base no borra la sesión, no queda auth.signed_out: la sesión sigue viva", async () => {
    const log = openLog();
    const person = await newPerson();
    const signedIn = await log.service.signIn(
      { email: person.email, password: PASSWORD },
      request(),
    );
    const cookies = cookiesFrom(signedIn);
    const token =
      decodeURIComponent((cookies.get("cookie") ?? "").split("=")[1] ?? "").split(".")[0] ?? "";
    log.lines.length = 0;
    log.raw.length = 0;
    // The database reads but does not delete: the library alone would catch the error, expire the
    // cookie and say they signed out.
    await db.execute(sql`
      create function test_refuse_session_delete() returns trigger language plpgsql as
      $$ begin raise exception 'borrado rechazado por la prueba'; end $$`);
    await db.execute(sql`
      create trigger test_refuse_session_delete before delete on session
      for each row execute function test_refuse_session_delete()`);
    try {
      // The sign-out fails: there is no response with the expired cookie to deliver.
      await expect(log.service.signOut(cookies)).rejects.toThrow();
    } finally {
      await db.execute(sql`drop trigger test_refuse_session_delete on session`);
      await db.execute(sql`drop function test_refuse_session_delete()`);
    }
    const alive = await db.select({ id: session.id }).from(session).where(eq(session.token, token));
    expect(alive).toHaveLength(1);
    expect(log.named("auth.signed_out")).toHaveLength(0);
    expect(log.everything()).not.toContain(token);
    // With the database back, the same cookie does sign out, and then it is noted.
    await log.service.signOut(cookies);
    expect(log.named("auth.signed_out")).toEqual([expect.objectContaining({ userId: person.id })]);
    expect(log.everything()).not.toContain(token);
  });
});

describe("abrir una sesión sin contraseña", () => {
  it("startSession deja auth.signed_in con method session_start", async () => {
    const log = openLog();
    const person = await newPerson();
    await log.service.startSession(person.id, request({ "x-mixto-path": "/setup" }));
    expect(log.named("auth.signed_in")).toEqual([
      expect.objectContaining({ userId: person.id, method: "session_start", route: "/setup" }),
    ]);
  });
});

describe("una rociada no tapa a los demás", () => {
  it("mil intentos desde direcciones distintas llenan el tope del evento; el intento de otra persona queda contado y el resumen lo dice", async () => {
    const log = openLog();
    const victim = await newPerson();
    // The event's global cap is filled almost entirely by calling the log, which is the same the
    // service uses; the last ones come in through the real sign-in and cross the cap. The previous
    // 250 sign-ins all walked the same branch.
    const cap = SECURITY_LOG_LIMITS["auth.sign_in_failed"].global;
    const real = 10;
    for (let i = 0; i < cap - real / 2; i += 1) {
      log.securityLog.signInFailed(
        { reason: "invalid_credentials", userId: null },
        { address: `203.0.113.${i}` },
      );
    }
    for (let i = 0; i < real; i += 1) {
      await log.service.signIn(
        { email: `no.existe.${i}@example.test`, password: WRONG },
        request({ "x-test-address": `192.0.2.${i}` }),
      );
    }
    const before = log.named("auth.sign_in_failed").length;
    expect(before).toBe(cap);
    await log.service.signIn({ email: victim.email, password: WRONG }, request());
    // The event's global cap was already full: the other person's attempt has no detail...
    expect(log.named("auth.sign_in_failed")).toHaveLength(before);
    expect(log.named("auth.sign_in_failed").some((line) => line.userId === victim.id)).toBe(false);
    // ... but goes into the count of the suppressed, which comes out on closing the window.
    const written = before;
    log.advance(61_000);
    await log.service.signIn({ email: "una.mas@example.test", password: WRONG }, request());
    // The library has its own quota and its own summary: here that of the failures is looked at.
    const ofFailures = (msg: string) =>
      log.named(msg).filter((line) => line.event === "auth.sign_in_failed");
    expect(ofFailures("security_log.summary")).toEqual([
      // The real ones that did not fit and the other person's.
      expect.objectContaining({ written, suppressedByGlobal: real / 2 + 1 }),
    ]);
    expect(ofFailures("security_log.limited")).toHaveLength(1);
    // The other events keep writing with detail meanwhile.
    const person = await newPerson();
    await log.service.signIn({ email: person.email, password: PASSWORD }, request());
    expect(log.named("auth.signed_in")).toHaveLength(1);
  });
});

describe("quien prueba miles de contraseñas no llena el registro", () => {
  it("intentos fallidos muy por encima de los topes dejan un número acotado de líneas, de cualquier nombre, y lo demás queda contado", async () => {
    // The installation limits by address and the requests do not bring it: the worst case, because
    // besides the library's line each attempt left the unresolved-address warning.
    const log = openLog({
      level: "info",
      config: { ...CONFIG, CLIENT_IP_HEADER: "x-client-address" },
      resolveAddress: () => null,
      addressFromHeader: false,
    });
    const person = await newPerson();
    // The three caps this path touches are 10 per window (per subject on failures and on each
    // library message; in total on the address warning): with 25 attempts each is passed by 15 or
    // more. More attempts walk the same branch and only lengthen the test.
    const attempts = 25;
    for (let i = 0; i < attempts; i += 1) {
      await log.service.signIn(
        { email: `no.existe.${i}@example.test`, password: WRONG },
        request(),
      );
    }
    for (let i = 0; i < 5; i += 1) {
      await log.service.signIn({ email: person.email, password: WRONG }, request());
    }
    // With detail: 10 failures without account and the 5 of the account; 10 and 5 of the library
    // (one quota per message); 10 address warnings; and one limit warning for each event that
    // reached its cap.
    expect(log.named("auth.sign_in_failed")).toHaveLength(15);
    expect(log.named("auth.library")).toHaveLength(15);
    expect(log.named("auth.address_unresolved")).toHaveLength(10);
    expect(log.named("security_log.limited")).toHaveLength(3);
    expect(log.lines).toHaveLength(43);
    // Nothing is lost without trace: on closing the window, each event says how much was not
    // detailed.
    log.advance(61_000);
    await log.service.signIn({ email: "una.mas@example.test", password: WRONG }, request());
    const suppressed = Object.fromEntries(
      log.named("security_log.summary").map((line) => [line.event, line.suppressed]),
    );
    expect(suppressed).toEqual({
      "auth.sign_in_failed": attempts - 10,
      "auth.library": attempts - 10,
      "auth.address_unresolved": attempts + 5 - 10,
    });
  });

  it("una sola cuenta martillada más allá del bloqueo tampoco deja una línea por intento", async () => {
    const log = openLog();
    const person = await newPerson();
    const blocked = 40;
    // It goes slow: between one attempt and the next passes one second of the product clock, 49 in
    // total, within a one-minute window. The lines depend on that clock, never on how long the
    // machine takes.
    for (let i = 0; i < EMAIL_THROTTLE.maxFailures + blocked; i += 1) {
      if (i > 0) log.advance(1000);
      await log.service.signIn({ email: person.email, password: WRONG }, request());
    }
    // The ten failures before the block, each with its library line; a single block warning; and
    // the warning that limiting started. The rejected add nothing else.
    expect(log.named("auth.sign_in_failed")).toHaveLength(EMAIL_THROTTLE.maxFailures);
    expect(log.named("auth.library")).toHaveLength(EMAIL_THROTTLE.maxFailures);
    expect(log.named("auth.sign_in_blocked")).toHaveLength(1);
    expect(log.named("security_log.limited")).toEqual([
      expect.objectContaining({ event: "auth.sign_in_blocked" }),
    ]);
    expect(log.lines).toHaveLength(2 * EMAIL_THROTTLE.maxFailures + 2);
    log.advance(61_000);
    await log.service.signIn({ email: "otra.mas@example.test", password: WRONG }, request());
    expect(log.named("security_log.summary")).toEqual([
      expect.objectContaining({ event: "auth.sign_in_blocked", suppressed: blocked - 1 }),
    ]);
  });
});
