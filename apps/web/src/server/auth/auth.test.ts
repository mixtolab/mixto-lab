/**
 * Pruebas de la autenticación contra una base real. Demuestran la condición de la tarea: se
 * entra y se sale, y diez intentos fallidos seguidos bloquean el siguiente.
 */
import { createLogger } from "@mixto/core";
import { account, authThrottle, type Database, session, user } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AuthConfig, createAuth, SESSION_COOKIE, sessionCookieName } from "./auth";
import { ADDRESS_THROTTLE, EMAIL_THROTTLE, PASSWORD_MIN_LENGTH } from "./policy";
import { type AuthService, createAuthService, type WithHeaders } from "./service";
import type { AddressResolver } from "./throttle";
import { createUserWithPassword, revokeUserSessions } from "./users";

// Estas pruebas cuentan intentos y cruzan sesiones: corren el mismo scrypt con un costo chico
// (ver `./testing/cheap-password-hash`). El costo de la app lo prueban otros archivos.
vi.mock("./password-hash", async (importOriginal) =>
  (await import("./testing/cheap-password-hash")).withCheapCost(await importOriginal()),
);

let t: TestDatabase;
let db: Database;

const BASE_CONFIG: AuthConfig = {
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "s".repeat(40),
  CLIENT_IP_HEADER: undefined,
  TRUSTED_PROXIES: [],
};

const PASSWORD = "una clave bien larga 1";
const START = new Date("2031-03-04T10:00:00Z").getTime();

/** Reloj del límite de intentos. Cada prueba parte de la misma hora y lo adelanta a mano. */
let clock = START;
const logLines: string[] = [];

function build(config: Partial<AuthConfig> = {}, resolveAddress?: AddressResolver) {
  const logger = createLogger({ level: "debug", sink: (line) => logLines.push(line) });
  const auth = createAuth({
    db,
    config: { ...BASE_CONFIG, ...config },
    logger,
    now: () => new Date(clock),
    ...(resolveAddress ? { resolveAddress } : {}),
  });
  return { auth, service: createAuthService(auth, db) };
}

let auth: ReturnType<typeof build>["auth"];
let service: AuthService;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  ({ auth, service } = build());
});
afterAll(async () => {
  await t.drop();
});
beforeEach(async () => {
  clock = START;
  logLines.length = 0;
  await db.delete(authThrottle);
});

let counter = 0;
async function newPerson(password = PASSWORD) {
  counter += 1;
  return createUserWithPassword(db, {
    email: `persona${counter}@example.test`,
    name: `Persona ${counter}`,
    password,
  });
}

