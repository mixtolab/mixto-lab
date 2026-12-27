/**
 * Pruebas de la cuenta (ADR 0060; otro cambio, ADR 0117) contra una base real. Demuestran: cambiar
 * la contraseña sin escribir la actual falla; cambiarla cierra las otras sesiones de la persona y
 * deja la que hizo el cambio; ver y cerrar sesiones pide que la sesión que pide haya vuelto a
 * identificarse hace poco, y volver a identificarse le da un token nuevo; probar contraseñas desde
 * una sesión choca con un límite de esa sesión, que los fallos de la entrada no gastan; y cerrar una
 * sesión desde la lista la deja inválida en la petición siguiente. Las personas, los correos y las
 * claves son inventados.
 */
import { createLogger, isAppError } from "@mixto/core";
import {
  account,
  auditLog,
  authThrottle,
  type Database,
  passwordReset,
  session,
  user,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { makeSignature } from "better-auth/crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addMember, insertWorkspace } from "../test-helpers";
import {
  type ChangePasswordInput,
  type CloseOwnSessionsInput,
  changeOwnPassword,
  closeOwnSessions,
  hasLocalPassword,
  identificationOptions,
  listOwnSessions,
  markIdentified,
  reidentifyWithPassword,
} from "./account";
import { type AuthConfig, createAuth, sessionCookieName } from "./auth";
import { oidcProviderId } from "./oidc";
import { completePasswordReset, createResetLinkAsOperator } from "./password-reset";
import { EMAIL_THROTTLE, REAUTH_WINDOW_MS, SESSION_PROOF_THROTTLE } from "./policy";
import { type AuthService, createAuthService, type WithHeaders } from "./service";
import { addressKey, emailKey, sessionProofKey } from "./throttle";
import { CREDENTIAL_PROVIDER, createUserWithPassword } from "./users";

// Estas pruebas cuentan intentos y cruzan sesiones: corren el mismo scrypt con un costo chico
// (ver `./testing/cheap-password-hash`). El costo de la app lo prueban otros archivos.
vi.mock("./password-hash", async (importOriginal) =>
  (await import("./testing/cheap-password-hash")).withCheapCost(await importOriginal()),
);

let t: TestDatabase;
let db: Database;
let service: AuthService;

const CONFIG: AuthConfig = {
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "c".repeat(40),
  CLIENT_IP_HEADER: undefined,
  TRUSTED_PROXIES: [],
};
const PASSWORD = "la clave de siempre 0001";
const NEW_PASSWORD = "una clave nueva y larga 2";
const WRONG = "no es la clave actual 99";
const CURRENCY = "XTS";
const START = new Date("2031-03-04T10:00:00Z").getTime();

let clock = START;
const logLines: string[] = [];
const logger = createLogger({ level: "debug", sink: (line) => logLines.push(line) });

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  const auth = createAuth({ db, config: CONFIG, logger, now: () => new Date(clock) });
  service = createAuthService(auth, db);
});
afterAll(async () => {
  await t.drop();
});
beforeEach(async () => {
  clock = START;
  logLines.length = 0;
  issued.length = 0;
  await db.delete(authThrottle);
});

let counter = 0;
async function newPerson() {
  counter += 1;
  return createUserWithPassword(db, {
    email: `persona${counter}@example.test`,
    name: `Persona ${counter}`,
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

/** Entra con la contraseña, como desde un navegador nuevo, y devuelve sus cookies y su sesión. */
async function browser(email: string, password = PASSWORD) {
  const signedIn = await service.signIn({ email, password }, new Headers());
  expect(signedIn.result).toMatchObject({ ok: true });
  const cookies = cookiesFrom(signedIn);
  const current = await service.getSession(cookies);
  if (!current) throw new Error("no session after sign-in");
  return {
    cookies,
    sessionId: current.session.id,
    userId: current.user.id,
    sessionToken: tokenOf(cookies),
  };
}

/** Quién pide: la persona, su sesión y el token de la cookie con la que llega (`SessionRef`). */
type Who = { userId: string; sessionId: string; sessionToken: string };

/** El mismo navegador después de recibir una cookie nueva: la misma sesión, con el token de esa cookie. */
function withCookies<T extends Who>(who: T, cookies: Headers): T & { cookies: Headers } {
  return { ...who, cookies, sessionToken: tokenOf(cookies) };
}

async function signIn(email: string, password: string) {
  return (await service.signIn({ email, password }, new Headers())).result;
}

const deps = () => ({ db, logger, now: () => new Date(clock) });

/** Las cookies que dejó cada cambio de contraseña, con el token nuevo de la sesión que lo pidió. */
const issued: Headers[] = [];

/** La cookie que dejó el último cambio, como la mandaría el navegador en la petición siguiente. */
function lastIssued(): Headers {
  const last = issued.at(-1);
  if (!last) throw new Error("no cookie issued");
  return last;
}

function change(
  who: { userId: string; sessionId: string },
  overrides: Partial<ChangePasswordInput> = {},
) {
  const issueSessionCookie = async (token: string) => {
    issued.push(cookiesFrom(await service.issueSessionCookie(token, new Headers())));
  };
  return changeOwnPassword(
    { ...deps(), issueSessionCookie },
    {
      userId: who.userId,
      sessionId: who.sessionId,
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
      address: null,
      ...overrides,
    },
  );
}

/** Cierra sesiones como quien pide. Sin decir más, cierra las demás. */
function close(who: Who, overrides: Partial<Pick<CloseOwnSessionsInput, "only" | "address">> = {}) {
  return closeOwnSessions(deps(), {
    userId: who.userId,
    sessionId: who.sessionId,
    sessionToken: who.sessionToken,
    address: null,
    ...overrides,
  });
}

/**
 * Vuelve a identificarse con la contraseña, como quien pide. La cookie nueva, con el token que
 * estrena la sesión, queda en `issued` (`lastIssued`).
 */
function identify(who: Who, currentPassword = PASSWORD) {
  const issueSessionCookie = async (token: string) => {
    issued.push(cookiesFrom(await service.issueSessionCookie(token, new Headers())));
  };
  return reidentifyWithPassword(
    { ...deps(), issueSessionCookie },
    {
      userId: who.userId,
      sessionId: who.sessionId,
      sessionToken: who.sessionToken,
      currentPassword,
    },
  );
}

/** Lo que ve quien pide en la lista de sus sesiones. */
const listOf = (who: Who, now?: Date) =>
  listOwnSessions(
    db,
    { userId: who.userId, sessionId: who.sessionId, sessionToken: who.sessionToken },
    now,
  );

/**
 * Deja la sesión marcada como identificada tantos milisegundos antes de la hora de la base, que es
 * la que pone la marca y la que dice si fue hace poco (ADR 0117). No le cambia el token: es un
 * atajo de la prueba para lo que no prueba el estreno.
 */
async function identifiedAgo(sessionId: string, ms: number) {
  await db
    .update(session)
    .set({ identifiedAt: sql`now() - make_interval(secs => ${ms / 1000})` })
    .where(eq(session.id, sessionId));
}

/** Deja a la persona como quien entra solo con el proveedor: sin contraseña en la instalación. */
/** Una identidad de un proveedor de identidad, guardada como la guarda la entrada (`oidcProviderId`). */
const TEST_PROVIDER_ID = oidcProviderId("https://proveedor.ejemplo.test");

async function makeProviderOnly(userId: string) {
  await db
    .delete(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER)));
  await db.insert(account).values({
    userId,
    providerId: TEST_PROVIDER_ID,
    accountId: `sub-${userId}`,
  });
}

/** Margen de las pruebas del plazo: mucho más que lo que tarda una prueba. */
const MINUTE = 60_000;

const sessionIdsOf = async (userId: string) =>
  (await db.select({ id: session.id }).from(session).where(eq(session.userId, userId))).map(
    (r) => r.id,
  );

async function storedHash(userId: string) {
  const [row] = await db
    .select({ password: account.password })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER)));
  return row?.password ?? null;
}

