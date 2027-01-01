/**
 * Tests against a real database and with the app's cost (ADR 0096). They show the task's condition,
 * one point per block:
 *
 * 1. Creating (first start and invitation), changing (account screen) and resetting (link,
 *    also that of the console command) reject a common password and one built with the
 *    email or the name, without touching anything.
 * 2. The new hash uses the OWASP cost and keeps its parameters.
 * 3. A hash with the previous parameters (N = 16384, r = 16, p = 1) is redone on signing in;
 *    whoever does not
 *    sign in keeps theirs and signs in all the same. And the rehash does not beat anything that happens at once.
 * 4. Each place of the app that transforms or writes a password ran here, with the app's
 *    cost (ADR 0207). The places come from the code (`testing/password-writers.ts`): a new one
 *    goes red until its case is added to block 2.
 *
 * The people, emails and passwords are made up.
 */
import { createLogger, isAppError } from "@mixto/core";
import { account, authThrottle, type Database, session, user } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, eq, sql } from "drizzle-orm";
import { PgDatabase } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { changeOwnPassword, createOwnPassword, markIdentified } from "./account";
import { type AuthConfig, createAuth } from "./auth";
import type * as PasswordHash from "./password-hash";
import { hashPassword, needsRehash, verifyPassword } from "./password-hash";
import {
  completePasswordReset,
  createResetLinkAsOperator,
  findPasswordReset,
} from "./password-reset";
import { type AuthService, createAuthService, type WithHeaders } from "./service";
import {
  appCallerIn,
  hashCallSites,
  passwordWriteSites,
  type Site,
} from "./testing/password-writers";
import { CREDENTIAL_PROVIDER, createUserWithPassword } from "./users";

/**
 * From which place of the app a password was transformed and written in this file (block 4). It is
 * observed without replacing: the `hashPassword` that runs is the app's, with its cost.
 */
const reached = vi.hoisted(() => ({ hash: new Set<string>(), write: new Set<string>() }));
vi.mock("./password-hash", async (importOriginal) => {
  const real = await importOriginal<typeof PasswordHash>();
  const writers = await import("./testing/password-writers");
  return {
    ...real,
    hashPassword: (...args: Parameters<typeof real.hashPassword>) => {
      const site = writers.appCallerIn(new Error().stack ?? "");
      if (site) reached.hash.add(site);
      return real.hashPassword(...args);
    },
  };
});

/** Notes from where `update(account)` or `insert(account)` is called, and returns how to undo it. */
function observeAccountWrites(verb: "update" | "insert"): () => void {
  const proto: object = PgDatabase.prototype;
  const original: unknown = Reflect.get(proto, verb);
  if (typeof original !== "function") throw new Error(`PgDatabase has no ${verb}`);
  Reflect.set(proto, verb, function (this: unknown, table: unknown) {
    if (table === account) {
      const site = appCallerIn(new Error().stack ?? "");
      if (site) reached.write.add(site);
    }
    return original.call(this, table);
  });
  return () => Reflect.set(proto, verb, original);
}
const stopObserving = [observeAccountWrites("update"), observeAccountWrites("insert")];

const CONFIG: AuthConfig = {
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "h".repeat(40),
  CLIENT_IP_HEADER: undefined,
  TRUSTED_PROXIES: [],
};

/** Generated on 21-Nov-2026 with `better-auth/crypto` 1.7.25, the previous format. */
const LEGACY = {
  password: "clave de antes, de 2026",
  hash: "bb90d94a27afc347d2b70c37336b43bd:63877dbb78b65caf76fa6211c815825d02f0c18ec7499ce327493dda564a2bc42deeeb8b149c671d42a00a1ce20cd2b0f1bb109f803170789eac51bc05fd78e7",
};
const LEGACY_UNICODE = {
  password: "Ｃｌａｖｅ ﬁjada añeja",
  hash: "6e4c1a3378f3df28e12d367ab0cc4548:4a8b235c4f18ea6ef764d3240f7c09d7b1b8643401683d651c0ccb7952037d1a00f41b97b53a6d4097e07f816186df11864a07a19e8077d2c696f8e753ca0eec",
};
const NEW_PASSWORD = "una frase nueva para la cuenta 5";
const COMMON = "Password123456!";
const CURRENT_FORMAT = /^\$scrypt\$ln=17,r=8,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;

let t: TestDatabase;
let db: Database;
let service: AuthService;
const logLines: string[] = [];
const logger = createLogger({ level: "debug", sink: (line) => logLines.push(line) });
/**
 * These tests look at what is saved, not the cookie the session that changes the password debuts.
 */
