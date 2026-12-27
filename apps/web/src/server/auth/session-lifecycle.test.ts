/**
 * Pruebas de cómo nace una sesión, cuánto vive y cuántas puede tener abiertas una cuenta (ADR 0112), contra una base real. Demuestran la condición de la tarea:
 *
 * - una sesión abierta hace más de la vida máxima no entra aunque se haya usado ayer, ni al leerla
 *   desde el servidor ni al renovarla desde el proxy, y la vida máxima se configura;
 * - al volver a entrar, la sesión que traía la cookie deja de valer (SA-12), también por la entrada
 *   sin contraseña; si la entrada falla, sigue;
 * - al pasar del tope se cierra la sesión usada hace más tiempo, y las entradas de una misma cuenta
 *   van de a una, por turno: ninguna se cuela, ninguna falla y no se pasan del tope.
 *
 * La edad de una sesión se cambia escribiendo sus horas en la fila, con horas o días de margen. La
 * hora de apertura se escribe con la hora de la base, que es la que la mide;
 * el vencimiento, con la de la app, que es la que mira la librería. Ninguna prueba depende de
 * cuánto tarde la máquina (ADR 0042, ADR 0092). Las dos entradas a la vez desde dos procesos están
 * en `session-cap-processes.test.ts`. Personas, correos y claves inventados.
 */
import { createLogger, SESSION_MAX_AGE_HOURS_LIMIT } from "@mixto/core";
import {
  authThrottle,
  closeDatabase,
  createDatabase,
  type Database,
  type DatabaseExecutor,
  session,
  user,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { housekeeping } from "@mixto/platform";
import { makeSignature } from "better-auth/crypto";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listOwnSessions, markIdentified } from "./account";
import { type AuthConfig, createAuth, sessionCookieName } from "./auth";
import { completePasswordReset, requestPasswordReset } from "./password-reset";
import { SESSION_EXPIRES_IN_SECONDS } from "./policy";
import { type AuthService, createAuthService, type WithHeaders } from "./service";
import {
  activateSession,
  newSessionToken,
  PENDING_EXPIRES_AT,
  sessionLimitsFrom,
} from "./session-lifecycle";
import { createUserWithPassword, lockSessionsOf } from "./users";

// Estas pruebas abren muchas sesiones: corren el mismo scrypt con un costo chico (ver
// `./testing/cheap-password-hash`). El costo de la app lo prueban otros archivos.
vi.mock("./password-hash", async (importOriginal) =>
  (await import("./testing/cheap-password-hash")).withCheapCost(await importOriginal()),
);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** La vida máxima de fábrica (ADR 0112): 720 horas, 30 días. */
const MAX_AGE = 720 * HOUR;

const BASE_CONFIG: AuthConfig = {
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "v".repeat(40),
  CLIENT_IP_HEADER: undefined,
  TRUSTED_PROXIES: [],
};
const PASSWORD = "una clave de prueba larga 7";

let t: TestDatabase;
let db: Database;
/**
 * Otro grupo de conexiones a la misma base, como otra instancia de la app: las entradas que
 * esperan su turno ocupan una conexión cada una y no pueden dejar sin conexiones a la prueba.
 */
let otherDb: Database;
let service: AuthService;
const logLines: string[] = [];
const logger = createLogger({ level: "debug", sink: (line) => logLines.push(line) });

function build(config: Partial<AuthConfig> = {}): AuthService {
  return createAuthService(createAuth({ db, config: { ...BASE_CONFIG, ...config }, logger }), db);
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  otherDb = createDatabase(t.url, { poolMax: 4 });
  service = build();
});
afterAll(async () => {
  await closeDatabase(otherDb);
  await t.drop();
});

/** La misma autenticación sobre el otro grupo de conexiones. */
function buildOther(config: Partial<AuthConfig> = {}): AuthService {
  return createAuthService(
    createAuth({ db: otherDb, config: { ...BASE_CONFIG, ...config }, logger }),
    otherDb,
  );
}
beforeEach(async () => {
  logLines.length = 0;
  await db.delete(authThrottle);
});