/** El token que lleva la cookie de sesión de esas cabeceras: lo que va antes de la firma. */
function tokenOf(cookies: Headers): string {
  const name = sessionCookieName(false);
  const pair = (cookies.get("cookie") ?? "").split("; ").find((p) => p.startsWith(`${name}=`));
  const [token] = decodeURIComponent(pair?.slice(name.length + 1) ?? "").split(".");
  if (!token) throw new Error("no session cookie");
  return token;
}

const auditOf = (workspaceId: string) =>
  db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId)).orderBy(auditLog.id);

/** Espera a que haya al menos tantas consultas de esta base esperando un candado. */
async function waitingForALock(atLeast: number) {
  await expect
    .poll(
      async () => {
        const result = await db.execute<{ waiting: number }>(
          sql`select count(distinct l.pid)::int as waiting from pg_locks l
              join pg_stat_activity a on a.pid = l.pid
              where not l.granted and a.datname = current_database()`,
        );
        return result.rows[0]?.waiting ?? 0;
      },
      { timeout: 10_000 },
    )
    .toBeGreaterThanOrEqual(atLeast);
}

/** Espera a que alguna consulta de esta base quede esperando un candado. */
const someoneWaitsForALock = () => waitingForALock(1);

/** Retiene la fila de una sesión hasta que se suelte, como otro cierre en curso. */
async function holdSessionRow(sessionId: string) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached = () => {};
  const locked = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const done = db.transaction(async (tx) => {
    await tx
      .select({ id: session.id })
      .from(session)
      .where(eq(session.id, sessionId))
      .for("update");
    reached();
    await held;
  });
  await locked;
  return { release, done };
}

/** Retiene la fila de la cuenta de alguien hasta que se suelte, como otro cambio en curso. */
async function holdAccountRow(userId: string, changeTo?: string) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached = () => {};
  const locked = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const done = db.transaction(async (tx) => {
    const credential = and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER));
    await tx.select({ id: account.id }).from(account).where(credential).for("update");
    if (changeTo) await tx.update(account).set({ password: changeTo }).where(credential);
    reached();
    await held;
  });
  await locked;
  return { release, done };
}