const ignoreCookie = async (): Promise<void> => {};

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  service = createAuthService(createAuth({ db, config: CONFIG, logger }), db, logger);
});
afterAll(async () => {
  for (const stop of stopObserving) stop();
  await t.drop();
});
beforeEach(() => {
  logLines.length = 0;
});

let counter = 0;
async function newPerson(password = LEGACY.password) {
  counter += 1;
  return createUserWithPassword(db, {
    email: `socia${counter}@huerta.example`,
    name: `Socia Número ${counter}`,
    password,
  });
}

const credentialOf = (userId: string) =>
  and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER));

async function stored(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ password: account.password })
    .from(account)
    .where(credentialOf(userId));
  return row?.password ?? null;
}

/** Leaves saved what the previous version would have left. */
async function storeLegacy(userId: string, hash = LEGACY.hash): Promise<void> {
  await db.update(account).set({ password: hash }).where(credentialOf(userId));
}

const signIn = async (email: string, password: string) =>
  (await service.signIn({ email, password }, new Headers())).result;

function cookiesFrom(response: WithHeaders<unknown>): Headers {
  const pairs = response.responseHeaders
    .getSetCookie()
    .map((line) => line.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="));
  return new Headers(pairs.length > 0 ? { cookie: pairs.join("; ") } : {});
}

async function browser(email: string, password: string) {
  const signedIn = await service.signIn({ email, password }, new Headers());
  expect(signedIn.result).toMatchObject({ ok: true });
  const cookies = cookiesFrom(signedIn);
  const current = await service.getSession(cookies);
  if (!current) throw new Error("no session after sign-in");
  return { cookies, sessionId: current.session.id };
}

const sessionsOf = async (userId: string) =>
  (await db.select({ id: session.id }).from(session).where(eq(session.userId, userId))).length;

/** The reason of a `validation_failed` of the password, or whatever happened. */
async function problemOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return "aceptada";
  } catch (error) {
    if (isAppError(error) && error.code === "validation_failed") return error.details.problem;
    throw error;
  }
}

/** Waits until some query of this database is left waiting for a lock. */
async function someoneWaitsForALock() {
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
      { timeout: 20_000 },
    )
    .toBeGreaterThanOrEqual(1);
}

/**
 * Holds the account row of someone in a transaction, with whatever lock is said, until released.
 * `then` runs inside, after taking it and before releasing it.
 */
async function holdAccount(
  userId: string,
  mode: "update" | "share",
  then: (tx: Parameters<Parameters<Database["transaction"]>[0]>[0]) => Promise<void>,
) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached = () => {};
  const locked = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const done = db.transaction(async (tx) => {
    await tx.select({ id: account.id }).from(account).where(credentialOf(userId)).for(mode);
    reached();
    await held;
    await then(tx);
  });
  await locked;
  return { release, done };
}

describe("1. se rechazan las comunes y las que se arman con el contexto", {
  timeout: 30_000,
}, () => {
  it("al crear la cuenta (primer arranque e invitación): no queda ninguna persona", async () => {
    const email = "nadia.quiroga@huerta.example";
    const input = { email, name: "Nadia Quiroga" };
    expect(await problemOf(() => createUserWithPassword(db, { ...input, password: COMMON }))).toBe(
      "common",
    );
    expect(
      await problemOf(() => createUserWithPassword(db, { ...input, password: "mixto12345678" })),
    ).toBe("context");
    expect(
      await problemOf(() => createUserWithPassword(db, { ...input, password: "NadiaQuiroga2026" })),
    ).toBe("context");
    expect(await db.select().from(user).where(eq(user.email, email))).toEqual([]);
  });

  it("al cambiarla en la cuenta: no cambia nada ni gasta un intento", async () => {
    const person = await newPerson();
    const here = await browser(person.email, LEGACY.password);
    const before = await stored(person.id);
    const change = (newPassword: string) =>
      changeOwnPassword(
        { db, logger, issueSessionCookie: ignoreCookie },
        {
          userId: person.id,
          sessionId: here.sessionId,
          currentPassword: LEGACY.password,
          newPassword,
          address: null,
        },
      );
    expect(await problemOf(() => change(COMMON))).toBe("common");
    expect(await problemOf(() => change(`socia${counter}-${counter}-qwerty`))).toBe("context");
    expect(await stored(person.id)).toBe(before);
    expect(await db.select().from(authThrottle)).toEqual([]);
  });

  it("al restablecerla con un enlace (el del comando de consola): el enlace sigue sirviendo", async () => {
    const person = await newPerson();
    const link = await createResetLinkAsOperator(db, { email: person.email });
    if (!link) throw new Error("no reset link");
    const before = await stored(person.id);
    expect(
      await problemOf(() => completePasswordReset(db, { token: link.token, password: COMMON })),
    ).toBe("common");
    expect(
      await problemOf(() =>
        completePasswordReset(db, { token: link.token, password: `${person.email}!!` }),
      ),
    ).toBe("context");
    expect(await stored(person.id)).toBe(before);
    expect(await findPasswordReset(db, link.token)).toEqual({ email: person.email });
  });
});