/** Las cookies que deja una respuesta, como las mandaría el navegador en la petición siguiente. */
function cookiesFrom(response: WithHeaders<unknown>): Headers {
  const pairs = response.responseHeaders
    .getSetCookie()
    .map((line) => line.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="));
  return new Headers(pairs.length > 0 ? { cookie: pairs.join("; ") } : {});
}

const none = () => new Headers();
const sessionsOf = (userId: string) => db.select().from(session).where(eq(session.userId, userId));

async function failTimes(email: string, times: number, headers: () => Headers = none) {
  for (let i = 0; i < times; i += 1) {
    const attempt = await service.signIn({ email, password: "no es la clave" }, headers());
    expect(attempt.result).toEqual({ ok: false, reason: "invalid_credentials" });
  }
}

describe("entrar y salir", () => {
  it("con el correo y la contraseña correctos se entra: queda una sesión y su cookie", async () => {
    const person = await newPerson();
    const signedIn = await service.signIn({ email: person.email, password: PASSWORD }, none());
    expect(signedIn.result).toEqual({ ok: true, userId: person.id });

    const rows = await sessionsOf(person.id);
    expect(rows).toHaveLength(1);
    const current = await service.getSession(cookiesFrom(signedIn));
    expect(current?.user).toEqual({
      id: person.id,
      email: person.email,
      name: person.name,
      locale: null,
      image: null,
    });
    expect(current?.session.id).toBe(rows[0]?.id);
  });

  it("al salir se borra la sesión y la cookie anterior deja de servir", async () => {
    const person = await newPerson();
    const signedIn = await service.signIn({ email: person.email, password: PASSWORD }, none());
    const cookies = cookiesFrom(signedIn);
    expect(await service.getSession(cookies)).not.toBeNull();

    const signedOut = await service.signOut(cookies);
    expect(await sessionsOf(person.id)).toHaveLength(0);
    expect(await service.getSession(cookies)).toBeNull();
    const cleared = signedOut.responseHeaders.getSetCookie().join("\n");
    expect(cleared).toMatch(/mixto\.session_token=;/);
    expect(cleared).toMatch(/Max-Age=0/i);
  });

  it("sin cookie no hay sesión", async () => {
    expect(await service.getSession(none())).toBeNull();
  });

  it("con la contraseña equivocada no se entra, ni queda sesión ni cookie", async () => {
    const person = await newPerson();
    const attempt = await service.signIn(
      { email: person.email, password: "otra clave larga" },
      none(),
    );
    expect(attempt.result).toEqual({ ok: false, reason: "invalid_credentials" });
    expect(attempt.responseHeaders.getSetCookie()).toEqual([]);
    expect(await sessionsOf(person.id)).toHaveLength(0);
  });

  it("un correo que no existe recibe la misma respuesta que una contraseña equivocada", async () => {
    const person = await newPerson();
    const wrong = await service.signIn(
      { email: person.email, password: "otra clave larga" },
      none(),
    );
    const unknown = await service.signIn(
      { email: "nadie@example.test", password: "otra clave larga" },
      none(),
    );
    expect(unknown.result).toEqual(wrong.result);
  });

  it("el correo vale con mayúsculas y espacios alrededor", async () => {
    const person = await newPerson();
    const signedIn = await service.signIn(
      { email: `  ${person.email.toUpperCase()} `, password: PASSWORD },
      none(),
    );
    expect(signedIn.result.ok).toBe(true);
  });

  it("correo o contraseña vacíos, o algo que no es un correo, no entran", async () => {
    const person = await newPerson();
    for (const input of [
      { email: "", password: PASSWORD },
      { email: person.email, password: "" },
      { email: "no es un correo", password: PASSWORD },
      { email: person.email, password: "x".repeat(5000) },
    ]) {
      expect((await service.signIn(input, none())).result).toEqual({
        ok: false,
        reason: "invalid_credentials",
      });
    }
  });

  it("la cookie es solo para el servidor y no viaja a otros sitios", async () => {
    const person = await newPerson();
    const signedIn = await service.signIn({ email: person.email, password: PASSWORD }, none());
    const [cookie] = signedIn.responseHeaders.getSetCookie();
    expect(cookie).toMatch(/^mixto\.session_token=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//i);
    expect(cookie).not.toMatch(/Secure/i);
  });

  it("si la app se sirve por https, la cookie va con __Host- y solo por https (ADR 0058)", async () => {
    const secure = build({ APP_URL: "https://bi.example.test" }).service;
    const person = await newPerson();
    const signedIn = await secure.signIn({ email: person.email, password: PASSWORD }, none());
    const [cookie] = signedIn.responseHeaders.getSetCookie();
    expect(cookie).toMatch(/^__Host-mixto\.session_token=/);
    expectHostCookie(cookie);
    expect(sessionCookieName(true)).toBe("__Host-mixto.session_token");
    expect(sessionCookieName(false)).toBe("mixto.session_token");
    // El paso que renueva la sesión reconoce la cookie también con ese prefijo.
    expect(cookiesFrom(signedIn).get("cookie")).toContain(SESSION_COOKIE);
    expect(await secure.getSession(cookiesFrom(signedIn))).not.toBeNull();
    // Una cookie con el nombre de antes (`__Secure-`) ya no abre la sesión: cambiar el nombre
    // cerró una vez las sesiones abiertas.
    const before = (cookiesFrom(signedIn).get("cookie") ?? "").replace("__Host-", "__Secure-");
    expect(await secure.getSession(new Headers({ cookie: before }))).toBeNull();
  });

  it("con https, renovar y salir escriben la cookie con las mismas reglas", async () => {
    const secure = build({ APP_URL: "https://bi.example.test" }).service;
    const person = await newPerson();
    const cookies = cookiesFrom(
      await secure.signIn({ email: person.email, password: PASSWORD }, none()),
    );
    // Como si la sesión se hubiera abierto hace dos días: toca renovarla.
    const [row] = await sessionsOf(person.id);
    await db
      .update(session)
      .set({ expiresAt: new Date((row?.expiresAt.getTime() ?? 0) - 2 * 24 * 60 * 60 * 1000) })
      .where(eq(session.userId, person.id));
    const renewed = (await secure.refreshSession(cookies)).responseHeaders.getSetCookie();
    expect(renewed).toHaveLength(1);
    expect(renewed[0]).toMatch(/^__Host-mixto\.session_token=/);
    expectHostCookie(renewed[0]);

    // Al salir, el navegador solo borra una cookie `__Host-` si el borrado cumple sus reglas.
    const cleared = (await secure.signOut(cookies)).responseHeaders.getSetCookie();
    expect(cleared.some((line) => /^__Host-mixto\.session_token=;/.test(line))).toBe(true);
    for (const line of cleared) {
      expect(line).toMatch(/^__Host-mixto\./);
      expectHostCookie(line);
      expect(line).toMatch(/Max-Age=0/i);
    }
  });

  it("con https, la sesión abierta sin contraseña (la vuelta del proveedor) lleva la misma cookie", async () => {
    const secure = build({ APP_URL: "https://bi.example.test" }).service;
    const person = await newPerson();
    const started = await secure.startSession(person.id, none());
    const cookies = started.responseHeaders.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^__Host-mixto\.session_token=/);
    expectHostCookie(cookies[0]);
    expect((await secure.getSession(cookiesFrom(started)))?.user.id).toBe(person.id);
  });
});

/** Lo que el navegador exige a una cookie `__Host-`, y lo que la app pide a la de sesión. */
function expectHostCookie(line: string | undefined) {
  const attributes = (line ?? "").split(";").map((part) => part.trim().toLowerCase());
  expect(attributes).toContain("secure");
  expect(attributes).toContain("path=/");
  expect(attributes).toContain("httponly");
  expect(attributes).toContain("samesite=lax");
  expect(attributes.some((part) => part.startsWith("domain="))).toBe(false);
}

describe("la sesión vive en la base", () => {
  it("al cerrar las sesiones de una persona, su petición siguiente ya no entra", async () => {
    const person = await newPerson();
    const one = cookiesFrom(
      await service.signIn({ email: person.email, password: PASSWORD }, none()),
    );
    const two = cookiesFrom(
      await service.signIn({ email: person.email, password: PASSWORD }, none()),
    );
    expect(await sessionsOf(person.id)).toHaveLength(2);
    await revokeUserSessions(db, person.id);
    expect(await service.getSession(one)).toBeNull();
    expect(await service.getSession(two)).toBeNull();
  });

  it("una sesión vencida no sirve", async () => {
    const person = await newPerson();
    const cookies = cookiesFrom(
      await service.signIn({ email: person.email, password: PASSWORD }, none()),
    );
    await db
      .update(session)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(session.userId, person.id));
    expect(await service.getSession(cookies)).toBeNull();
  });

  it("leer la sesión no la renueva; cargar una página sí, pasado un día", async () => {
    const person = await newPerson();
    const cookies = cookiesFrom(
      await service.signIn({ email: person.email, password: PASSWORD }, none()),
    );
    const expiry = async () => (await sessionsOf(person.id))[0]?.expiresAt.getTime() ?? 0;
    const fresh = await expiry();

    // Recién abierta no toca renovar: ni cambia el vencimiento ni vuelve una cookie.
    expect((await service.refreshSession(cookies)).responseHeaders.getSetCookie()).toEqual([]);
    expect(await expiry()).toBe(fresh);

    // Como si hubieran pasado dos días desde que se abrió.
    const twoDays = 2 * 24 * 60 * 60 * 1000;
    await db
      .update(session)
      .set({ expiresAt: new Date(fresh - twoDays) })
      .where(eq(session.userId, person.id));
    expect(await service.getSession(cookies)).not.toBeNull();
    expect(await expiry()).toBe(fresh - twoDays);

    const renewed = await service.refreshSession(cookies);
    expect(renewed.responseHeaders.getSetCookie().join("\n")).toMatch(/^mixto\.session_token=/);
    expect(await expiry()).toBeGreaterThan(fresh - 60_000);
    expect(await service.getSession(cookiesFrom(renewed))).not.toBeNull();
  });

  it("renovar con una cookie que ya no vale no abre nada", async () => {
    const person = await newPerson();
    const cookies = cookiesFrom(
      await service.signIn({ email: person.email, password: PASSWORD }, none()),
    );
    await revokeUserSessions(db, person.id);
    const renewed = await service.refreshSession(cookies);
    expect(await sessionsOf(person.id)).toHaveLength(0);
    expect(await service.getSession(cookiesFrom(renewed))).toBeNull();
  });

  it("al borrar a la persona se van sus sesiones", async () => {
    const person = await newPerson();
    const cookies = cookiesFrom(
      await service.signIn({ email: person.email, password: PASSWORD }, none()),
    );
    await db.delete(user).where(eq(user.id, person.id));
    expect(await service.getSession(cookies)).toBeNull();
  });

  it("quien lee la base no puede armar una cookie: va firmada con el secreto", async () => {
    const person = await newPerson();
    const signedIn = await service.signIn({ email: person.email, password: PASSWORD }, none());
    const [row] = await sessionsOf(person.id);
    if (!row) throw new Error("no session");
    const good = cookiesFrom(signedIn).get("cookie") ?? "";
    expect(good).toContain(row.token);

    const forged = [
      `mixto.session_token=${row.token}`,
      `mixto.session_token=${row.token}.${"A".repeat(43)}%3D`,
      good.slice(0, -6),
    ];
    for (const cookie of forged) {
      expect(await service.getSession(new Headers({ cookie }))).toBeNull();
    }
    // La misma cookie, con otro secreto en el servidor, tampoco sirve.
    const other = build({ AUTH_SECRET: "o".repeat(40) }).service;
    expect(await other.getSession(new Headers({ cookie: good }))).toBeNull();
    expect(await service.getSession(new Headers({ cookie: good }))).not.toBeNull();
  });
});