// Cada entrada y cada cambio con clave paga un hash lento a propósito, y estas pruebas los repiten
// por decenas: solas tardan hasta 2,3 s, y con el equipo cargado pasan de los 5 s de las demás
// (ADR 0042, punto 2). El plazo es holgura para esa carga, no lo que la prueba comprueba.
describe("cambiar la contraseña", { timeout: 30_000 }, () => {
  it("con la actual: cambia, cierra las otras sesiones y deja viva la que hizo el cambio", async () => {
    const person = await newPerson();
    const workspaceId = await insertWorkspace(db, `cuenta-${person.id}`, CURRENCY);
    await addMember(db, workspaceId, person.id, "viewer");
    const here = await browser(person.email);
    const laptop = await browser(person.email);
    const phone = await browser(person.email);

    const result = await change(here, { address: "203.0.113.7" });
    expect(result).toMatchObject({ ok: true, sessionsClosed: 2, email: person.email });

    // La petición siguiente de cada navegador: el que cambió sigue dentro, con la cookie que le
    // dejó el cambio; los demás no. Su sesión es la misma, con otro token (ADR 0112): la cookie de
    // antes, que alguien pudo copiar, ya no entra.
    expect((await service.getSession(lastIssued()))?.session.id).toBe(here.sessionId);
    expect(await service.getSession(here.cookies)).toBeNull();
    expect(await service.getSession(laptop.cookies)).toBeNull();
    expect(await service.getSession(phone.cookies)).toBeNull();
    expect(await sessionIdsOf(person.id)).toEqual([here.sessionId]);
    // Con la de antes ya no se entra; con la nueva, sí.
    expect(await signIn(person.email, PASSWORD)).toEqual({
      ok: false,
      reason: "invalid_credentials",
    });
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });

    const rows = (await auditOf(workspaceId)).filter(
      (r) => r.action === "account.password_changed",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: person.id,
      entityType: "user",
      entityId: person.id,
      before: null,
      after: { email: person.email, sessionsClosed: 2 },
      ip: "203.0.113.7",
    });
    // Ni las contraseñas, ni la huella, ni el token (el de antes o el nuevo) o el identificador de
    // una sesión.
    const [renewed] = await db
      .select({ token: session.token })
      .from(session)
      .where(eq(session.id, here.sessionId));
    if (!renewed) throw new Error("the session that changed the password is gone");
    const written = JSON.stringify(await auditOf(workspaceId)) + logLines.join("\n");
    for (const secret of [
      PASSWORD,
      NEW_PASSWORD,
      await storedHash(person.id),
      here.sessionId,
      renewed.token,
      tokenOf(here.cookies),
    ]) {
      expect(written).not.toContain(secret);
    }
  });

  it("si no se puede poner la cookie nueva, el cambio queda igual y la de antes tampoco entra", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const failing = async (): Promise<void> => {
      throw new Error("the response is already gone");
    };
    const result = await changeOwnPassword(
      { ...deps(), issueSessionCookie: failing },
      {
        userId: here.userId,
        sessionId: here.sessionId,
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
        address: null,
      },
    );

    expect(result).toMatchObject({ ok: true, sessionsClosed: 0 });
    // La sesión sigue en la base con su token nuevo, pero nadie tiene su cookie: hay que volver a
    // entrar, ya con la contraseña nueva. Nunca vuelve a valer el token de antes.
    expect(await sessionIdsOf(person.id)).toEqual([here.sessionId]);
    expect(await service.getSession(here.cookies)).toBeNull();
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });
    const failure = logLines.find((line) => line.includes("auth.rotated_session_cookie_failed"));
    expect(failure).toContain(person.id);
    // Ni el token de antes ni el nuevo, que es el que iba en la llamada que falló.
    const [renewed] = await db
      .select({ token: session.token })
      .from(session)
      .where(eq(session.id, here.sessionId));
    for (const token of [tokenOf(here.cookies), renewed?.token ?? "sin token"]) {
      expect(logLines.join("\n")).not.toContain(token);
    }
  });

  it("sin escribir la actual, o con otra, falla y no cambia nada", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const other = await browser(person.email);
    const before = await storedHash(person.id);

    expect(await change(here, { currentPassword: "" })).toEqual({
      ok: false,
      reason: "wrong_password",
    });
    expect(await change(here, { currentPassword: WRONG })).toEqual({
      ok: false,
      reason: "wrong_password",
    });
    expect(await storedHash(person.id)).toBe(before);
    expect(await service.getSession(other.cookies)).not.toBeNull();
    expect(await signIn(person.email, PASSWORD)).toMatchObject({ ok: true });
  });

  it("una contraseña nueva que no cumple no gasta un intento ni cambia nada", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const error = await change(here, { newPassword: "corta" }).catch((e: unknown) => e);
    expect(isAppError(error) && error.code === "validation_failed").toBe(true);
    expect(await db.select().from(authThrottle)).toEqual([]);
    expect(await signIn(person.email, PASSWORD)).toMatchObject({ ok: true });
  });

  it("quien entra solo con el proveedor no tiene contraseña que cambiar", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    await db
      .delete(account)
      .where(and(eq(account.userId, person.id), eq(account.providerId, CREDENTIAL_PROVIDER)));
    await db.insert(account).values({
      userId: person.id,
      providerId: TEST_PROVIDER_ID,
      accountId: `sub-${person.id}`,
    });
    expect(await hasLocalPassword(db, person.id)).toBe(false);
    expect(await change(here)).toEqual({ ok: false, reason: "no_password" });
    // No se le creó una contraseña ni se gastó un intento.
    expect(await storedHash(person.id)).toBeNull();
    expect(await db.select().from(authThrottle)).toEqual([]);
  });

  it("borra un enlace para elegir contraseña que estuviera pendiente", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    await db.insert(passwordReset).values({
      userId: person.id,
      tokenHash: "f".repeat(64),
      origin: "email",
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(await change(here)).toMatchObject({ ok: true });
    expect(
      await db.select().from(passwordReset).where(eq(passwordReset.userId, person.id)),
    ).toEqual([]);
  });

  it("si la contraseña cambió entre la comprobación y el cambio, no pisa la otra", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const other = await browser(person.email);
    // Otro cambio tiene tomada la cuenta y deja otra contraseña guardada.
    const meanwhile = "contraseña guardada por otro cambio";
    const holder = await holdAccountRow(person.id, meanwhile);
    const attempt = change(here);
    await someoneWaitsForALock();
    holder.release();
    await holder.done;

    expect(await attempt).toEqual({ ok: false, reason: "changed_meanwhile" });
    expect(await storedHash(person.id)).toBe(meanwhile);
    expect(await service.getSession(other.cookies)).not.toBeNull();
  });

  it("una sesión que se cierra a mitad del cambio no lo completa", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const other = await browser(person.email);
    const before = await storedHash(person.id);
    // El cambio queda esperando la fila de la cuenta, ya con la contraseña comprobada...
    const holder = await holdAccountRow(person.id);
    const attempt = change(here);
    await someoneWaitsForALock();
    // ...y mientras tanto, desde otro navegador ya identificado, se cierra la sesión que lo pidió.
    await identifiedAgo(other.sessionId, 0);
    expect(await close(other, { only: here.sessionId })).toEqual({ ok: true, closed: 1 });
    holder.release();
    await holder.done;

    expect(await attempt).toEqual({ ok: false, reason: "session_closed" });
    expect(await storedHash(person.id)).toBe(before);
    expect(await service.getSession(other.cookies)).not.toBeNull();
    expect(await signIn(person.email, PASSWORD)).toMatchObject({ ok: true });
  });

  it("un enlace de contraseña usado a la vez que el cambio: van en fila, sin trabarse", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const link = await createResetLinkAsOperator(db, { email: person.email });
    if (!link) throw new Error("no reset link");
    // El cambio queda a medias, con sus candados tomados, esperando una sesión que otro retiene...
    const holder = await holdSessionRow(here.sessionId);
    const attempt = change(here);
    await waitingForALock(1);
    // ...y en ese momento alguien usa el enlace: toma su fila y va por la cuenta.
    const byLink = completePasswordReset(db, {
      token: link.token,
      password: "la clave que trae el enlace 3",
    }).then(
      () => "done" as const,
      (error: unknown) => error,
    );
    await waitingForALock(2);
    holder.release();
    await holder.done;

    // Sin el mismo orden de candados, cada uno espera al otro y la base aborta a uno de los dos.
    // Con el mismo orden, el enlace espera al cambio, que termina y lo borra: ya no vale.
    expect(await attempt).toMatchObject({ ok: true });
    const linked = await byLink;
    expect(isAppError(linked) && linked.code === "not_found").toBe(true);
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });
    expect(
      await db.select().from(passwordReset).where(eq(passwordReset.userId, person.id)),
    ).toEqual([]);
  });

  it("entradas con la contraseña de antes lanzadas mientras cambia: ninguna queda dentro", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const attempts = Array.from({ length: 6 }, () => signIn(person.email, PASSWORD));
    expect(await change(here)).toMatchObject({ ok: true });
    await Promise.all(attempts);
    // Las que terminaron antes del cambio fueron cerradas por él; las demás no llegaron a valer.
    expect(await sessionIdsOf(person.id)).toEqual([here.sessionId]);
  });

  it("la persona y la sesión salen de quien pide: con una sesión de otra persona no cambia nada", async () => {
    const ana = await newPerson();
    const beto = await newPerson();
    const anaHere = await browser(ana.email);
    const betoHere = await browser(beto.email);
    // Ana manda la sesión de Beto: no es de ella, así que su cambio no tiene sesión que conservar.
    expect(await change({ userId: ana.id, sessionId: betoHere.sessionId })).toEqual({
      ok: false,
      reason: "session_closed",
    });
    expect(await service.getSession(anaHere.cookies)).not.toBeNull();
    expect(await service.getSession(betoHere.cookies)).not.toBeNull();
    expect(await signIn(ana.email, PASSWORD)).toMatchObject({ ok: true });
  });
});