describe("2. el hash nuevo usa el costo de OWASP y guarda sus parámetros", {
  timeout: 30_000,
}, () => {
  it("al crear, al cambiar y al restablecer", async () => {
    const person = await newPerson();
    const created = await stored(person.id);
    expect(created).toMatch(CURRENT_FORMAT);

    const here = await browser(person.email, LEGACY.password);
    const changed = await changeOwnPassword(
      { db, logger, issueSessionCookie: ignoreCookie },
      {
        userId: person.id,
        sessionId: here.sessionId,
        currentPassword: LEGACY.password,
        newPassword: NEW_PASSWORD,
        address: null,
      },
    );
    expect(changed).toMatchObject({ ok: true });
    const afterChange = await stored(person.id);
    expect(afterChange).toMatch(CURRENT_FORMAT);
    expect(afterChange).not.toBe(created);

    const link = await createResetLinkAsOperator(db, { email: person.email });
    if (!link) throw new Error("no reset link");
    await completePasswordReset(db, { token: link.token, password: "otra frase para el enlace 8" });
    expect(await stored(person.id)).toMatch(CURRENT_FORMAT);
    expect(await signIn(person.email, "otra frase para el enlace 8")).toMatchObject({ ok: true });
  });

  it("the one created by whoever signed in only with a provider (ADR 0383)", async () => {
    for (const place of ["empty", "missing"]) {
      const person = await newPerson();
      const here = await browser(person.email, LEGACY.password);
      if (place === "empty") {
        await db.update(account).set({ password: null }).where(credentialOf(person.id));
      } else {
        await db.delete(account).where(credentialOf(person.id));
      }
      const [row] = await db.select().from(session).where(eq(session.id, here.sessionId));
      const who = { userId: person.id, sessionId: here.sessionId };
      const marked = { ...who, sessionToken: row?.token ?? "", ageSeconds: 0 };
      const sessionToken = (await markIdentified(db, marked)) ?? "";
      const created = await createOwnPassword(
        { db, logger },
        {
          ...who,
          sessionToken,
          newPassword: NEW_PASSWORD,
          address: null,
        },
      );
      expect(created, place).toMatchObject({ ok: true });
      expect(await stored(person.id)).toMatch(CURRENT_FORMAT);
      expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });
    }
  });

  it("al restablecer la de una cuenta que entraba solo con el proveedor: la crea", async () => {
    counter += 1;
    const [person] = await db
      .insert(user)
      .values({
        email: `socia${counter}@huerta.example`,
        name: `Socia Número ${counter}`,
        emailVerified: true,
      })
      .returning({ id: user.id, email: user.email });
    if (!person) throw new Error("user insert returned no row");
    await db.insert(account).values({
      userId: person.id,
      providerId: "oidc:https://identidad.example.test",
      accountId: `sub-${person.id}`,
    });
    expect(await stored(person.id)).toBeNull();

    const link = await createResetLinkAsOperator(db, { email: person.email });
    if (!link) throw new Error("no reset link");
    await completePasswordReset(db, { token: link.token, password: "una primera frase propia 3" });
    expect(await stored(person.id)).toMatch(CURRENT_FORMAT);
    expect(await signIn(person.email, "una primera frase propia 3")).toMatchObject({ ok: true });
  });

  it("al entrar con un correo que no existe la librería transforma igual, para tardar lo mismo", async () => {
    // Saves nothing, but is a place that transforms: block 4 demands it goes through here.
    expect(await signIn("nadie@huerta.example", NEW_PASSWORD)).toEqual({
      ok: false,
      reason: "invalid_credentials",
    });
  });
});