let counter = 0;
async function newPerson() {
  counter += 1;
  return createUserWithPassword(db, {
    email: `vida${counter}@example.test`,
    name: `Vida ${counter}`,
    password: PASSWORD,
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

/** Entra con la contraseña, como desde el navegador que manda `cookies`, y dice con qué sesión. */
async function enter(email: string, options: { with?: AuthService; cookies?: Headers } = {}) {
  const signedIn = await (options.with ?? service).signIn(
    { email, password: PASSWORD },
    options.cookies ?? new Headers(),
  );
  expect(signedIn.result).toMatchObject({ ok: true });
  const cookies = cookiesFrom(signedIn);
  const current = await service.getSession(cookies);
  if (!current) throw new Error("no session after sign-in");
  return { cookies, sessionId: current.session.id };
}

/**
 * Pone la edad de una sesión: se abrió hace `openedAgo`, con la hora de la base, que es la que
 * mide la vida máxima; y se renovó hace `usedAgo`, con la hora de la app y el vencimiento que le
 * dejó esa renovación (siete días después), que es lo que mira la librería.
 */
async function age(sessionId: string, times: { openedAgo: number; usedAgo: number }) {
  const now = Date.now();
  const renewed = now - times.usedAgo;
  await db
    .update(session)
    .set({
      createdAt: sql`now() - make_interval(secs => ${times.openedAgo / 1000})`,
      updatedAt: new Date(renewed),
      expiresAt: new Date(renewed + SESSION_EXPIRES_IN_SECONDS * 1000),
    })
    .where(eq(session.id, sessionId));
}

const exists = async (sessionId: string) =>
  (await db.select({ id: session.id }).from(session).where(eq(session.id, sessionId))).length > 0;

/** Las sesiones de alguien que abren algo: vigentes, no pendientes. */
const liveSessionsOf = async (userId: string) =>
  (
    await db
      .select({ id: session.id })
      .from(session)
      .where(and(eq(session.userId, userId), gt(session.expiresAt, new Date())))
      .orderBy(asc(session.id))
  ).map((row) => row.id);

const logged = (msg: string) =>
  logLines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((l) => l.msg === msg);

/**
 * Cuántas consultas de esta base esperan un candado para activar una sesión: el turno de la cuenta
 * (la fila de la persona) o sus sesiones.
 */
async function waitingToActivate(): Promise<number> {
  const result = await db.execute<{ waiting: number }>(
    sql`select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and (query ilike '%from "session"%for update%'
            or query ilike '%from "user"%for no key update%')`,
  );
  return result.rows[0]?.waiting ?? 0;
}

/** Espera a que haya tantas consultas esperando el turno de una cuenta o sus sesiones. */
async function waitingOnSessions(atLeast: number) {
  await expect.poll(waitingToActivate, { timeout: 10_000 }).toBeGreaterThanOrEqual(atLeast);
}

/** Cuántas consultas de esta base esperan un candado, el que sea. */
async function waitingOnAnyLock(): Promise<number> {
  const result = await db.execute<{ waiting: number }>(
    sql`select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return result.rows[0]?.waiting ?? 0;
}

/**
 * Espera a que eso termine o a que esté esperando un candado (`waiting` cuenta a quienes esperan),
 * lo que pase primero. No mira el reloj: si no pasa ninguna de las dos, la corta el plazo de la
 * prueba.
 */
async function settledOrWaiting(work: Promise<unknown>, waiting: () => Promise<number>) {
  let settled = false;
  const mark = () => {
    settled = true;
  };
  work.then(mark, mark);
  while (!settled && (await waiting()) < 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("vida máxima", () => {
  it("una sesión abierta hace más de la vida máxima no entra aunque se haya usado ayer, y se borra", async () => {
    const person = await newPerson();
    const here = await enter(person.email);
    // Se abrió hace 31 días y se usó ayer: para la librería sigue vigente seis días más.
    await age(here.sessionId, { openedAgo: MAX_AGE + DAY, usedAgo: DAY });

    expect(await service.getSession(here.cookies)).toBeNull();
    expect(await exists(here.sessionId)).toBe(false);
    expect(logged("auth.session_max_age_reached")).toEqual([
      expect.objectContaining({ userId: person.id }),
    ]);
  });

  it("lo mismo al renovarla, que es lo que hace el proxy en cada página: además quita la cookie", async () => {
    const person = await newPerson();
    const here = await enter(person.email);
    // Usada hace dos días: le toca renovarse, y la renovación no la salva.
    await age(here.sessionId, { openedAgo: MAX_AGE + DAY, usedAgo: 2 * DAY });

    const renewed = await service.refreshSession(here.cookies);
    const name = sessionCookieName(false);
    const cleared = renewed.responseHeaders
      .getSetCookie()
      .filter((line) => line.startsWith(`${name}=`));
    expect(cleared).toHaveLength(1);
    expect(cleared[0]).toMatch(new RegExp(`^${name.replace(".", "\\.")}=;.*Max-Age=0`));
    expect(await exists(here.sessionId)).toBe(false);
    expect(await service.getSession(here.cookies)).toBeNull();
  });

  it("un día antes de la vida máxima sigue entrando, y renovarla no le cambia la hora de apertura", async () => {
    const person = await newPerson();
    const here = await enter(person.email);
    await age(here.sessionId, { openedAgo: MAX_AGE - DAY, usedAgo: 2 * DAY });
    const [before] = await db.select().from(session).where(eq(session.id, here.sessionId));

    await service.refreshSession(here.cookies);
    const [after] = await db.select().from(session).where(eq(session.id, here.sessionId));
    expect(after?.createdAt).toEqual(before?.createdAt);
    expect(after?.expiresAt.getTime()).toBeGreaterThan(before?.expiresAt.getTime() ?? 0);
    expect((await service.getSession(here.cookies))?.session.id).toBe(here.sessionId);
  });

  it("renovarla no le toca la marca de haberse identificado hace poco (ADR 0117)", async () => {
    const person = await newPerson();
    const here = await enter(person.email);
    await age(here.sessionId, { openedAgo: DAY, usedAgo: 2 * DAY });
    // La librería no conoce la columna: al renovar la sesión no la borra ni la corre.
    await db
      .update(session)
      .set({ identifiedAt: sql`now() - make_interval(secs => 180)` })
      .where(eq(session.id, here.sessionId));
    const [before] = await db.select().from(session).where(eq(session.id, here.sessionId));

    await service.refreshSession(here.cookies);
    const [after] = await db.select().from(session).where(eq(session.id, here.sessionId));
    expect(after?.expiresAt.getTime()).toBeGreaterThan(before?.expiresAt.getTime() ?? 0);
    expect(after?.identifiedAt).toEqual(before?.identifiedAt);
    expect(after?.token).toBe(before?.token);
    expect(
      await listOwnSessions(db, {
        userId: person.id,
        sessionId: here.sessionId,
        sessionToken: after?.token ?? "",
      }),
    ).toMatchObject({ ok: true });
  });

  it("se configura: con dos horas, una de tres horas no entra y una de una hora sí", async () => {
    const short = build({ SESSION_MAX_AGE_HOURS: 2 });
    const person = await newPerson();
    const old = await enter(person.email, { with: short });
    const fresh = await enter(person.email, { with: short });
    await age(old.sessionId, { openedAgo: 3 * HOUR, usedAgo: HOUR });
    await age(fresh.sessionId, { openedAgo: HOUR, usedAgo: HOUR });

    expect(await short.getSession(old.cookies)).toBeNull();
    expect((await short.getSession(fresh.cookies))?.session.id).toBe(fresh.sessionId);
    // Con el valor de fábrica, una de tres horas entra.
    const other = await enter(person.email);
    await age(other.sessionId, { openedAgo: 3 * HOUR, usedAgo: HOUR });
    expect((await service.getSession(other.cookies))?.session.id).toBe(other.sessionId);
  });

  it("con el reloj de la app tres horas atrasado, una sesión pasada de la vida máxima no entra ni se renueva", async () => {
    // Otra instancia de la app, con su reloj corrido. Antes de la revisión el corte lo calculaba
    // la app con su reloj: esa instancia seguía aceptando la sesión tanto como estuviera atrasada.
    const person = await newPerson();
    const read = await enter(person.email);
    const renewed = await enter(person.email);
    await age(read.sessionId, { openedAgo: MAX_AGE + HOUR, usedAgo: 2 * DAY });
    await age(renewed.sessionId, { openedAgo: MAX_AGE + HOUR, usedAgo: 2 * DAY });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() - 3 * HOUR);
      expect(await service.getSession(read.cookies)).toBeNull();
      const out = await service.refreshSession(renewed.cookies);
      expect(out.responseHeaders.get("set-cookie")).toContain("Max-Age=0");
    } finally {
      vi.useRealTimers();
    }
    expect(await exists(read.sessionId)).toBe(false);
    expect(await exists(renewed.sessionId)).toBe(false);
  });

  it("con el reloj de la app dos días adelantado, una sesión con un día por delante sigue entrando", async () => {
    const person = await newPerson();
    const here = await enter(person.email);
    await age(here.sessionId, { openedAgo: MAX_AGE - DAY, usedAgo: HOUR });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 2 * DAY);
      expect((await service.getSession(here.cookies))?.session.id).toBe(here.sessionId);
    } finally {
      vi.useRealTimers();
    }
    expect(await exists(here.sessionId)).toBe(true);
  });

  it("la hora de apertura la pone la base al quedar vigente la sesión, no el reloj de la app", async () => {
    const person = await newPerson();
    vi.useFakeTimers({ toFake: ["Date"] });
    let sessionId: string;
    try {
      // Esta instancia cree que es hace diez días.
      vi.setSystemTime(Date.now() - 10 * DAY);
      sessionId = (await enter(person.email)).sessionId;
    } finally {
      vi.useRealTimers();
    }
    const [row] = await db
      .select({
        sinceOpened: sql<number>`extract(epoch from now() - ${session.createdAt})::float8`,
      })
      .from(session)
      .where(eq(session.id, sessionId));
    // Con el reloj de la app habría quedado abierta "hace diez días". El margen es de un día.
    expect(row?.sinceOpened).toBeGreaterThanOrEqual(0);
    expect(row?.sinceOpened).toBeLessThan(DAY / 1000);
  });

  it("la lista de sesiones de la cuenta no muestra las que pasaron la vida máxima", async () => {
    const person = await newPerson();
    const here = await enter(person.email);
    const old = await enter(person.email);
    await age(old.sessionId, { openedAgo: MAX_AGE + DAY, usedAgo: DAY });
    // Ver la lista pide haberse identificado hace poco, y eso le da a la sesión un token nuevo: la
    // lista se pide con ese (ADR 0117).
    const [opened] = await db
      .select({ token: session.token })
      .from(session)
      .where(eq(session.id, here.sessionId));
    const sessionToken = await markIdentified(db, {
      userId: person.id,
      sessionId: here.sessionId,
      sessionToken: opened?.token ?? "",
      ageSeconds: 0,
    });
    if (sessionToken === null) throw new Error("the session was not marked");
    const who = { userId: person.id, sessionId: here.sessionId, sessionToken };

    const listed = await listOwnSessions(db, who);
    expect(listed.ok && listed.sessions.map((s) => s.id)).toEqual([here.sessionId]);
    const shortLimits = sessionLimitsFrom({ SESSION_MAX_AGE_HOURS: 1 });
    await age(here.sessionId, { openedAgo: 2 * HOUR, usedAgo: HOUR });
    expect(await listOwnSessions(db, who, new Date(), shortLimits)).toEqual({
      ok: true,
      sessions: [],
    });
  });
});

describe("al volver a entrar, la sesión que traía la cookie deja de valer (SA-12)", () => {
  it("entrar de nuevo con la misma cuenta cierra la de antes, y la nueva entra", async () => {
    const person = await newPerson();
    const before = await enter(person.email);
    const after = await enter(person.email, { cookies: before.cookies });

    expect(after.sessionId).not.toBe(before.sessionId);
    expect(await service.getSession(before.cookies)).toBeNull();
    expect(await exists(before.sessionId)).toBe(false);
    expect((await service.getSession(after.cookies))?.session.id).toBe(after.sessionId);
    expect(logged("auth.previous_session_closed")).toEqual([
      expect.objectContaining({ userId: person.id }),
    ]);
    // Ni el token ni la cookie quedan en el registro.
    const [row] = await db.select().from(session).where(eq(session.id, after.sessionId));
    expect(logLines.join("\n")).not.toContain(row?.token ?? "sin token");
  });

  it("entrar con otra cuenta en el mismo navegador cierra la de la primera, y solo esa", async () => {
    const ana = await newPerson();
    const beto = await newPerson();
    const anaHere = await enter(ana.email);
    const anaElsewhere = await enter(ana.email);
    const betoHere = await enter(beto.email, { cookies: anaHere.cookies });

    expect(await service.getSession(anaHere.cookies)).toBeNull();
    expect((await service.getSession(anaElsewhere.cookies))?.session.id).toBe(
      anaElsewhere.sessionId,
    );
    expect((await service.getSession(betoHere.cookies))?.user.id).toBe(beto.id);
  });

  it("una entrada que falla no cierra la sesión que traía la cookie", async () => {
    const person = await newPerson();
    const here = await enter(person.email);
    const wrong = await service.signIn(
      { email: person.email, password: "no es la clave de prueba" },
      here.cookies,
    );
    expect(wrong.result).toEqual({ ok: false, reason: "invalid_credentials" });
    expect((await service.getSession(here.cookies))?.session.id).toBe(here.sessionId);
  });

  it("la entrada sin contraseña (cuenta recién creada o vuelta del proveedor) también la cierra", async () => {
    const ana = await newPerson();
    const beto = await newPerson();
    const anaHere = await enter(ana.email);
    const started = await service.startSession(beto.id, anaHere.cookies);

    expect(await service.getSession(anaHere.cookies)).toBeNull();
    expect((await service.getSession(cookiesFrom(started)))?.user.id).toBe(beto.id);
  });

  it("una cookie con la firma mal no cierra la sesión que nombra", async () => {
    const ana = await newPerson();
    const beto = await newPerson();
    const anaHere = await enter(ana.email);
    const [row] = await db.select().from(session).where(eq(session.id, anaHere.sessionId));
    if (!row) throw new Error("no session row");
    const forged = await makeSignature(row.token, "otra llave que no es la de la app 123456");
    const name = sessionCookieName(false);
    await enter(beto.email, {
      cookies: new Headers({ cookie: `${name}=${encodeURIComponent(`${row.token}.${forged}`)}` }),
    });

    expect((await service.getSession(anaHere.cookies))?.session.id).toBe(anaHere.sessionId);
  });
});

describe("tope de sesiones por cuenta", () => {
  it("al pasar el tope se cierra la usada hace más tiempo, no la más vieja", async () => {
    const three = build({ SESSION_MAX_PER_ACCOUNT: 3 });
    const person = await newPerson();
    const first = await enter(person.email, { with: three });
    const second = await enter(person.email, { with: three });
    const third = await enter(person.email, { with: three });
    // La primera se abrió antes que todas, pero es la que se usó hace menos.
    await age(first.sessionId, { openedAgo: 5 * DAY, usedAgo: HOUR });
    await age(second.sessionId, { openedAgo: 4 * DAY, usedAgo: 3 * DAY });
    await age(third.sessionId, { openedAgo: 3 * DAY, usedAgo: 2 * DAY });

    const fourth = await enter(person.email, { with: three });
    expect(await liveSessionsOf(person.id)).toEqual(
      [first.sessionId, third.sessionId, fourth.sessionId].sort(),
    );
    expect(await three.getSession(second.cookies)).toBeNull();
    expect(logged("auth.sessions_evicted")).toEqual([
      expect.objectContaining({ userId: person.id, closed: 1, maxPerAccount: 3 }),
    ]);
  });

  it("las vencidas y las que pasaron la vida máxima se borran al entrar y no cuentan para el tope", async () => {
    const two = build({ SESSION_MAX_PER_ACCOUNT: 2 });
    const person = await newPerson();
    // Tres sesiones abiertas con el tope de fábrica; la entrada siguiente, con un tope de dos.
    const expired = await enter(person.email);
    const old = await enter(person.email);
    const open = await enter(person.email);
    await db
      .update(session)
      .set({ expiresAt: new Date(Date.now() - DAY) })
      .where(eq(session.id, expired.sessionId));
    await age(old.sessionId, { openedAgo: MAX_AGE + DAY, usedAgo: DAY });
    logLines.length = 0;

    const fresh = await enter(person.email, { with: two });
    expect(await exists(expired.sessionId)).toBe(false);
    expect(await exists(old.sessionId)).toBe(false);
    expect(await liveSessionsOf(person.id)).toEqual([open.sessionId, fresh.sessionId].sort());
    // Ninguna vigente se cerró por el tope.
    expect(logged("auth.sessions_evicted")).toEqual([]);
  });

  it("el tope de fábrica es 10: la undécima entrada cierra una", async () => {
    const person = await newPerson();
    for (let i = 0; i < 11; i += 1) await enter(person.email);
    expect(await liveSessionsOf(person.id)).toHaveLength(10);
  });

  it("el tope es por cuenta: las sesiones de otra persona no cuentan ni se cierran", async () => {
    const one = build({ SESSION_MAX_PER_ACCOUNT: 1 });
    const ana = await newPerson();
    const beto = await newPerson();
    const anaHere = await enter(ana.email, { with: one });
    const betoFirst = await enter(beto.email, { with: one });
    const betoSecond = await enter(beto.email, { with: one });

    expect(await liveSessionsOf(ana.id)).toEqual([anaHere.sessionId]);
    expect(await liveSessionsOf(beto.id)).toEqual([betoSecond.sessionId]);
    expect(await one.getSession(betoFirst.cookies)).toBeNull();
  });

  it("una sesión recién escrita no abre nada hasta quedar vigente", async () => {
    const person = await newPerson();
    const token = newSessionToken();
    const now = new Date();
    await db.insert(session).values({
      id: crypto.randomUUID(),
      token,
      userId: person.id,
      expiresAt: PENDING_EXPIRES_AT,
      createdAt: now,
      updatedAt: now,
    });
    const signature = await makeSignature(token, BASE_CONFIG.AUTH_SECRET);
    const name = sessionCookieName(false);
    const cookie = new Headers({
      cookie: `${name}=${encodeURIComponent(`${token}.${signature}`)}`,
    });
    expect(await service.getSession(cookie)).toBeNull();
  });

  it("si la sesión se cierra antes de quedar vigente (un cambio de contraseña en ese instante), la entrada no vale", async () => {
    const person = await newPerson();
    const here = await enter(person.email);
    // Otro proceso tiene tomadas las sesiones de la cuenta, como un cambio de contraseña en curso:
    // la entrada nueva escribe su fila y su activación espera.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked = () => {};
    const reached = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const change = db.transaction(async (tx) => {
      await lockSessionsOf(tx, person.id);
      locked();
      await held;
      // Cierra todas, también la que la entrada acaba de escribir.
      await tx.delete(session).where(eq(session.userId, person.id));
    });
    await reached;
    const attempt = service.signIn({ email: person.email, password: PASSWORD }, new Headers());
    await waitingOnSessions(1);
    release();
    await change;

    expect((await attempt).result).toEqual({ ok: false, reason: "invalid_credentials" });
    expect(await db.select().from(session).where(eq(session.userId, person.id))).toEqual([]);
    expect(await service.getSession(here.cookies)).toBeNull();
    expect(logged("auth.session_closed_before_activation")).toEqual([
      expect.objectContaining({ userId: person.id }),
    ]);
  });

  it("las entradas que llegan mientras otra se activa esperan su turno: no se cuelan ni la hacen fallar", async () => {
    // La toma de candados lee qué filas tomar al empezar y las toma después. Antes de la revisión,
    // una entrada que quedaba vigente en medio obligaba a empezar de nuevo, y a la tercera vez la
    // entrada fallaba: con 48 entradas a la vez de una cuenta, desde 16 procesos, fallaron 2 y 17
    // de 720. Aquí la toma se hace en dos pasos y en medio llega otra entrada de la misma cuenta,
    // cada vez que se toma. Con el turno, esa otra espera: la toma ocurre una sola vez.
    const limits = sessionLimitsFrom({ SESSION_MAX_PER_ACCOUNT: 2 });
    const others = buildOther({ SESSION_MAX_PER_ACCOUNT: 2 });
    const person = await newPerson();
    const older = await enter(person.email, { with: build({ SESSION_MAX_PER_ACCOUNT: 2 }) });
    const now = new Date();
    const pendingId = crypto.randomUUID();
    await db.insert(session).values({
      id: pendingId,
      token: newSessionToken(),
      userId: person.id,
      expiresAt: PENDING_EXPIRES_AT,
      createdAt: now,
      updatedAt: now,
    });

    let rounds = 0;
    const arrivals: Promise<WithHeaders<void>>[] = [];
    const staleLock = async (tx: DatabaseExecutor, userId: string): Promise<string[]> => {
      rounds += 1;
      const seen = await tx
        .select({ id: session.id })
        .from(session)
        .where(eq(session.userId, userId));
      const arrival = others.startSession(person.id, new Headers());
      arrivals.push(arrival);
      await settledOrWaiting(arrival, waitingToActivate);
      const rows = await tx
        .select({ id: session.id })
        .from(session)
        .where(
          inArray(
            session.id,
            seen.map((row) => row.id),
          ),
        )
        .orderBy(asc(session.id))
        .for("update");
      return rows.map((row) => row.id);
    };

    const result = await activateSession(db, { userId: person.id, sessionId: pendingId }, limits, {
      lock: staleLock,
    });
    expect(result).toEqual({ ok: true, closed: 0 });
    expect(rounds).toBe(1);
    // La que llegó en medio entra después, con su turno, y cierra la usada hace más tiempo.
    const arrived = await Promise.all(arrivals);
    expect(arrived).toHaveLength(1);
    const arrivedSession = await service.getSession(cookiesFrom(arrived[0] as WithHeaders<void>));
    expect(arrivedSession?.user.id).toBe(person.id);
    expect(await liveSessionsOf(person.id)).toEqual(
      [pendingId, arrivedSession?.session.id ?? ""].sort(),
    );
    expect(await service.getSession(older.cookies)).toBeNull();
  });

  it("cuatro entradas a la vez de la misma cuenta: entran las cuatro, de a una, y quedan las del tope", async () => {
    const others = buildOther({ SESSION_MAX_PER_ACCOUNT: 2 });
    const person = await newPerson();
    const older = await enter(person.email);
    // La prueba tiene el turno de la cuenta: las cuatro escriben su fila y esperan.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let taken = () => {};
    const reached = new Promise<void>((resolve) => {
      taken = resolve;
    });
    const turn = db.transaction(async (tx) => {
      await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.id, person.id))
        .for("no key update");
      taken();
      await held;
    });
    await reached;
    const entries = [1, 2, 3, 4].map(() => others.startSession(person.id, new Headers()));
    try {
      await waitingOnSessions(4);
    } finally {
      release();
      await turn;
    }

    const started = await Promise.all(entries);
    const entered: string[] = [];
    for (const one of started) {
      // Todas recibieron su cookie: ninguna falló. Las dos primeras ya las cerró el tope.
      expect(one.responseHeaders.getSetCookie()).not.toEqual([]);
      const current = await service.getSession(cookiesFrom(one));
      if (current) entered.push(current.session.id);
    }
    expect(entered).toHaveLength(2);
    expect(await liveSessionsOf(person.id)).toEqual([...entered].sort());
    expect(await service.getSession(older.cookies)).toBeNull();
    // Ninguna quedó a medias.
    const rows = await db.select().from(session).where(eq(session.userId, person.id));
    expect(rows).toHaveLength(2);
  });

  it("usar un enlace de contraseña que comprueba el correo mientras la cuenta entra: no se traban", async () => {
    // El enlace toma las sesiones y toca la fila de la persona; la entrada toma la fila de la
    // persona (su turno) y después las sesiones. Con el orden cruzado, cada uno esperaba al otro
    // y la base cortaba a uno de los dos ("deadlock detected").
    const limits = sessionLimitsFrom({});
    const person = await newPerson();
    let link = "";
    const asked = await requestPasswordReset(
      {
        db: otherDb,
        logger,
        appUrl: BASE_CONFIG.APP_URL,
        sendResetMail: async (mail) => {
          link = mail.link;
        },
      },
      { email: person.email, address: null },
    );
    if (asked.status !== "accepted") throw new Error("reset request not accepted");
    await asked.deliver();
    const token = link.slice(link.lastIndexOf("/") + 1);
    const now = new Date();
    const pendingId = crypto.randomUUID();
    await db.insert(session).values({
      id: pendingId,
      token: newSessionToken(),
      userId: person.id,
      expiresAt: PENDING_EXPIRES_AT,
      createdAt: now,
      updatedAt: now,
    });

    // La entrada ya tiene su turno y todavía no tomó las sesiones: en ese momento se usa el enlace.
    let reset: Promise<unknown> = Promise.resolve();
    const withResetInBetween = async (tx: DatabaseExecutor, userId: string) => {
      reset = completePasswordReset(otherDb, { token, password: "otra clave larga nueva 5" });
      reset.catch(() => {});
      await settledOrWaiting(reset, waitingOnAnyLock);
      return lockSessionsOf(tx, userId);
    };
    const result = await activateSession(db, { userId: person.id, sessionId: pendingId }, limits, {
      lock: withResetInBetween,
    });
    // La entrada termina primero y el enlace después: el enlace cierra la sesión recién abierta.
    expect(result).toEqual({ ok: true, closed: 0 });
    await expect(reset).resolves.toMatchObject({ sessionsClosed: 1 });
    expect(await db.select().from(session).where(eq(session.userId, person.id))).toEqual([]);
    const [owner] = await db.select().from(user).where(eq(user.id, person.id));
    expect(owner?.emailVerified).toBe(true);
  });
});

describe("lo que el arreglo supone que no pasa", () => {
  /** Tiene tomadas las sesiones de alguien hasta que se suelte; al soltar, puede cerrarlas todas. */
  async function holdSessionsOf(userId: string, options: { thenClose: boolean }) {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked = () => {};
    const reached = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const done = db.transaction(async (tx) => {
      await lockSessionsOf(tx, userId);
      locked();
      await held;
      if (options.thenClose) await tx.delete(session).where(eq(session.userId, userId));
    });
    await reached;
    return { release, done };
  }

  it("la entrada sin contraseña cuya sesión se cierra antes de quedar vigente no deja cookie ni lanza", async () => {
    const person = await newPerson();
    await enter(person.email);
    const closing = await holdSessionsOf(person.id, { thenClose: true });
    const attempt = service.startSession(person.id, new Headers());
    await waitingOnSessions(1);
    closing.release();
    await closing.done;

    const started = await attempt;
    expect(started.responseHeaders.getSetCookie()).toEqual([]);
    expect(await db.select().from(session).where(eq(session.userId, person.id))).toEqual([]);
  });

  it("una sesión vigente que la activación no tiene tomada: lanza sin cerrar nada y la fila queda pendiente", async () => {
    // Con el turno no puede pasar: solo queda vigente una sesión con el turno de su cuenta. Si
    // pasara (una fila escrita a mano), la activación no cuenta a ciegas.
    const limits = sessionLimitsFrom({ SESSION_MAX_PER_ACCOUNT: 1 });
    const person = await newPerson();
    const open = await enter(person.email);
    const pendingId = crypto.randomUUID();
    const now = new Date();
    await db.insert(session).values({
      id: pendingId,
      token: newSessionToken(),
      userId: person.id,
      expiresAt: PENDING_EXPIRES_AT,
      createdAt: now,
      updatedAt: now,
    });
    // Toma todas menos la vigente.
    let rounds = 0;
    const missing = async (tx: DatabaseExecutor, userId: string) => {
      rounds += 1;
      return (await lockSessionsOf(tx, userId)).filter((id) => id !== open.sessionId);
    };

    await expect(
      activateSession(db, { userId: person.id, sessionId: pendingId }, limits, { lock: missing }),
    ).rejects.toThrow(/outside the turn/);
    expect(rounds).toBe(1);
    const [row] = await db.select().from(session).where(eq(session.id, pendingId));
    expect(row?.expiresAt).toEqual(PENDING_EXPIRES_AT);
    expect((await service.getSession(open.cookies))?.session.id).toBe(open.sessionId);
  });

  it("la limpieza de cada hora no se lleva una sesión pendiente mientras pudiera servir", async () => {
    const person = await newPerson();
    const now = new Date();
    const insertPending = async (createdAt: Date) => {
      const id = crypto.randomUUID();
      await db.insert(session).values({
        id,
        token: newSessionToken(),
        userId: person.id,
        expiresAt: PENDING_EXPIRES_AT,
        createdAt,
        updatedAt: createdAt,
      });
      return id;
    };
    // Una entrada en curso; otra cortada hace más que la vida máxima más larga que se puede poner.
    const inFlight = await insertPending(now);
    const abandoned = await insertPending(
      new Date(now.getTime() - SESSION_MAX_AGE_HOURS_LIMIT * HOUR - DAY),
    );
    const expired = await enter(person.email);
    await db
      .update(session)
      .set({ expiresAt: new Date(now.getTime() - HOUR) })
      .where(eq(session.id, expired.sessionId));

    await housekeeping(db, undefined, now);
    expect(await exists(inFlight)).toBe(true);
    expect(await exists(abandoned)).toBe(false);
    expect(await exists(expired.sessionId)).toBe(false);
    // Y la que estaba en curso todavía se activa.
    expect(
      await activateSession(db, { userId: person.id, sessionId: inFlight }, sessionLimitsFrom({})),
    ).toEqual({ ok: true, closed: 0 });
  });
});