describe("límite de intentos de la contraseña actual (ADR 0117)", { timeout: 30_000 }, () => {
  it("diez fallos seguidos bloquean el siguiente, aunque traiga la buena", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const before = await storedHash(person.id);
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures; i += 1) {
      expect(await change(here, { currentPassword: `${WRONG}-${i}` })).toEqual({
        ok: false,
        reason: "wrong_password",
      });
    }
    const blocked = await change(here);
    expect(blocked).toMatchObject({ ok: false, reason: "too_many_attempts" });
    if (!blocked.ok && blocked.reason === "too_many_attempts") {
      expect(blocked.retryAfterSeconds).toBe(SESSION_PROOF_THROTTLE.lockMs / 1000);
    }
    // Bloqueado, no se probó nada: la contraseña sigue siendo la de antes.
    expect(await storedHash(person.id)).toBe(before);

    // El bloqueo vence solo.
    clock += SESSION_PROOF_THROTTLE.lockMs + 1;
    expect(await change(here)).toMatchObject({ ok: true });
  });

  it("volver a identificarse y cambiar la contraseña comparten un solo contador de diez", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    expect(SESSION_PROOF_THROTTLE.maxFailures).toBe(10);
    const wrong = { ok: false, reason: "wrong_password" };
    // Seis y cuatro: diez entre las dos.
    for (let i = 0; i < 6; i += 1) {
      expect(await identify(here, `${WRONG}-i${i}`)).toEqual(wrong);
    }
    for (let i = 0; i < 4; i += 1) {
      expect(await change(here, { currentPassword: `${WRONG}-c${i}` })).toEqual(wrong);
    }
    // Las dos quedan frenadas, aunque traigan la buena.
    expect(await identify(here)).toMatchObject({ ok: false, reason: "too_many_attempts" });
    expect(await change(here)).toMatchObject({ ok: false, reason: "too_many_attempts" });
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });
    // La fila es una sola: la de esta sesión.
    const rows = await db.select().from(authThrottle);
    expect(rows.map((r) => [r.key, r.failures])).toEqual([[sessionProofKey(here.sessionId), 10]]);
  });

  it("la clave es el número de la sesión: estrenar token no reinicia la cuenta", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures - 1; i += 1) {
      await identify(here, `${WRONG}-${i}`);
    }
    // La sesión estrena token sin probar la contraseña (como al volver del proveedor).
    const token = await markIdentified(db, { ...here, ageSeconds: 0 });
    if (token === null) throw new Error("the session was not marked");
    expect(await service.getSession(here.cookies)).toBeNull();
    // El décimo fallo, ya con el token nuevo, cuenta en la misma clave y bloquea el siguiente.
    const now = { ...here, sessionToken: token };
    expect(await identify(now, WRONG)).toEqual({ ok: false, reason: "wrong_password" });
    expect(await identify(now)).toMatchObject({ ok: false, reason: "too_many_attempts" });
  });

  it("la salida del dueño: diez fallos provocados en la entrada no le impiden identificarse, ver y cerrar", async () => {
    const person = await newPerson();
    const owner = await browser(person.email);
    const stolen = await browser(person.email);
    // Cualquiera, sin sesión, provoca diez fallos con el correo de la persona en la entrada.
    for (let i = 0; i < EMAIL_THROTTLE.maxFailures; i += 1) {
      expect(await signIn(person.email, `${WRONG}-${i}`)).toMatchObject({ ok: false });
    }
    expect(await signIn(person.email, PASSWORD)).toMatchObject({
      ok: false,
      reason: "too_many_attempts",
    });
    // La dueña, con su sesión, se identifica con la buena, ve sus sesiones y cierra la otra.
    expect(await identify(owner)).toEqual({ ok: true });
    const now = withCookies(owner, lastIssued());
    const listed = await listOf(now);
    expect(listed.ok && listed.sessions.map((s) => s.id).sort()).toEqual(
      [owner.sessionId, stolen.sessionId].sort(),
    );
    expect(await close(now, { only: stolen.sessionId })).toEqual({ ok: true, closed: 1 });
    expect(await service.getSession(stolen.cookies)).toBeNull();
    // Y también puede cambiar la contraseña.
    expect(await change(now)).toMatchObject({ ok: true });
    // La entrada sigue frenada: esto no le borra los fallos al correo.
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({
      reason: "too_many_attempts",
    });
  });

  it("los fallos aquí no bloquean la entrada ni le cargan nada al correo", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures; i += 1) {
      await identify(here, `${WRONG}-i${i}`);
      await change(here, { currentPassword: `${WRONG}-c${i}` });
    }
    expect(
      await db
        .select()
        .from(authThrottle)
        .where(eq(authThrottle.key, emailKey(person.email))),
    ).toEqual([]);
    expect(await signIn(person.email, PASSWORD)).toMatchObject({ ok: true });
  });

  it("una copia de la cookie gasta el contador de esa sesión; la dueña sale, vuelve a entrar y tiene uno nuevo", async () => {
    const person = await newPerson();
    const owner = await browser(person.email);
    // La copia es la misma sesión: el mismo número y el mismo contador.
    const copy = { ...owner, cookies: new Headers(owner.cookies) };
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures; i += 1) {
      expect(await identify(copy, `${WRONG}-${i}`)).toEqual({
        ok: false,
        reason: "wrong_password",
      });
    }
    expect(await identify(owner)).toMatchObject({ ok: false, reason: "too_many_attempts" });
    expect(await change(owner)).toMatchObject({ ok: false, reason: "too_many_attempts" });

    // La salida: salir cierra la sesión, y con ella la copia.
    await service.signOut(owner.cookies);
    expect(await service.getSession(copy.cookies)).toBeNull();
    // Esos fallos no tocaron la entrada: vuelve a entrar con su contraseña.
    const again = await browser(person.email);
    expect(again.sessionId).not.toBe(owner.sessionId);
    // La sesión nueva tiene su propio contador: se identifica, ve y cierra.
    expect(await identify(again)).toEqual({ ok: true });
    expect(await listOf(withCookies(again, lastIssued()))).toMatchObject({ ok: true });
  });

  it("diez fallos desde una sesión no bloquean a otra de la misma persona", async () => {
    const person = await newPerson();
    // Quien copió una sesión vieja gasta su contador probando contraseñas.
    const stolen = await browser(person.email);
    const owner = await browser(person.email);
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures; i += 1) {
      await identify(stolen, `${WRONG}-${i}`);
    }
    expect(await identify(stolen)).toMatchObject({ reason: "too_many_attempts" });
    // La dueña, en su sesión, no está bloqueada.
    expect(await identify(owner)).toEqual({ ok: true });
    expect(await close(withCookies(owner, lastIssued()), { only: stolen.sessionId })).toEqual({
      ok: true,
      closed: 1,
    });
  });

  it("una ráfaga de intentos lanzados a la vez no pasa del máximo", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const burst = await Promise.all(
      Array.from({ length: SESSION_PROOF_THROTTLE.maxFailures + 6 }, (_, i) =>
        i % 2 === 0
          ? identify(here, `${WRONG}-${i}`)
          : change(here, { currentPassword: `${WRONG}-${i}` }),
      ),
    );
    const tried = burst.filter((r) => !r.ok && r.reason === "wrong_password");
    const blocked = burst.filter((r) => !r.ok && r.reason === "too_many_attempts");
    expect(tried).toHaveLength(SESSION_PROOF_THROTTLE.maxFailures);
    expect(blocked).toHaveLength(6);
    expect(await identify(here)).toMatchObject({ ok: false, reason: "too_many_attempts" });
  });

  it("acertar borra la cuenta de la sesión", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures - 1; i += 1) {
      await identify(here, `${WRONG}-${i}`);
    }
    expect(await identify(here)).toEqual({ ok: true });
    expect(
      await db
        .select()
        .from(authThrottle)
        .where(eq(authThrottle.key, sessionProofKey(here.sessionId))),
    ).toEqual([]);
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures - 1; i += 1) {
      expect(await change(here, { currentPassword: `${WRONG}-b${i}` })).toEqual({
        ok: false,
        reason: "wrong_password",
      });
    }
  });

  it("con dirección de origen tampoco cuenta en la dirección: no la gasta nadie que la comparta", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const address = "198.51.100.23";
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures; i += 1) {
      await change(here, { currentPassword: `${WRONG}-${i}`, address });
    }
    expect(
      await db
        .select()
        .from(authThrottle)
        .where(eq(authThrottle.key, addressKey(address))),
    ).toEqual([]);
  });
});