describe("3. un hash viejo se rehace al entrar", { timeout: 30_000 }, () => {
  it("parte de un hash con N = 16384, r = 16, p = 1: entra, queda con el de hoy y entra otra vez", async () => {
    const person = await newPerson();
    await storeLegacy(person.id);
    expect(await signIn(person.email, LEGACY.password)).toEqual({ ok: true, userId: person.id });
    const upgraded = await stored(person.id);
    expect(upgraded).toMatch(CURRENT_FORMAT);
    expect(await verifyPassword(upgraded ?? "", LEGACY.password)).toBe(true);
    expect(logLines.some((line) => line.includes('"auth.password_rehashed"'))).toBe(true);
    // With today's there is nothing left to redo: signing in again does not touch it.
    expect(await signIn(person.email, LEGACY.password)).toMatchObject({ ok: true });
    expect(await stored(person.id)).toBe(upgraded);
  });

  it("con letras que NFKC cambia: entra escrita de las dos formas", async () => {
    const person = await newPerson();
    await storeLegacy(person.id, LEGACY_UNICODE.hash);
    expect(await signIn(person.email, "Clave fijada añeja")).toMatchObject({ ok: true });
    expect(await stored(person.id)).toMatch(CURRENT_FORMAT);
    expect(await signIn(person.email, LEGACY_UNICODE.password)).toMatchObject({ ok: true });
  });

  it("con otra contraseña no entra ni rehace nada", async () => {
    const person = await newPerson();
    await storeLegacy(person.id);
    expect(await signIn(person.email, "no es la de antes 2026")).toEqual({
      ok: false,
      reason: "invalid_credentials",
    });
    expect(await stored(person.id)).toBe(LEGACY.hash);
  });

  it("uno viejo y uno nuevo conviven: los dos entran, y quien no entra conserva el suyo", async () => {
    const old = await newPerson();
    await storeLegacy(old.id);
    const fresh = await newPerson(NEW_PASSWORD);
    expect(needsRehash((await stored(fresh.id)) ?? "")).toBe(false);

    expect(await signIn(fresh.email, NEW_PASSWORD)).toMatchObject({ ok: true });
    // Another person signing in does not touch the old hash of whoever did not sign in.
    expect(await stored(old.id)).toBe(LEGACY.hash);
    expect(await signIn(old.email, LEGACY.password)).toMatchObject({ ok: true });
    expect(await stored(old.id)).toMatch(CURRENT_FORMAT);
    expect(await signIn(fresh.email, NEW_PASSWORD)).toMatchObject({ ok: true });
  });
});