// Cada entrada con clave paga un hash lento a propósito, y estas pruebas repiten decenas: solas
// tardan 1 a 3 s, y con el equipo cargado llegan a 4 s o más, cerca de los 5 s de las demás.
describe("límite de intentos", { timeout: 30_000 }, () => {
  it("diez intentos fallidos seguidos bloquean el siguiente, aunque traiga la contraseña buena", async () => {
    const person = await newPerson();
    await failTimes(person.email, EMAIL_THROTTLE.maxFailures);

    const eleventh = await service.signIn({ email: person.email, password: PASSWORD }, none());
    expect(eleventh.result).toEqual({
      ok: false,
      reason: "too_many_attempts",
      retryAfterSeconds: EMAIL_THROTTLE.lockMs / 1000,
    });
    expect(eleventh.responseHeaders.getSetCookie()).toEqual([]);
    expect(await sessionsOf(person.id)).toHaveLength(0);
    expect(logLines.some((line) => line.includes('"msg":"auth.sign_in_blocked"'))).toBe(true);
  });

  it("nueve fallos no bloquean: el décimo intento, con la contraseña buena, entra", async () => {
    const person = await newPerson();
    await failTimes(person.email, EMAIL_THROTTLE.maxFailures - 1);
    const tenth = await service.signIn({ email: person.email, password: PASSWORD }, none());
    expect(tenth.result.ok).toBe(true);
  });

  it("entrar bien borra la cuenta de fallos", async () => {
    const person = await newPerson();
    await failTimes(person.email, EMAIL_THROTTLE.maxFailures - 1);
    await service.signIn({ email: person.email, password: PASSWORD }, none());
    await failTimes(person.email, EMAIL_THROTTLE.maxFailures - 1);
    const again = await service.signIn({ email: person.email, password: PASSWORD }, none());
    expect(again.result.ok).toBe(true);
    expect(await db.select().from(authThrottle)).toHaveLength(0);
  });

  it("al vencer el bloqueo se puede entrar otra vez", async () => {
    const person = await newPerson();
    await failTimes(person.email, EMAIL_THROTTLE.maxFailures);
    clock += EMAIL_THROTTLE.lockMs - 1000;
    const still = await service.signIn({ email: person.email, password: PASSWORD }, none());
    expect(still.result).toEqual({ ok: false, reason: "too_many_attempts", retryAfterSeconds: 1 });
    clock += 1000;
    const after = await service.signIn({ email: person.email, password: PASSWORD }, none());
    expect(after.result.ok).toBe(true);
  });

  it("el bloqueo es por correo: no afecta a otra persona", async () => {
    const blocked = await newPerson();
    const other = await newPerson();
    await failTimes(blocked.email, EMAIL_THROTTLE.maxFailures);
    const attempt = await service.signIn({ email: other.email, password: PASSWORD }, none());
    expect(attempt.result.ok).toBe(true);
  });

  it("las mayúsculas y los espacios no abren una cuenta de fallos aparte", async () => {
    const person = await newPerson();
    await failTimes(person.email, 5);
    await failTimes(`  ${person.email.toUpperCase()}`, 5);
    const next = await service.signIn({ email: person.email, password: PASSWORD }, none());
    expect(next.result).toMatchObject({ ok: false, reason: "too_many_attempts" });
  });

  it("un correo que no existe se bloquea igual: el bloqueo no delata quién tiene cuenta", async () => {
    const email = "nadie-con-cuenta@example.test";
    await failTimes(email, EMAIL_THROTTLE.maxFailures);
    const next = await service.signIn({ email, password: "no es la clave" }, none());
    expect(next.result).toMatchObject({ ok: false, reason: "too_many_attempts" });
  });

  it("no se guarda el correo de quien intenta, solo su huella", async () => {
    const person = await newPerson();
    await failTimes(person.email, 1);
    const [row] = await db.select().from(authThrottle);
    expect(row?.key).toMatch(/^e:[0-9a-f]{64}$/);
    expect(row?.key).not.toContain("persona");
  });

  it("veinte intentos lanzados a la vez no pasan del máximo", async () => {
    const person = await newPerson();
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        service.signIn({ email: person.email, password: "no es la clave" }, none()),
      ),
    );
    const reasons = results.map((r) => (r.result.ok ? "ok" : r.result.reason));
    expect(reasons.filter((r) => r === "invalid_credentials")).toHaveLength(
      EMAIL_THROTTLE.maxFailures,
    );
    expect(reasons.filter((r) => r === "too_many_attempts")).toHaveLength(
      20 - EMAIL_THROTTLE.maxFailures,
    );
  });

  it("el límite también corre si la entrada se llama por su ruta, no solo desde la pantalla", async () => {
    const person = await newPerson();
    const attempt = (password: string) =>
      auth.handler(
        new Request("http://localhost:3000/api/auth/sign-in/email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: person.email, password }),
        }),
      );
    for (let i = 0; i < EMAIL_THROTTLE.maxFailures; i += 1) {
      expect((await attempt("no es la clave")).status).toBe(401);
    }
    const eleventh = await attempt(PASSWORD);
    expect(eleventh.status).toBe(429);
    expect(eleventh.headers.get("retry-after")).toBe(String(EMAIL_THROTTLE.lockMs / 1000));
    expect(eleventh.headers.getSetCookie()).toEqual([]);
  });
});