describe("ver las sesiones abiertas", { timeout: 30_000 }, () => {
  it("lista solo las vigentes de la persona, la actual primero, sin el token", async () => {
    const person = await newPerson();
    const stranger = await newPerson();
    const first = await browser(person.email);
    const here = await browser(person.email);
    await browser(stranger.email);
    await db.insert(session).values({
      userId: person.id,
      token: `vencida-${person.id}`,
      expiresAt: new Date(Date.now() - 60_000),
    });
    await identifiedAgo(here.sessionId, 0);

    const listed = await listOf(here);
    if (!listed.ok) throw new Error("not identified");
    const { sessions } = listed;
    expect(sessions.map((s) => [s.id, s.current])).toEqual([
      [here.sessionId, true],
      [first.sessionId, false],
    ]);
    for (const s of sessions) {
      expect(Object.keys(s).sort()).toEqual(
        ["current", "expiresAt", "id", "ipAddress", "renewedAt", "startedAt", "userAgent"].sort(),
      );
    }
    const tokens = await db
      .select({ token: session.token })
      .from(session)
      .where(eq(session.userId, person.id));
    const shown = JSON.stringify(sessions);
    for (const { token } of tokens) expect(shown).not.toContain(token);
  });

  it("entrar no cuenta: con la contraseña o sin ella, la sesión nueva no ve nada", async () => {
    const person = await newPerson();
    // Con la contraseña, recién.
    const byPassword = await browser(person.email);
    expect(await listOf(byPassword)).toEqual({ ok: false, reason: "identify_first" });
    // Sin ella (`startSession`: la invitación, el primer arranque o la vuelta del proveedor).
    const started = await service.startSession(person.id, new Headers());
    const startedCookies = cookiesFrom(started);
    const byStart = await service.getSession(startedCookies);
    if (!byStart) throw new Error("no session after startSession");
    expect(
      await listOf({
        userId: person.id,
        sessionId: byStart.session.id,
        sessionToken: tokenOf(startedCookies),
      }),
    ).toEqual({
      ok: false,
      reason: "identify_first",
    });
    // Ninguna nace marcada.
    const marks = await db
      .select({ identifiedAt: session.identifiedAt })
      .from(session)
      .where(eq(session.userId, person.id));
    expect(marks.map((m) => m.identifiedAt)).toEqual([null, null]);
  });

  it("la marca de otra sesión de la persona no sirve: ver lo decide la sesión que pide", async () => {
    const person = await newPerson();
    const other = await browser(person.email);
    const here = await browser(person.email);
    await identifiedAgo(other.sessionId, 0);
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });
    // Tampoco cierra: ni las demás ni la que sí está identificada.
    expect(await close(here)).toEqual({ ok: false, reason: "identify_first" });
    expect(await close(here, { only: other.sessionId })).toEqual({
      ok: false,
      reason: "identify_first",
    });
    expect(await service.getSession(other.cookies)).not.toBeNull();
    // Ni pasando el número de otra persona: la sesión tiene que ser de quien pide.
    const stranger = await newPerson();
    const theirs = await browser(stranger.email);
    await identifiedAgo(theirs.sessionId, 0);
    expect(
      await listOf({
        userId: person.id,
        sessionId: theirs.sessionId,
        sessionToken: theirs.sessionToken,
      }),
    ).toEqual({ ok: false, reason: "identify_first" });
  });

  it("pasado el plazo deja de verse; lo mide la base, no el reloj de la app", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    await identifiedAgo(here.sessionId, REAUTH_WINDOW_MS - MINUTE);
    expect(await listOf(here)).toMatchObject({ ok: true });
    await identifiedAgo(here.sessionId, REAUTH_WINDOW_MS + MINUTE);
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });
    // Aunque esta instancia crea que es una hora antes, o una hora después, decide la base.
    for (const shift of [-60 * MINUTE, 60 * MINUTE]) {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.now() + shift);
        expect(await listOf(here, new Date())).toEqual({ ok: false, reason: "identify_first" });
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it("el número que nombra una sesión no sirve para entrar, ni firmado con la llave", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const name = sessionCookieName(false);
    const signed = async (value: string) =>
      encodeURIComponent(`${value}.${await makeSignature(value, CONFIG.AUTH_SECRET)}`);
    const [row] = await db
      .select({ token: session.token })
      .from(session)
      .where(eq(session.id, here.sessionId));
    if (!row) throw new Error("session row missing");

    // La forma de la cookie es la buena: con el token, firmado igual, la sesión abre.
    const withToken = new Headers({ cookie: `${name}=${await signed(row.token)}` });
    expect((await service.getSession(withToken))?.session.id).toBe(here.sessionId);
    // Con el número de la lista, firmado o no, no abre nada.
    for (const value of [here.sessionId, await signed(here.sessionId)]) {
      expect(await service.getSession(new Headers({ cookie: `${name}=${value}` }))).toBeNull();
    }
  });
});

