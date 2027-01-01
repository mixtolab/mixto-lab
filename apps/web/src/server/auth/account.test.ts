/**
 * Account tests (ADR 0060; another change, ADR 0117) against a real database. They show: changing
 * the password without writing the current one fails; changing it closes the person's other sessions
 * and leaves the one that made the change; viewing and closing sessions asks that the asking session
 * has identified itself again recently, and identifying again gives it a new token; trying passwords
 * from a session hits a limit of that session, which the sign-in failures do not use up; and closing
 * a session from the list leaves it invalid on the next request. The people, emails and keys are
 * made up.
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
  changeOwnName,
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
import { CREDENTIAL_PROVIDER, createUserWithPassword, OIDC_PROVIDER_PREFIX } from "./users";

// These tests count attempts and cross sessions: they run the same scrypt with a small cost (see
// `./testing/cheap-password-hash`). Other files test the app's cost.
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

/** The cookies a response leaves, as the browser would send them on the next request. */
function cookiesFrom(response: WithHeaders<unknown>): Headers {
  const pairs = response.responseHeaders
    .getSetCookie()
    .map((line) => line.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="));
  return new Headers(pairs.length > 0 ? { cookie: pairs.join("; ") } : {});
}

/** Signs in with the password, as from a new browser, and returns its cookies and session. */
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

/**
 * Who asks: the person, their session and the token of the cookie they arrive with (`SessionRef`).
 */
type Who = { userId: string; sessionId: string; sessionToken: string };

/** The same browser after receiving a new cookie: the same session, with that cookie's token. */
function withCookies<T extends Who>(who: T, cookies: Headers): T & { cookies: Headers } {
  return { ...who, cookies, sessionToken: tokenOf(cookies) };
}

async function signIn(email: string, password: string) {
  return (await service.signIn({ email, password }, new Headers())).result;
}

const deps = () => ({ db, logger, now: () => new Date(clock) });

/** The cookies each password change left, with the new token of the session that asked for it. */
const issued: Headers[] = [];

/** The cookie the last change left, as the browser would send it on the next request. */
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

/** Closes sessions as whoever asks. Without saying more, it closes the others. */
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
 * Identifies again with the password, as whoever asks. The new cookie, with the token the session
 * debuts, stays in `issued` (`lastIssued`).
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

/** What whoever asks sees in the list of their sessions. */
const listOf = (who: Who, now?: Date) =>
  listOwnSessions(
    db,
    { userId: who.userId, sessionId: who.sessionId, sessionToken: who.sessionToken },
    now,
  );

/**
 * Leaves the session marked as identified so many milliseconds before the database time, which is
 * the one that sets the mark and the one that says whether it was recently (ADR 0117). It does not
 * change its token: it is a shortcut of the test for what does not test the debut.
 */
async function identifiedAgo(sessionId: string, ms: number) {
  await db
    .update(session)
    .set({ identifiedAt: sql`now() - make_interval(secs => ${ms / 1000})` })
    .where(eq(session.id, sessionId));
}

/**
 * Leaves the person as whoever signs in only with the provider: without a password in the
 * installation.
 */
/** An identity of an identity provider, saved as the sign-in saves it (`oidcProviderId`). */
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

/** Margin of the deadline tests: much more than what a test takes. */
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

/** The token the session cookie of those headers carries: what goes before the signature. */
function tokenOf(cookies: Headers): string {
  const name = sessionCookieName(false);
  const pair = (cookies.get("cookie") ?? "").split("; ").find((p) => p.startsWith(`${name}=`));
  const [token] = decodeURIComponent(pair?.slice(name.length + 1) ?? "").split(".");
  if (!token) throw new Error("no session cookie");
  return token;
}

const auditOf = (workspaceId: string) =>
  db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId)).orderBy(auditLog.id);

/** Waits until there are at least that many queries of this database waiting for a lock. */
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

/** Waits until some query of this database is left waiting for a lock. */
const someoneWaitsForALock = () => waitingForALock(1);

/** Holds the row of a session until released, like another close in progress. */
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

/** Holds the account row of someone until released, like another change in progress. */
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