// Mismo motivo que "límite de intentos": muchas entradas con clave seguidas.
describe("límite por dirección de origen", { timeout: 30_000 }, () => {
  const from = (address: string) => () => new Headers({ "x-client-address": address });

  it("muchos fallos desde una dirección con correos distintos bloquean esa dirección", async () => {
    const tracked = build({ CLIENT_IP_HEADER: "x-client-address" }).service;
    const person = await newPerson();
    for (let i = 0; i < ADDRESS_THROTTLE.maxFailures; i += 1) {
      const attempt = await tracked.signIn(
        { email: `inventado${i}@example.test`, password: "no es la clave" },
        from("203.0.113.9")(),
      );
      expect(attempt.result).toEqual({ ok: false, reason: "invalid_credentials" });
    }
    const blocked = await tracked.signIn(
      { email: person.email, password: PASSWORD },
      from("203.0.113.9")(),
    );
    expect(blocked.result).toMatchObject({ ok: false, reason: "too_many_attempts" });
    // Desde otra dirección la misma persona entra: su correo no quedó bloqueado.
    const elsewhere = await tracked.signIn(
      { email: person.email, password: PASSWORD },
      from("203.0.113.10")(),
    );
    expect(elsewhere.result.ok).toBe(true);
  });

  it("una ráfaga de intentos a la vez desde una dirección no pasa del máximo", async () => {
    const tracked = build({ CLIENT_IP_HEADER: "x-client-address" }).service;
    const burst = await Promise.all(
      Array.from({ length: ADDRESS_THROTTLE.maxFailures + 20 }, (_, i) =>
        tracked.signIn(
          { email: `rafaga${i}@example.test`, password: "no es la clave" },
          from("203.0.113.30")(),
        ),
      ),
    );
    const reasons = burst.map((attempt) => (attempt.result.ok ? "ok" : attempt.result.reason));
    // Solo a los primeros treinta se les llegó a comprobar la contraseña.
    expect(reasons.filter((r) => r === "invalid_credentials")).toHaveLength(
      ADDRESS_THROTTLE.maxFailures,
    );
    expect(reasons.filter((r) => r === "too_many_attempts")).toHaveLength(20);
  });

  it("entrar bien no le gasta intentos a la dirección ni le borra los fallos", async () => {
    const tracked = build({ CLIENT_IP_HEADER: "x-client-address" }).service;
    const here = from("203.0.113.31");
    const person = await newPerson();
    const failOnce = (i: number) =>
      tracked.signIn({ email: `vecino${i}@example.test`, password: "no es la clave" }, here());
    for (let i = 0; i < ADDRESS_THROTTLE.maxFailures - 1; i += 1) await failOnce(i);
    // Con 29 fallos de otros, la misma oficina sigue entrando las veces que haga falta.
    for (let i = 0; i < 5; i += 1) {
      const signedIn = await tracked.signIn({ email: person.email, password: PASSWORD }, here());
      expect(signedIn.result.ok).toBe(true);
    }
    const [row] = await db
      .select()
      .from(authThrottle)
      .where(eq(authThrottle.key, "a:203.0.113.31"));
    expect(row).toMatchObject({ failures: ADDRESS_THROTTLE.maxFailures - 1, blockedUntil: null });
    // El fallo número treinta sí bloquea al siguiente, aunque traiga la contraseña buena.
    expect((await failOnce(99)).result).toEqual({ ok: false, reason: "invalid_credentials" });
    const blocked = await tracked.signIn({ email: person.email, password: PASSWORD }, here());
    expect(blocked.result).toMatchObject({ ok: false, reason: "too_many_attempts" });
  });

  it("insistir sobre un correo ya bloqueado no le carga fallos a la dirección", async () => {
    const tracked = build({ CLIENT_IP_HEADER: "x-client-address" }).service;
    const here = from("203.0.113.32");
    const person = await newPerson();
    const attempt = () =>
      tracked.signIn({ email: person.email, password: "no es la clave" }, here());
    for (let i = 0; i < EMAIL_THROTTLE.maxFailures; i += 1) await attempt();
    for (let i = 0; i < ADDRESS_THROTTLE.maxFailures; i += 1) {
      expect((await attempt()).result).toMatchObject({ reason: "too_many_attempts" });
    }
    const [row] = await db
      .select()
      .from(authThrottle)
      .where(eq(authThrottle.key, "a:203.0.113.32"));
    expect(row).toMatchObject({ failures: EMAIL_THROTTLE.maxFailures, blockedUntil: null });
  });

  it("si la petición no trae una dirección en la que confiar, se avisa y el límite por correo sigue", async () => {
    const tracked = build({ CLIENT_IP_HEADER: "x-client-address" }, () => null).service;
    const person = await newPerson();
    await failTimes(person.email, EMAIL_THROTTLE.maxFailures);
    expect(logLines.filter((line) => line.includes("auth.address_unresolved"))).toHaveLength(0);
    for (let i = 0; i < EMAIL_THROTTLE.maxFailures; i += 1) {
      const attempt = await tracked.signIn(
        { email: `sin-direccion${i}@example.test`, password: "no es la clave" },
        none(),
      );
      expect(attempt.result).toEqual({ ok: false, reason: "invalid_credentials" });
    }
    expect(logLines.filter((line) => line.includes("auth.address_unresolved"))).toHaveLength(
      EMAIL_THROTTLE.maxFailures,
    );
    const keys = (await db.select().from(authThrottle)).map((row) => row.key);
    expect(keys.every((key) => key.startsWith("e:"))).toBe(true);
    const blocked = await tracked.signIn({ email: person.email, password: PASSWORD }, none());
    expect(blocked.result).toMatchObject({ ok: false, reason: "too_many_attempts" });
  });

  it("sin cabecera configurada, la dirección que diga la petición no cuenta", async () => {
    for (let i = 0; i < ADDRESS_THROTTLE.maxFailures + 1; i += 1) {
      await failTimes(
        `otro${i}@example.test`,
        1,
        () =>
          new Headers({ "x-forwarded-for": "203.0.113.50", "x-client-address": "203.0.113.50" }),
      );
    }
    const keys = (await db.select().from(authThrottle)).map((row) => row.key);
    expect(keys.every((key) => key.startsWith("e:"))).toBe(true);
  });

  it("con intermediarios de confianza, la dirección inventada por quien pide se descarta", async () => {
    const tracked = build({
      CLIENT_IP_HEADER: "x-forwarded-for",
      TRUSTED_PROXIES: ["10.0.0.0/8"],
    }).service;
    // Quien pide escribe una dirección falsa distinta cada vez; el intermediario agrega la real.
    for (let i = 0; i < ADDRESS_THROTTLE.maxFailures; i += 1) {
      await tracked.signIn(
        { email: `falso${i}@example.test`, password: "no es la clave" },
        new Headers({ "x-forwarded-for": `198.51.100.${i}, 203.0.113.77, 10.1.2.3` }),
      );
    }
    const next = await tracked.signIn(
      { email: "uno-mas@example.test", password: "no es la clave" },
      new Headers({ "x-forwarded-for": "198.51.100.200, 203.0.113.77, 10.1.2.3" }),
    );
    expect(next.result).toMatchObject({ ok: false, reason: "too_many_attempts" });
  });
});