describe("cerrar sesiones propias", { timeout: 30_000 }, () => {
  it("cerrar una desde la lista la deja inválida en su petición siguiente", async () => {
    const person = await newPerson();
    const workspaceId = await insertWorkspace(db, `sesiones-${person.id}`, CURRENCY);
    await addMember(db, workspaceId, person.id, "editor");
    const here = await browser(person.email);
    const laptop = await browser(person.email);
    const phone = await browser(person.email);
    await identifiedAgo(here.sessionId, 0);

    const result = await close(here, { only: laptop.sessionId });
    expect(result).toEqual({ ok: true, closed: 1 });
    expect(await service.getSession(laptop.cookies)).toBeNull();
    expect(await service.getSession(here.cookies)).not.toBeNull();
    expect(await service.getSession(phone.cookies)).not.toBeNull();

    const rows = (await auditOf(workspaceId)).filter((r) => r.action === "account.sessions_closed");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: person.id,
      entityId: person.id,
      after: { email: person.email, sessionsClosed: 1 },
    });
    expect(JSON.stringify(rows)).not.toContain(laptop.sessionId);
  });

  it("cerrar las demás deja solo la de quien pide", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const others = [await browser(person.email), await browser(person.email)];
    await identifiedAgo(here.sessionId, 0);
    expect(await close(here)).toEqual({ ok: true, closed: 2 });
    for (const other of others) expect(await service.getSession(other.cookies)).toBeNull();
    expect(await sessionIdsOf(person.id)).toEqual([here.sessionId]);
  });

  it("no cierra la propia, ni la de otra persona, ni algo que no es una sesión", async () => {
    const person = await newPerson();
    const stranger = await newPerson();
    const here = await browser(person.email);
    const theirs = await browser(stranger.email);
    await identifiedAgo(here.sessionId, 0);
    for (const only of [here.sessionId, theirs.sessionId, "no-es-un-numero", ""]) {
      expect(await close(here, { only })).toEqual({ ok: true, closed: 0 });
    }
    expect(await service.getSession(here.cookies)).not.toBeNull();
    expect(await service.getSession(theirs.cookies)).not.toBeNull();
  });

  it("una sesión ya cerrada no cierra nada", async () => {
    const person = await newPerson();
    const gone = await browser(person.email);
    const here = await browser(person.email);
    await identifiedAgo(gone.sessionId, 0);
    await db.delete(session).where(eq(session.id, gone.sessionId));
    expect(await close(gone)).toEqual({ ok: false, reason: "session_closed" });
    expect(await service.getSession(here.cookies)).not.toBeNull();
  });

  it("dos sesiones que se cierran una a la otra a la vez: queda una, sin trabarse", async () => {
    for (let round = 0; round < 5; round += 1) {
      const person = await newPerson();
      const a = await browser(person.email);
      const b = await browser(person.email);
      const c = await browser(person.email);
      await identifiedAgo(a.sessionId, 0);
      await identifiedAgo(b.sessionId, 0);
      const results = await Promise.all([close(a), close(b)]);
      // Van en fila: la primera cierra las demás y la segunda ya no tiene sesión.
      expect(results.filter((r) => r.ok)).toEqual([{ ok: true, closed: 2 }]);
      expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: "session_closed" }]);
      const left = await sessionIdsOf(person.id);
      expect(left).toHaveLength(1);
      expect([a.sessionId, b.sessionId]).toContain(left[0]);
      expect(await service.getSession(c.cookies)).toBeNull();
    }
  });
});