// Each sign-in and each password change pays a slow hash on purpose, and these tests repeat them by
// the dozens: alone they take up to 2.3 s, and with the machine loaded they pass the 5 s of the
// others (ADR 0042, point 2). The deadline is slack for that load, not what the test checks.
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

    // The next request of each browser: the one that changed is still in, with the cookie the
    // change left; the others are not. Its session is the same, with another token (ADR 0112): the
    // previous cookie, which someone may have copied, no longer signs in.
    expect((await service.getSession(lastIssued()))?.session.id).toBe(here.sessionId);
    expect(await service.getSession(here.cookies)).toBeNull();
    expect(await service.getSession(laptop.cookies)).toBeNull();
    expect(await service.getSession(phone.cookies)).toBeNull();
    expect(await sessionIdsOf(person.id)).toEqual([here.sessionId]);
    // With the old one one no longer signs in; with the new one, yes.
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
    // Neither the passwords, nor the fingerprint, nor the token (the previous or the new) or the
    // identifier of a session.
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
    // The session is still in the database with its new token, but nobody has its cookie: one has
    // to sign in again, now with the new password. The previous token never becomes valid again.
    expect(await sessionIdsOf(person.id)).toEqual([here.sessionId]);
    expect(await service.getSession(here.cookies)).toBeNull();
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });
    const failure = logLines.find((line) => line.includes("auth.rotated_session_cookie_failed"));
    expect(failure).toContain(person.id);
    // Neither the previous token nor the new one, which is the one that went in the call that
    // failed.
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
    // No password was created for them nor was an attempt spent.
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
    // Another change holds the account and leaves another password saved.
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
    // The change is left waiting for the account row, with the password already checked...
    const holder = await holdAccountRow(person.id);
    const attempt = change(here);
    await someoneWaitsForALock();
    // ...and meanwhile, from another already identified browser, the session that asked for it is
    // closed.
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
    // The change is left halfway, with its locks taken, waiting for a session another holds...
    const holder = await holdSessionRow(here.sessionId);
    const attempt = change(here);
    await waitingForALock(1);
    // ...and at that moment someone uses the link: takes its row and goes for the account.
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

    // Without the same lock order, each waits for the other and the database aborts one of the two.
    // With the same order, the link waits for the change, which finishes and deletes it: it is no
    // longer valid.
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
    // Those that ended before the change were closed by it; the rest did not come to be valid.
    expect(await sessionIdsOf(person.id)).toEqual([here.sessionId]);
  });

  it("la persona y la sesión salen de quien pide: con una sesión de otra persona no cambia nada", async () => {
    const ana = await newPerson();
    const beto = await newPerson();
    const anaHere = await browser(ana.email);
    const betoHere = await browser(beto.email);
    // Ana sends Beto's session: it is not theirs, so their change has no session to keep.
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
    // Blocked, nothing was tried: the password is still the previous one.
    expect(await storedHash(person.id)).toBe(before);

    // The block expires by itself.
    clock += SESSION_PROOF_THROTTLE.lockMs + 1;
    expect(await change(here)).toMatchObject({ ok: true });
  });

  it("volver a identificarse y cambiar la contraseña comparten un solo contador de diez", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    expect(SESSION_PROOF_THROTTLE.maxFailures).toBe(10);
    const wrong = { ok: false, reason: "wrong_password" };
    // Six and four: ten between the two.
    for (let i = 0; i < 6; i += 1) {
      expect(await identify(here, `${WRONG}-i${i}`)).toEqual(wrong);
    }
    for (let i = 0; i < 4; i += 1) {
      expect(await change(here, { currentPassword: `${WRONG}-c${i}` })).toEqual(wrong);
    }
    // Both are stopped, even if they bring the right one.
    expect(await identify(here)).toMatchObject({ ok: false, reason: "too_many_attempts" });
    expect(await change(here)).toMatchObject({ ok: false, reason: "too_many_attempts" });
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });
    // There is a single row: that of this session.
    const rows = await db.select().from(authThrottle);
    expect(rows.map((r) => [r.key, r.failures])).toEqual([[sessionProofKey(here.sessionId), 10]]);
  });

  it("la clave es el número de la sesión: estrenar token no reinicia la cuenta", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures - 1; i += 1) {
      await identify(here, `${WRONG}-${i}`);
    }
    // The session debuts a token without trying the password (as on returning from the provider).
    const token = await markIdentified(db, { ...here, ageSeconds: 0 });
    if (token === null) throw new Error("the session was not marked");
    expect(await service.getSession(here.cookies)).toBeNull();
    // The tenth failure, already with the new token, counts on the same key and blocks the next.
    const now = { ...here, sessionToken: token };
    expect(await identify(now, WRONG)).toEqual({ ok: false, reason: "wrong_password" });
    expect(await identify(now)).toMatchObject({ ok: false, reason: "too_many_attempts" });
  });

  it("la salida del dueño: diez fallos provocados en la entrada no le impiden identificarse, ver y cerrar", async () => {
    const person = await newPerson();
    const owner = await browser(person.email);
    const stolen = await browser(person.email);
    // Anyone, without a session, causes ten failures with the person's email at sign-in.
    for (let i = 0; i < EMAIL_THROTTLE.maxFailures; i += 1) {
      expect(await signIn(person.email, `${WRONG}-${i}`)).toMatchObject({ ok: false });
    }
    expect(await signIn(person.email, PASSWORD)).toMatchObject({
      ok: false,
      reason: "too_many_attempts",
    });
    // The owner, with their session, identifies with the right one, sees their sessions and closes
    // the other.
    expect(await identify(owner)).toEqual({ ok: true });
    const now = withCookies(owner, lastIssued());
    const listed = await listOf(now);
    expect(listed.ok && listed.sessions.map((s) => s.id).sort()).toEqual(
      [owner.sessionId, stolen.sessionId].sort(),
    );
    expect(await close(now, { only: stolen.sessionId })).toEqual({ ok: true, closed: 1 });
    expect(await service.getSession(stolen.cookies)).toBeNull();
    // And can also change the password.
    expect(await change(now)).toMatchObject({ ok: true });
    // The sign-in is still stopped: this does not erase the email's failures.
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
    // The copy is the same session: the same number and the same counter.
    const copy = { ...owner, cookies: new Headers(owner.cookies) };
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures; i += 1) {
      expect(await identify(copy, `${WRONG}-${i}`)).toEqual({
        ok: false,
        reason: "wrong_password",
      });
    }
    expect(await identify(owner)).toMatchObject({ ok: false, reason: "too_many_attempts" });
    expect(await change(owner)).toMatchObject({ ok: false, reason: "too_many_attempts" });

    // The way out: signing out closes the session, and with it the copy.
    await service.signOut(owner.cookies);
    expect(await service.getSession(copy.cookies)).toBeNull();
    // Those failures did not touch the sign-in: they sign in again with their password.
    const again = await browser(person.email);
    expect(again.sessionId).not.toBe(owner.sessionId);
    // The new session has its own counter: it identifies, sees and closes.
    expect(await identify(again)).toEqual({ ok: true });
    expect(await listOf(withCookies(again, lastIssued()))).toMatchObject({ ok: true });
  });

  it("diez fallos desde una sesión no bloquean a otra de la misma persona", async () => {
    const person = await newPerson();
    // Whoever copied an old session spends its counter trying passwords.
    const stolen = await browser(person.email);
    const owner = await browser(person.email);
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures; i += 1) {
      await identify(stolen, `${WRONG}-${i}`);
    }
    expect(await identify(stolen)).toMatchObject({ reason: "too_many_attempts" });
    // The owner, in their session, is not blocked.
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
    // With the password, just now.
    const byPassword = await browser(person.email);
    expect(await listOf(byPassword)).toEqual({ ok: false, reason: "identify_first" });
    // Without it (`startSession`: the invitation, the first start or the return from the provider).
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
    // None is born marked.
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
    // It does not close either: not the others nor the one that is identified.
    expect(await close(here)).toEqual({ ok: false, reason: "identify_first" });
    expect(await close(here, { only: other.sessionId })).toEqual({
      ok: false,
      reason: "identify_first",
    });
    expect(await service.getSession(other.cookies)).not.toBeNull();
    // Not even passing another person's number: the session has to belong to whoever asks.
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
    // Even if this instance believes it is one hour earlier, or one hour later, the database
    // decides.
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

    // The shape of the cookie is the right one: with the token, signed the same, the session opens.
    const withToken = new Headers({ cookie: `${name}=${await signed(row.token)}` });
    expect((await service.getSession(withToken))?.session.id).toBe(here.sessionId);
    // With the list number, signed or not, it opens nothing.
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
      // They go in line: the first closes the others and the second no longer has a session.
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
    // Whoever copied the cookie has the session, but does not know the password.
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

    // The owner, who does know it, identifies, closes the stolen one and changes the password.
    expect(await identify(owner)).toEqual({ ok: true });
    const ownerNow = withCookies(owner, lastIssued());
    expect(await close(ownerNow, { only: stolen.sessionId })).toEqual({ ok: true, closed: 1 });
    expect(await service.getSession(stolen.cookies)).toBeNull();
    expect(await change(ownerNow)).toMatchObject({ ok: true, sessionsClosed: 0 });
    expect(await service.getSession(lastIssued())).not.toBeNull();

    // Neither the password, nor the one tried, nor the fingerprint, nor a token are left written.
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
    // Someone copied the cookie of this session before its owner identified.
    const copied = new Headers(here.cookies);

    expect(await identify(here)).toEqual({ ok: true });
    const fresh = lastIssued();
    expect(tokenOf(fresh)).not.toBe(before);
    expect((await service.getSession(fresh))?.session.id).toBe(here.sessionId);
    expect(await service.getSession(copied)).toBeNull();
    // The copy no longer reaches any session from which to view or close. Nor does a request of its
    // that had read the session before the debut (`here` carries the previous token): it neither
    // sees nor closes.
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });
    expect(await close(here, { only: other.sessionId })).toEqual({
      ok: false,
      reason: "session_closed",
    });
    expect(await service.getSession(other.cookies)).not.toBeNull();
    // The owner, with the new cookie, does.
    const now = withCookies(here, fresh);
    expect(await listOf(now)).toMatchObject({ ok: true });
    expect(await close(now, { only: other.sessionId })).toEqual({ ok: true, closed: 1 });
    // The opening time did not change: the maximum life keeps counting from when they signed in.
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
    // This instance believes it is another day: neither the mark nor the deadline come from its
    // clock.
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
    // There was no password to try: no attempt was spent.
    expect(await db.select().from(authThrottle)).toEqual([]);
    await identifiedAgo(here.sessionId, REAUTH_WINDOW_MS - MINUTE);
    expect(await close(here)).toEqual({ ok: true, closed: 1 });
  });

  it("el plazo es de diez minutos justos: un poco antes ve y cierra, un poco después no", async () => {
    expect(REAUTH_WINDOW_MS).toBe(10 * MINUTE);
    const person = await newPerson();
    const here = await browser(person.email);
    const other = await browser(person.email);
    // Five seconds after the deadline: whatever the test takes only moves it further away.
    await identifiedAgo(here.sessionId, REAUTH_WINDOW_MS + 5_000);
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });
    expect(await close(here)).toEqual({ ok: false, reason: "identify_first" });
    expect(await service.getSession(other.cookies)).not.toBeNull();

    // Five seconds before the deadline. A rejection counts as a failure only if the database,
    // measured after looking, says the deadline had not yet expired. If the machine took so long
    // that it expired, it is repeated: the test does not depend on how long it takes.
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
    // The mark has a second and a half left when the close starts...
    await identifiedAgo(here.sessionId, REAUTH_WINDOW_MS - 1_500);
    const holder = await holdSessionRow(other.sessionId);
    const closing = close(here);
    await someoneWaitsForALock();
    // ...and the close is still waiting for a row another holds when the deadline has passed.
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
    // Whoever copied the cookie sends a request, and the request already read their session: it is
    // still valid.
    const copied = new Headers(owner.cookies);
    const read = await service.readSession(copied);
    if (!read) throw new Error("the copied cookie should still open the session");
    const inFlight: Who = {
      userId: read.current.user.id,
      sessionId: read.current.session.id,
      sessionToken: read.token,
    };
    expect(inFlight.sessionId).toBe(owner.sessionId);
    // Something else holds the session row for an instant. The owner identifies and, behind them,
    // the copy's request asks to close the other sessions: both wait for that row.
    const holder = await holdSessionRow(owner.sessionId);
    const identifying = identify(owner);
    await waitingForALock(1);
    const closing = close(inFlight);
    await waitingForALock(2);
    holder.release();
    await holder.done;
    expect(await identifying).toEqual({ ok: true });
    // The mark and the new token are already set on that same session number, but the request
    // arrived with the previous token: it closes nothing and sees nothing. The database hands the
    // row in the order it was asked, and then the close finds that its token is no longer the
    // session's (`session_closed`). If it ever gave it first to the close, the session would not
    // yet be marked (`identify_first`). In both cases it does not close, which is what is demanded.
    const refused = await closing;
    expect(refused.ok).toBe(false);
    expect(["session_closed", "identify_first"]).toContain(refused.ok ? "" : refused.reason);
    expect(await close(inFlight)).toEqual({ ok: false, reason: "session_closed" });
    expect(await listOf(inFlight)).toEqual({ ok: false, reason: "identify_first" });
    expect(await service.getSession(other.cookies)).not.toBeNull();
    expect(await sessionIdsOf(person.id)).toHaveLength(2);
    expect(await service.getSession(copied)).toBeNull();
    // The owner, with the cookie identifying left them, sees and closes.
    const now = withCookies(owner, lastIssued());
    expect(await listOf(now)).toMatchObject({ ok: true });
    expect(await close(now)).toEqual({ ok: true, closed: 1 });
  });

  it("dos identificaciones a la vez desde la misma cookie: marca una sola, y su cookie es la que vale", async () => {
    const person = await newPerson();
    const here = await browser(person.email);
    // Both already checked the password and are going to mark: they wait for the row, which another
    // holds.
    const holder = await holdSessionRow(here.sessionId);
    const both = [identify(here), identify(here)];
    await waitingForALock(2);
    holder.release();
    await holder.done;
    const results = await Promise.all(both);
    expect(results.filter((r) => r.ok)).toEqual([{ ok: true }]);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: "session_closed" }]);
    // A single cookie issued, and it is the session's: none was left with a token that is no longer
    // valid.
    expect(issued).toHaveLength(1);
    const fresh = lastIssued();
    expect((await service.getSession(fresh))?.session.id).toBe(here.sessionId);
    expect(logLines.join("\n")).not.toContain("auth.rotated_session_cookie_failed");

    // An identification arriving later with the previous cookie does not debut a token again
    // either: the owner's new cookie is still valid.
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
    // And a session of another person is not marked with the number of whoever asks.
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
    const provider = { issuer: TEST_PROVIDER_ID.slice(OIDC_PROVIDER_PREFIX.length) };
    expect(await identificationOptions(db, person.id, [provider])).toEqual({
      password: false,
      providers: [provider],
    });
    // Whoever has a password and also a provider identity has both paths; without the provider
    // configured in the installation, only the password.
    const both = await newPerson();
    await db.insert(account).values({
      userId: both.id,
      providerId: TEST_PROVIDER_ID,
      accountId: `sub-${both.id}`,
    });
    expect(await identificationOptions(db, both.id, [provider])).toEqual({
      password: true,
      providers: [provider],
    });
    expect(await identificationOptions(db, both.id, [])).toEqual({
      password: true,
      providers: [],
    });
  });
});