describe("cuentas", () => {
  it("guarda la contraseña transformada, nunca en claro, y el correo en minúsculas", async () => {
    const created = await createUserWithPassword(db, {
      email: "  Nueva.Persona@Example.Test ",
      name: "  Nueva Persona ",
      password: PASSWORD,
      locale: "en",
    });
    expect(created).toMatchObject({ email: "nueva.persona@example.test", name: "Nueva Persona" });
    const [row] = await db.select().from(account).where(eq(account.userId, created.id));
    expect(row).toMatchObject({ providerId: "credential", accountId: created.id });
    expect(row?.password).not.toContain(PASSWORD);
    expect(row?.password?.length).toBeGreaterThan(60);
    const [saved] = await db.select().from(user).where(eq(user.id, created.id));
    expect(saved).toMatchObject({ locale: "en", emailVerified: false });
    expect(await sessionsOf(created.id)).toHaveLength(0);
  });

  it("rechaza contraseña corta o larga, correo mal escrito y nombre vacío", async () => {
    const base = { email: "valida@example.test", name: "Persona", password: PASSWORD };
    const problem = async (input: typeof base) =>
      createUserWithPassword(db, input).then(
        () => "created",
        (error: { code?: string; details?: { field?: string; problem?: string } }) =>
          `${error.code}:${error.details?.field}:${error.details?.problem}`,
      );
    expect(await problem({ ...base, password: "x".repeat(PASSWORD_MIN_LENGTH - 1) })).toBe(
      "validation_failed:password:too_short",
    );
    expect(await problem({ ...base, password: "x".repeat(129) })).toBe(
      "validation_failed:password:too_long",
    );
    expect(await problem({ ...base, email: "sin-arroba" })).toBe(
      "validation_failed:email:not_an_email",
    );
    expect(await problem({ ...base, name: "   " })).toBe("validation_failed:name:empty");
    expect(await db.select().from(user).where(eq(user.email, base.email))).toHaveLength(0);
  });

  it("no crea dos cuentas con el mismo correo, tampoco si difieren en mayúsculas", async () => {
    const person = await newPerson();
    await expect(
      createUserWithPassword(db, {
        email: person.email.toUpperCase(),
        name: "Otra",
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: "conflict", details: { field: "email" } });
  });

  it("si la transacción de quien llama se deshace, no queda ni la persona ni su contraseña", async () => {
    const email = "se-deshace@example.test";
    await expect(
      db.transaction(async (tx) => {
        await createUserWithPassword(tx, { email, name: "Persona", password: PASSWORD });
        throw new Error("algo falló después");
      }),
    ).rejects.toThrow("algo falló después");
    expect(await db.select().from(user).where(eq(user.email, email))).toHaveLength(0);
  });

  it("abre la sesión de una persona recién creada sin pedir la contraseña otra vez", async () => {
    const person = await newPerson();
    const started = await service.startSession(person.id, none());
    const current = await service.getSession(cookiesFrom(started));
    expect(current?.user.id).toBe(person.id);
    await expect(
      service.startSession("0193a000-0000-7000-8000-00000000dead", none()),
    ).rejects.toThrow();
  });
});

describe("lo que no se puede hacer desde fuera", () => {
  const post = (path: string, body: unknown) =>
    auth.handler(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  it("abrir una sesión sin contraseña no tiene ruta", async () => {
    const person = await newPerson();
    const response = await post("/mixto/start-session", { userId: person.id });
    expect(response.status).toBe(404);
    expect(await sessionsOf(person.id)).toHaveLength(0);
  });

  it("el registro abierto está apagado", async () => {
    const email = "intruso@example.test";
    const response = await post("/sign-up/email", { email, name: "Intruso", password: PASSWORD });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await db.select().from(user).where(eq(user.email, email))).toHaveLength(0);
  });
});