describe("3. el rehash con otras cosas a la vez", { timeout: 30_000 }, () => {
  it("dos entradas a la vez con el hash viejo: entran las dos", async () => {
    const person = await newPerson();
    await storeLegacy(person.id);
    const both = await Promise.all([
      signIn(person.email, LEGACY.password),
      signIn(person.email, LEGACY.password),
    ]);
    expect(both).toEqual([
      { ok: true, userId: person.id },
      { ok: true, userId: person.id },
    ]);
    expect(await sessionsOf(person.id)).toBe(2);
    expect(await stored(person.id)).toMatch(CURRENT_FORMAT);
  });

  it("una entrada que ve el hash rehecho por otra a mitad de camino sigue dentro", async () => {
    const person = await newPerson();
    await storeLegacy(person.id);
    const rehashed = await hashPassword(LEGACY.password);
    // Another sign-in is redoing the hash: it has the row and leaves today's, of the same password.
    const other = await holdAccount(person.id, "update", async (tx) => {
      await tx.update(account).set({ password: rehashed }).where(credentialOf(person.id));
    });
    const attempt = service.signIn(
      { email: person.email, password: LEGACY.password },
      new Headers(),
    );
    await someoneWaitsForALock();
    other.release();
    await other.done;

    const signedIn = await attempt;
    expect(signedIn.result).toEqual({ ok: true, userId: person.id });
    expect(await service.getSession(cookiesFrom(signedIn))).not.toBeNull();
    expect(await stored(person.id)).toBe(rehashed);
  });

  it("un cambio de contraseña que cruza un rehash no falla en falso", async () => {
    const person = await newPerson();
    const here = await browser(person.email, LEGACY.password);
    await storeLegacy(person.id);
    const rehashed = await hashPassword(LEGACY.password);
    // While the change checks the current one, a sign-in in another browser redoes the hash.
    const other = await holdAccount(person.id, "update", async (tx) => {
      await tx.update(account).set({ password: rehashed }).where(credentialOf(person.id));
    });
    const attempt = changeOwnPassword(
      { db, logger, issueSessionCookie: ignoreCookie },
      {
        userId: person.id,
        sessionId: here.sessionId,
        currentPassword: LEGACY.password,
        newPassword: NEW_PASSWORD,
        address: null,
      },
    );
    await someoneWaitsForALock();
    other.release();
    await other.done;

    expect(await attempt).toMatchObject({ ok: true });
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });
    expect(await signIn(person.email, LEGACY.password)).toMatchObject({ ok: false });
  });

  it("un cambio de verdad a mitad del cambio sí lo detiene, como antes", async () => {
    const person = await newPerson();
    const here = await browser(person.email, LEGACY.password);
    const elsewhere = await hashPassword("la eligió otro navegador 4");
    const other = await holdAccount(person.id, "update", async (tx) => {
      await tx.update(account).set({ password: elsewhere }).where(credentialOf(person.id));
    });
    const attempt = changeOwnPassword(
      { db, logger, issueSessionCookie: ignoreCookie },
      {
        userId: person.id,
        sessionId: here.sessionId,
        currentPassword: LEGACY.password,
        newPassword: NEW_PASSWORD,
        address: null,
      },
    );
    await someoneWaitsForALock();
    other.release();
    await other.done;

    expect(await attempt).toEqual({ ok: false, reason: "changed_meanwhile" });
    expect(await stored(person.id)).toBe(elsewhere);
  });

  it("un rehash que cruza un cambio de contraseña no pisa la nueva", async () => {
    const person = await newPerson();
    await storeLegacy(person.id);
    const chosen = await hashPassword(NEW_PASSWORD);
    // A link being used: it reads the row (without preventing the sign-in from reading it) and,
    // before committing, leaves the new password and closes the sessions. The sign-in with the
    // previous one already checked it and is left waiting to write the rehash.
    const link = await holdAccount(person.id, "share", async (tx) => {
      await tx.update(account).set({ password: chosen }).where(credentialOf(person.id));
      await tx.delete(session).where(eq(session.userId, person.id));
    });
    const attempt = signIn(person.email, LEGACY.password);
    await someoneWaitsForALock();
    link.release();
    await link.done;
    await attempt;

    expect(await stored(person.id)).toBe(chosen);
    expect(await sessionsOf(person.id)).toBe(0);
    expect(await signIn(person.email, LEGACY.password)).toMatchObject({ ok: false });
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });
  });

  it("si el rehash falla, la entrada sigue y el hash viejo queda", async () => {
    const person = await newPerson();
    await storeLegacy(person.id);
    // The database rejects every write on this account's row.
    await db.execute(sql`
      create function test_refuse_account_update() returns trigger language plpgsql as $$
      begin raise exception 'escritura rechazada por la prueba'; end $$`);
    await db.execute(sql`
      create trigger test_refuse_account_update before update on account
      for each row when (old.user_id = ${sql.raw(`'${person.id}'`)})
      execute function test_refuse_account_update()`);
    try {
      expect(await signIn(person.email, LEGACY.password)).toEqual({
        ok: true,
        userId: person.id,
      });
    } finally {
      await db.execute(sql`drop trigger test_refuse_account_update on account`);
      await db.execute(sql`drop function test_refuse_account_update()`);
    }
    expect(await stored(person.id)).toBe(LEGACY.hash);
    const failed = logLines.filter((line) => line.includes('"auth.password_rehash_failed"'));
    expect(failed).toHaveLength(1);
    // The warning carries neither what is saved nor the new transformation, even though they go in
    // the query.
    expect(failed[0]).not.toContain(LEGACY.hash.slice(33));
    expect(failed[0]).not.toContain("$scrypt$");
    // The next time it is redone.
    expect(await signIn(person.email, LEGACY.password)).toMatchObject({ ok: true });
    expect(await stored(person.id)).toMatch(CURRENT_FORMAT);
  });
});

describe("4. cada lugar que transforma o escribe una contraseña corrió aquí", () => {
  // It goes at the end: it gathers what the blocks above observed.
  const missing = (sites: Site[], seen: Set<string>) => sites.filter((site) => !seen.has(site));

  it("con el costo de la app: ninguno quedó sin recorrer", () => {
    // A place that appears here does not have its case: add it to block 2, which runs with this
    // cost.
    expect({
      transforman: missing(hashCallSites(), reached.hash),
      escriben: missing(passwordWriteSites(), reached.write),
    }).toEqual({ transforman: [], escriben: [] });
  });
});