describe("changing the own name (ADR 0382)", () => {
  const nameOf = async (userId: string) =>
    (await db.select({ name: user.name }).from(user).where(eq(user.id, userId)))[0]?.name;

  it("changes it once for all their workspaces, and each audit says how it was and how it was left", async () => {
    const person = await newPerson();
    const stranger = await newPerson();
    const here = await browser(person.email);
    const other = await browser(person.email);
    const spaces = [];
    for (const slug of ["nombre-uno", "nombre-dos"]) {
      const space = await insertWorkspace(db, slug, CURRENCY);
      await addMember(db, space, person.id, "viewer");
      spaces.push(space);
    }
    expect(
      await changeOwnName(db, { userId: person.id, name: "  Ana Rivas ", address: "203.0.113.7" }),
    ).toEqual({ ok: true, name: "Ana Rivas" });
    expect(await nameOf(person.id)).toBe("Ana Rivas");
    expect(await nameOf(stranger.id)).toBe(stranger.name);
    for (const space of spaces) {
      const rows = await auditOf(space);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        action: "account.name_changed",
        actorId: person.id,
        before: { name: person.name },
        after: { name: "Ana Rivas" },
      });
    }
    // It opens and closes nothing: the two sessions go on with the cookie they had.
    expect(await service.getSession(here.cookies)).not.toBeNull();
    expect(await service.getSession(other.cookies)).not.toBeNull();
  });

  it("the same name again leaves no row", async () => {
    const person = await newPerson();
    const space = await insertWorkspace(db, "nombre-igual", CURRENCY);
    await addMember(db, space, person.id, "viewer");
    expect(
      await changeOwnName(db, { userId: person.id, name: person.name, address: null }),
    ).toMatchObject({ ok: true });
    expect(await auditOf(space)).toEqual([]);
  });

  it.each([
    ["empty", "   "],
    ["too_long", "a".repeat(10_000)],
  ])("one that is %s changes nothing", async (problem, name) => {
    const person = await newPerson();
    const failure = await changeOwnName(db, { userId: person.id, name, address: null }).catch(
      (error: unknown) => error,
    );
    expect(isAppError(failure) && failure.details).toMatchObject({ field: "name", problem });
    expect(await nameOf(person.id)).toBe(person.name);
  });

  it("whoever no longer exists changes nothing", async () => {
    expect(
      await changeOwnName(db, {
        userId: "00000000-0000-7000-8000-000000000000",
        name: "Nadie",
        address: null,
      }),
    ).toEqual({ ok: false, reason: "gone" });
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