describe("ver y cerrar sesiones pide volver a identificarse (SA-15, ADR 0117)", {
  timeout: 30_000,
}, () => {
  it("una sesión robada no ve ni cierra nada; la dueña se identifica y la cierra a ella", async () => {
    const person = await newPerson();
    const workspaceId = await insertWorkspace(db, `robada-${person.id}`, CURRENCY);
    await addMember(db, workspaceId, person.id, "editor");
    // Quien copió la cookie tiene la sesión, pero no sabe la contraseña.
    const stolen = await browser(person.email);
    const owner = await browser(person.email);
    expect(await listOf(stolen)).toEqual({ ok: false, reason: "identify_first" });
    for (const only of [undefined, owner.sessionId]) {
      expect(await close(stolen, only === undefined ? {} : { only })).toEqual({
        ok: false,
        reason: "identify_first",
      });
    }
    for (const typed of ["", WRONG]) {
      expect(await identify(stolen, typed)).toEqual({ ok: false, reason: "wrong_password" });
    }
    expect(await service.getSession(owner.cookies)).not.toBeNull();
    expect(await sessionIdsOf(person.id)).toHaveLength(2);

    // La dueña, que sí la sabe, se identifica, cierra la robada y cambia la contraseña.
    expect(await identify(owner)).toEqual({ ok: true });
    const ownerNow = withCookies(owner, lastIssued());
    expect(await close(ownerNow, { only: stolen.sessionId })).toEqual({ ok: true, closed: 1 });
    expect(await service.getSession(stolen.cookies)).toBeNull();
    expect(await change(ownerNow)).toMatchObject({ ok: true, sessionsClosed: 0 });
    expect(await service.getSession(lastIssued())).not.toBeNull();

    // Ni la contraseña, ni la que se probó, ni la huella, ni un token quedan escritos.
    const written = JSON.stringify(await auditOf(workspaceId)) + logLines.join("\n");
    for (const secret of [
      PASSWORD,
      WRONG,
      await storedHash(person.id),
      stolen.sessionId,
      tokenOf(owner.cookies),
      tokenOf(ownerNow.cookies),
    ]) {
      expect(written).not.toContain(secret);
    }
  });

  it("quien vuelve a identificarse con la contraseña estrena token: la cookie de antes no abre nada", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const other = await browser(person.email);
    const before = tokenOf(here.cookies);
    // Alguien copió la cookie de esta sesión antes de que su dueña se identificara.
    const copied = new Headers(here.cookies);

    expect(await identify(here)).toEqual({ ok: true });
    const fresh = lastIssued();
    expect(tokenOf(fresh)).not.toBe(before);
    expect((await service.getSession(fresh))?.session.id).toBe(here.sessionId);
    expect(await service.getSession(copied)).toBeNull();
    // La copia ya no llega a ninguna sesión desde la que ver o cerrar. Tampoco una petición suya que
    // hubiera leído la sesión antes del estreno (`here` lleva el token de antes): no ve ni cierra.
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });
    expect(await close(here, { only: other.sessionId })).toEqual({
      ok: false,
      reason: "session_closed",
    });
    expect(await service.getSession(other.cookies)).not.toBeNull();
    // La dueña, con la cookie nueva, sí.
    const now = withCookies(here, fresh);
    expect(await listOf(now)).toMatchObject({ ok: true });
    expect(await close(now, { only: other.sessionId })).toEqual({ ok: true, closed: 1 });
    // La hora de apertura no cambió: la vida máxima sigue contando desde que se entró.
    const [row] = await db
      .select({ createdAt: session.createdAt, identifiedAt: session.identifiedAt })
      .from(session)
      .where(eq(session.id, here.sessionId));
    if (!row?.identifiedAt) throw new Error("the session was not marked");
    expect(row.createdAt <= row.identifiedAt).toBe(true);
  });

  it("la marca la pone la base con su hora, aunque el reloj de la app esté corrido", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    // Esta instancia cree que es otro día: ni la marca ni el plazo salen de su reloj.
    clock = START - 24 * 60 * MINUTE;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() - 3 * 60 * MINUTE);
      expect(await identify(here)).toEqual({ ok: true });
    } finally {
      vi.useRealTimers();
    }
    const [row] = await db
      .select({
        since: sql<number>`extract(epoch from now() - ${session.identifiedAt})::float8`,
      })
      .from(session)
      .where(eq(session.id, here.sessionId));
    expect(row?.since).toBeGreaterThanOrEqual(0);
    expect(row?.since).toBeLessThan(MINUTE / 1000);
    expect(await listOf(withCookies(here, lastIssued()))).toMatchObject({ ok: true });
  });

  it("pasado el plazo, cerrar no cierra nada: hay que volver a identificarse", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const other = await browser(person.email);
    await identifiedAgo(here.sessionId, REAUTH_WINDOW_MS + MINUTE);
    expect(await close(here)).toEqual({ ok: false, reason: "identify_first" });
    expect(await service.getSession(other.cookies)).not.toBeNull();
    // No había contraseña que probar: no se gastó ningún intento.
    expect(await db.select().from(authThrottle)).toEqual([]);
    await identifiedAgo(here.sessionId, REAUTH_WINDOW_MS - MINUTE);
    expect(await close(here)).toEqual({ ok: true, closed: 1 });
  });

  it("el plazo es de diez minutos justos: un poco antes ve y cierra, un poco después no", async () => {
    expect(REAUTH_WINDOW_MS).toBe(10 * MINUTE);
    const person = await newPerson();
    const here = await browser(person.email);
    const other = await browser(person.email);
    // Cinco segundos después del plazo: lo que tarde la prueba solo lo aleja más.
    await identifiedAgo(here.sessionId, REAUTH_WINDOW_MS + 5_000);
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });
    expect(await close(here)).toEqual({ ok: false, reason: "identify_first" });
    expect(await service.getSession(other.cookies)).not.toBeNull();

    // Cinco segundos antes del plazo. Un rechazo vale como falla solo si la base, medida después de
    // mirar, dice que el plazo seguía sin vencer. Si la máquina tardó tanto que venció, se repite:
    // la prueba no depende de cuánto tarde.
    const beforeTheDeadline = async <T extends { ok: boolean }>(look: () => Promise<T>) => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await identifiedAgo(here.sessionId, REAUTH_WINDOW_MS - 5_000);
        const seen = await look();
        const [row] = await db
          .select({
            since: sql<number>`extract(epoch from clock_timestamp() - ${session.identifiedAt})::float8`,
          })
          .from(session)
          .where(eq(session.id, here.sessionId));
        if (seen.ok || (row?.since ?? 0) < REAUTH_WINDOW_MS / 1000) return seen;
      }
      throw new Error("the database never got to look before the deadline");
    };
    expect(await beforeTheDeadline(() => listOf(here))).toMatchObject({ ok: true });
    expect(await beforeTheDeadline(() => close(here))).toEqual({ ok: true, closed: 1 });
  });

  it("lo que el cierre espera por un candado cuenta para el plazo: si vence esperando, no cierra", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const other = await browser(person.email);
    // A la marca le queda un segundo y medio cuando el cierre empieza...
    await identifiedAgo(here.sessionId, REAUTH_WINDOW_MS - 1_500);
    const holder = await holdSessionRow(other.sessionId);
    const closing = close(here);
    await someoneWaitsForALock();
    // ...y el cierre sigue esperando una fila que otro retiene cuando el plazo ya pasó.
    await expect
      .poll(async () => (await listOf(here)).ok, { timeout: 10_000, interval: 250 })
      .toBe(false);
    holder.release();
    await holder.done;
    expect(await closing).toEqual({ ok: false, reason: "identify_first" });
    expect(await service.getSession(other.cookies)).not.toBeNull();
  });

  it("una petición en curso con la cookie de antes no ve ni cierra cuando la dueña se identifica", async () => {
    const person = await newPerson();
    const owner = await browser(person.email);
    const other = await browser(person.email);
    // Quien copió la cookie manda una petición, y la petición ya leyó su sesión: todavía vale.
    const copied = new Headers(owner.cookies);
    const read = await service.readSession(copied);
    if (!read) throw new Error("the copied cookie should still open the session");
    const inFlight: Who = {
      userId: read.current.user.id,
      sessionId: read.current.session.id,
      sessionToken: read.token,
    };
    expect(inFlight.sessionId).toBe(owner.sessionId);
    // Otra cosa retiene un instante la fila de la sesión. La dueña se identifica y, detrás de
    // ella, la petición de la copia pide cerrar las demás sesiones: las dos esperan esa fila.
    const holder = await holdSessionRow(owner.sessionId);
    const identifying = identify(owner);
    await waitingForALock(1);
    const closing = close(inFlight);
    await waitingForALock(2);
    holder.release();
    await holder.done;
    expect(await identifying).toEqual({ ok: true });
    // La marca y el token nuevo ya están puestos sobre ese mismo número de sesión, pero la petición
    // llegó con el token de antes: no cierra nada y no ve nada. La base entrega la fila en el orden
    // en que se pidió, y entonces el cierre encuentra que su token ya no es el de la sesión
    // (`session_closed`). Si alguna vez se la diera primero al cierre, la sesión todavía no estaría
    // marcada (`identify_first`). En los dos casos no cierra, que es lo que se exige.
    const refused = await closing;
    expect(refused.ok).toBe(false);
    expect(["session_closed", "identify_first"]).toContain(refused.ok ? "" : refused.reason);
    expect(await close(inFlight)).toEqual({ ok: false, reason: "session_closed" });
    expect(await listOf(inFlight)).toEqual({ ok: false, reason: "identify_first" });
    expect(await service.getSession(other.cookies)).not.toBeNull();
    expect(await sessionIdsOf(person.id)).toHaveLength(2);
    expect(await service.getSession(copied)).toBeNull();
    // La dueña, con la cookie que le dejó identificarse, ve y cierra.
    const now = withCookies(owner, lastIssued());
    expect(await listOf(now)).toMatchObject({ ok: true });
    expect(await close(now)).toEqual({ ok: true, closed: 1 });
  });

  it("dos identificaciones a la vez desde la misma cookie: marca una sola, y su cookie es la que vale", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    // Las dos ya comprobaron la contraseña y van a marcar: esperan la fila, que otro retiene.
    const holder = await holdSessionRow(here.sessionId);
    const both = [identify(here), identify(here)];
    await waitingForALock(2);
    holder.release();
    await holder.done;
    const results = await Promise.all(both);
    expect(results.filter((r) => r.ok)).toEqual([{ ok: true }]);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: "session_closed" }]);
    // Una sola cookie emitida, y es la de la sesión: ninguna quedó con un token que ya no vale.
    expect(issued).toHaveLength(1);
    const fresh = lastIssued();
    expect((await service.getSession(fresh))?.session.id).toBe(here.sessionId);
    expect(logLines.join("\n")).not.toContain("auth.rotated_session_cookie_failed");

    // Una identificación que llega después con la cookie de antes tampoco vuelve a estrenar token:
    // la cookie nueva de la dueña sigue valiendo.
    expect(await identify(here)).toEqual({ ok: false, reason: "session_closed" });
    expect(issued).toHaveLength(1);
    expect((await service.getSession(fresh))?.session.id).toBe(here.sessionId);
    expect(await listOf(withCookies(here, fresh))).toMatchObject({ ok: true });
  });

  it("si la sesión se cerró antes de marcarla, no marca nada", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    await db.delete(session).where(eq(session.id, here.sessionId));
    expect(await identify(here)).toEqual({ ok: false, reason: "session_closed" });
    expect(issued).toEqual([]);
    // Y una sesión de otra persona no se marca con el número de quien pide.
    const stranger = await newPerson();
    const theirs = await browser(stranger.email);
    expect(
      await markIdentified(db, {
        userId: person.id,
        sessionId: theirs.sessionId,
        sessionToken: theirs.sessionToken,
        ageSeconds: 0,
      }),
    ).toBeNull();
    expect(await service.getSession(theirs.cookies)).not.toBeNull();
  });

  it("si no se puede poner la cookie nueva, la marca queda y la cookie de antes tampoco entra", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    const failing = async (): Promise<void> => {
      throw new Error("the response is already gone");
    };
    expect(
      await reidentifyWithPassword(
        { ...deps(), issueSessionCookie: failing },
        {
          userId: here.userId,
          sessionId: here.sessionId,
          sessionToken: here.sessionToken,
          currentPassword: PASSWORD,
        },
      ),
    ).toEqual({ ok: true });
    expect(await service.getSession(here.cookies)).toBeNull();
    const failure = logLines.find((line) => line.includes("auth.rotated_session_cookie_failed"));
    expect(failure).toContain(person.id);
    expect(logLines.join("\n")).not.toContain(tokenOf(here.cookies));
  });

  it("sin contraseña aquí, no hay contraseña que probar: se identifica con el proveedor", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    await makeProviderOnly(person.id);
    expect(await identify(here, PASSWORD)).toEqual({ ok: false, reason: "no_password" });
    expect(await db.select().from(authThrottle)).toEqual([]);
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });
    expect(await identificationOptions(db, person.id, true)).toEqual({
      password: false,
      provider: true,
    });
    // Quien tiene contraseña y además una identidad del proveedor tiene los dos caminos; sin el
    // proveedor configurado en la instalación, solo la contraseña.
    const both = await newPerson();
    await db.insert(account).values({
      userId: both.id,
      providerId: TEST_PROVIDER_ID,
      accountId: `sub-${both.id}`,
    });
    expect(await identificationOptions(db, both.id, true)).toEqual({
      password: true,
      provider: true,
    });
    expect(await identificationOptions(db, both.id, false)).toEqual({
      password: true,
      provider: false,
    });
  });
});

describe("lo que no se toca", () => {
  it("la cuenta de otra persona sigue igual", async () => {
    const person = await newPerson();
    const stranger = await newPerson();
    const here = await browser(person.email);
    const theirs = await browser(stranger.email);
    const theirHash = await storedHash(stranger.id);
    expect(await change(here)).toMatchObject({ ok: true });
    const now = withCookies(here, lastIssued());
    expect(await identify(now, NEW_PASSWORD)).toEqual({ ok: true });
    expect(await close(withCookies(now, lastIssued()))).toEqual({ ok: true, closed: 0 });
    expect(await storedHash(stranger.id)).toBe(theirHash);
    expect(await service.getSession(theirs.cookies)).not.toBeNull();
    const [row] = await db.select({ id: user.id }).from(user).where(eq(user.id, stranger.id));
    expect(row?.id).toBe(stranger.id);
  });
});
