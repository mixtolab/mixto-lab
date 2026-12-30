/**
 * Password recovery tests against a real database. They show the task's condition: the link serves
 * once and expires in 30 minutes, only its hash stays in the database, the response is the same
 * whether the account exists or not, there is a cap on requests, changing the password closes the
 * sessions, and both paths (email and administrator) leave their audit. The people, emails and keys
 * are made up.
 */
import { createHash } from "node:crypto";
import { type Actor, actorFromMember, createLogger, isAppError } from "@mixto/core";
import {
  account,
  auditLog,
  authThrottle,
  countAttempt,
  type Database,
  member,
  passwordReset,
  session,
  throttleState,
  user,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { housekeeping, RETENTION } from "@mixto/platform";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addMember, insertWorkspace, openSession, sessionsOf } from "../test-helpers";
import { createAuth } from "./auth";
import * as passwordHash from "./password-hash";
import { hashPassword } from "./password-hash";
import {
  completePasswordReset,
  createResetLinkAsAdmin,
  findPasswordReset,
  listResettableMembers,
  type ResetMail,
  type ResetRequestDeps,
  requestPasswordReset,
  resetLink,
  resetRequestAddressKey,
  resetRequestEmailKey,
} from "./password-reset";
import {
  EMAIL_THROTTLE,
  LONGEST_THROTTLE_WINDOW_MS,
  PASSWORD_RESET_TTL_MS,
  RESET_REQUEST_ADDRESS_THROTTLE,
  RESET_REQUEST_EMAIL_THROTTLE,
} from "./policy";
import { type AuthService, createAuthService } from "./service";
import { emailKey } from "./throttle";
import { CREDENTIAL_PROVIDER, createUserWithPassword } from "./users";

// These tests look at what happens with the link, the sessions and the brakes, not how much work
// the hash does: they run the same scrypt with a small cost (see `./testing/cheap-password-hash`,
// ADR 0207). With the app's cost, each new person and each sign-in spend some 280 ms of CPU, and
// the file added up to 38 s alone and 57 s with one burner per core. The app's cost on reset is
// tested by `password-storage.test.ts` («al crear, al cambiar y al restablecer»).
vi.mock("./password-hash", async (importOriginal) =>
  (await import("./testing/cheap-password-hash")).withCheapCost(await importOriginal()),
);

let t: TestDatabase;
let db: Database;
let service: AuthService;

const APP_URL = "https://bi.example.test";
const OLD_PASSWORD = "la clave de antes 0001";
const NEW_PASSWORD = "una clave nueva y larga 2";
const CURRENCY = "XTS";
const START = new Date("2031-03-04T10:00:00Z");
const MINUTE = 60_000;

const logLines: string[] = [];
const logger = createLogger({ level: "debug", sink: (line) => logLines.push(line) });
const outbox: ResetMail[] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  const auth = createAuth({
    db,
    config: {
      APP_URL,
      AUTH_SECRET: "s".repeat(40),
      CLIENT_IP_HEADER: undefined,
      TRUSTED_PROXIES: [],
    },
    logger,
  });
  service = createAuthService(auth, db);
});
afterAll(async () => {
  await t.drop();
});
beforeEach(async () => {
  logLines.length = 0;
  outbox.length = 0;
  await db.delete(authThrottle);
  await db.delete(passwordReset);
});

let counter = 0;
async function newPerson(options: { locale?: string } = {}) {
  counter += 1;
  return createUserWithPassword(db, {
    email: `persona${counter}@example.test`,
    name: `Persona ${counter}`,
    password: OLD_PASSWORD,
    ...options,
  });
}

async function newWorkspace(): Promise<string> {
  counter += 1;
  return insertWorkspace(db, `espacio-${counter}`, CURRENCY);
}

/** A workspace with its owner and a member with the asked role. */
async function workspaceWith(role = "viewer") {
  const workspaceId = await newWorkspace();
  const owner = await newPerson();
  const person = await newPerson();
  const ownerActor = await addMember(db, workspaceId, owner.id, "owner");
  await addMember(db, workspaceId, person.id, role);
  return { workspaceId, owner, ownerActor, person };
}

const deps = (extra: Partial<ResetRequestDeps> = {}): ResetRequestDeps => ({
  db,
  logger,
  appUrl: APP_URL,
  sendResetMail: async (mail) => {
    outbox.push(mail);
  },
  now: () => START,
  ...extra,
});

/** Asks for the link and runs the delivery, as the action does after answering. */
async function request(email: string, address: string | null = null, extra = deps()) {
  const result = await requestPasswordReset(extra, { email, address });
  if (result.status === "accepted") await result.deliver();
  return result.status;
}

const tokenOf = (link: string) => link.slice(link.lastIndexOf("/") + 1);
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

async function signIn(email: string, password: string) {
  return (await service.signIn({ email, password }, new Headers())).result;
}

async function auditOf(workspaceId: string) {
  return db
    .select()
    .from(auditLog)
    .where(eq(auditLog.workspaceId, workspaceId))
    .orderBy(auditLog.id);
}

async function expectCode(promise: Promise<unknown>, code: string, reason?: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(isAppError(error), `expected ${code}, got ${String(error)}`).toBe(true);
  if (!isAppError(error)) return;
  expect(error.code).toBe(code);
  if (reason) expect(error.details.reason).toBe(reason);
}

describe("pedir el enlace por correo", () => {
  it("manda un enlace de la instalación y guarda solo su hash, con 30 minutos de vida", async () => {
    const { workspaceId, person } = await workspaceWith();
    expect(await request(person.email)).toBe("accepted");

    expect(outbox).toHaveLength(1);
    const [mail] = outbox;
    expect(mail?.to).toBe(person.email);
    expect(mail?.name).toBe(person.name);
    expect(mail?.link.startsWith(`${APP_URL}/reset-password/`)).toBe(true);
    const token = tokenOf(mail?.link ?? "");
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const rows = await db.select().from(passwordReset).where(eq(passwordReset.userId, person.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(sha256(token));
    expect(rows[0]?.origin).toBe("email");
    expect(rows[0]?.createdBy).toBeNull();
    expect(rows[0]?.expiresAt.getTime()).toBe(START.getTime() + 30 * MINUTE);
    expect(PASSWORD_RESET_TTL_MS).toBe(30 * MINUTE);
    // The token is not left written anywhere: neither in the database nor in the log.
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(JSON.stringify(await auditOf(workspaceId))).not.toContain(token);
    expect(logLines.join("\n")).not.toContain(token);
    expect(logLines.join("\n")).not.toContain(person.email);
  });

  it("responde lo mismo si la cuenta no existe, y no manda ni guarda nada", async () => {
    const { person } = await workspaceWith();
    const known = await requestPasswordReset(deps(), { email: person.email, address: null });
    const unknown = await requestPasswordReset(deps(), {
      email: "nadie@example.test",
      address: null,
    });
    expect(Object.keys(known)).toEqual(Object.keys(unknown));
    expect(known.status).toBe("accepted");
    expect(unknown.status).toBe("accepted");

    if (unknown.status === "accepted") await unknown.deliver();
    expect(outbox).toHaveLength(0);
    expect(await db.select().from(passwordReset)).toHaveLength(0);
    expect(logLines.join("\n")).not.toContain("nadie@example.test");
  });

  it("antes de la entrega no se ha tocado nada: buscar la cuenta ocurre después de responder", async () => {
    const { person } = await workspaceWith();
    const result = await requestPasswordReset(deps(), { email: person.email, address: null });
    expect(result.status).toBe("accepted");
    expect(await db.select().from(passwordReset)).toHaveLength(0);
    expect(outbox).toHaveLength(0);
  });

  it("no distingue mayúsculas ni espacios en el correo", async () => {
    const { person } = await workspaceWith();
    expect(await request(`  ${person.email.toUpperCase()} `)).toBe("accepted");
    expect(outbox.map((m) => m.to)).toEqual([person.email]);
  });

  it("deja una fila de auditoría sin autor en cada espacio de la persona", async () => {
    const { workspaceId, person } = await workspaceWith();
    const other = await newWorkspace();
    await addMember(db, other, person.id, "editor");
    await request(person.email, "203.0.113.7");
    for (const id of [workspaceId, other]) {
      const rows = (await auditOf(id)).filter((r) => r.action === "password_reset.requested");
      expect(rows).toHaveLength(1);
      expect(rows[0]?.actorId).toBeNull();
      expect(rows[0]?.entityType).toBe("user");
      expect(rows[0]?.entityId).toBe(person.id);
      expect(rows[0]?.ip).toBe("203.0.113.7");
      expect(rows[0]?.after).toMatchObject({ email: person.email, origin: "email" });
    }
  });

  it("elige el idioma de la cuenta y, si no tiene, el de su primer espacio", async () => {
    const { person } = await workspaceWith();
    await request(person.email);
    expect(outbox[0]?.locale).toBe("es");
    const english = await newPerson({ locale: "en" });
    await request(english.email);
    expect(outbox[1]?.locale).toBe("en");
    const alone = await newPerson();
    await request(alone.email);
    expect(outbox[2]?.locale).toBeNull();
  });

  it("un pedido nuevo reemplaza al anterior: solo sirve el último enlace", async () => {
    const { person } = await workspaceWith();
    await request(person.email);
    await request(person.email);
    const [first, second] = outbox.map((m) => tokenOf(m.link));
    expect(first).not.toBe(second);
    expect(
      await db.select().from(passwordReset).where(eq(passwordReset.userId, person.id)),
    ).toHaveLength(1);
    expect(await findPasswordReset(db, first ?? "", START)).toBeNull();
    expect(await findPasswordReset(db, second ?? "", START)).toEqual({ email: person.email });
  });

  it("si el correo no sale, quien pidió no se entera y queda anotado para quien opera", async () => {
    const { person } = await workspaceWith();
    const failing = deps({
      sendResetMail: async () => {
        throw new Error("servidor de correo caído");
      },
    });
    expect(await request(person.email, null, failing)).toBe("accepted");
    expect(logLines.some((line) => line.includes("auth.password_reset.delivery_failed"))).toBe(
      true,
    );
  });

  it("sin correo configurado, este camino no existe", async () => {
    const { person } = await workspaceWith();
    expect(await request(person.email, null, deps({ sendResetMail: null }))).toBe("unavailable");
    expect(await db.select().from(passwordReset)).toHaveLength(0);
    expect(await db.select().from(authThrottle)).toHaveLength(0);
  });
});

describe("tope de pedidos", () => {
  it("tres pedidos seguidos para un correo frenan el cuarto, exista o no la cuenta", async () => {
    const { person } = await workspaceWith();
    for (const email of [person.email, "nadie@example.test"]) {
      outbox.length = 0;
      for (let i = 0; i < RESET_REQUEST_EMAIL_THROTTLE.maxFailures; i += 1) {
        expect(await request(email)).toBe("accepted");
      }
      const blocked = await requestPasswordReset(deps(), { email, address: null });
      expect(blocked).toEqual({ status: "blocked", retryAfterSeconds: 60 * 60 });
    }
    // Three emails reached the person's mailbox, not four.
    expect(
      await db.select().from(passwordReset).where(eq(passwordReset.userId, person.id)),
    ).toHaveLength(1);
  });

  it("el freno vence solo y no depende de mayúsculas", async () => {
    const { person } = await workspaceWith();
    for (let i = 0; i < 3; i += 1) await request(person.email);
    expect(await request(person.email.toUpperCase())).toBe("blocked");
    const later = deps({ now: () => new Date(START.getTime() + 61 * MINUTE) });
    expect(await request(person.email, null, later)).toBe("accepted");
  });

  it("los pedidos no gastan los intentos de entrada, ni al revés", async () => {
    const { person } = await workspaceWith();
    for (let i = 0; i < 3; i += 1) await request(person.email);
    expect(await throttleState(db, emailKey(person.email), START)).toEqual({ blocked: false });
    expect(await signIn(person.email, OLD_PASSWORD)).toMatchObject({ ok: true });
    // Signing in well clears the count of sign-in attempts, not that of requests.
    expect((await throttleState(db, resetRequestEmailKey(person.email), START)).blocked).toBe(true);
  });

  it("una dirección de origen que pide por muchos correos distintos también se frena", async () => {
    const address = "203.0.113.9";
    for (let i = 0; i < RESET_REQUEST_ADDRESS_THROTTLE.maxFailures; i += 1) {
      expect(await request(`correo${i}@example.test`, address)).toBe("accepted");
    }
    expect(await request("otro@example.test", address)).toBe("blocked");
    expect(await request("otro@example.test", "203.0.113.10")).toBe("accepted");
    // Without an address to trust, the per-address cap does not run.
    expect(await request("uno-mas@example.test", null)).toBe("accepted");
  });

  it("un pedido frenado por el correo no se le carga a la dirección", async () => {
    const address = "203.0.113.11";
    for (let i = 0; i < 3; i += 1) await request("victima@example.test", address);
    const [before] = await db
      .select()
      .from(authThrottle)
      .where(eq(authThrottle.key, resetRequestAddressKey(address)));
    expect(await request("victima@example.test", address)).toBe("blocked");
    const [after] = await db
      .select()
      .from(authThrottle)
      .where(eq(authThrottle.key, resetRequestAddressKey(address)));
    expect(after?.failures).toBe(before?.failures);
  });

  it("la limpieza de cada hora borra las cuentas de pedidos que ya no frenan a nadie", async () => {
    // Each distinct email someone writes on the screen leaves a row, whether the account exists or
    // not. If nobody deleted them, the table would grow without cap from a public screen.
    for (let i = 0; i < 5; i += 1) await request(`inventado${i}@example.test`, "203.0.113.12");
    for (let i = 0; i < 4; i += 1) await request("frenado@example.test");
    expect(await db.select().from(authThrottle)).toHaveLength(7);

    // While a row can still add to a series or stop someone, it stays.
    const soon = new Date(START.getTime() + LONGEST_THROTTLE_WINDOW_MS - MINUTE);
    expect((await housekeeping(db, undefined, soon)).throttles).toBe(0);
    expect(await request("frenado@example.test", null, deps({ now: () => soon }))).toBe("blocked");

    const later = new Date(START.getTime() + RETENTION.throttleMs + MINUTE);
    expect((await housekeeping(db, undefined, later)).throttles).toBe(7);
    expect(await db.select().from(authThrottle)).toHaveLength(0);
    // The cleanup never shortens any rule's count.
    expect(RETENTION.throttleMs).toBeGreaterThan(LONGEST_THROTTLE_WINDOW_MS);
    for (const policy of [RESET_REQUEST_EMAIL_THROTTLE, RESET_REQUEST_ADDRESS_THROTTLE]) {
      expect(RETENTION.throttleMs).toBeGreaterThanOrEqual(policy.lockMs);
    }
  });
});

describe("usar el enlace", () => {
  async function linkFor(email: string) {
    outbox.length = 0;
    await request(email);
    return tokenOf(outbox[0]?.link ?? "");
  }

  it("cambia la contraseña, cierra todas las sesiones y deja entrar con la nueva", async () => {
    const { workspaceId, person } = await workspaceWith();
    await openSession(db, person.id);
    await openSession(db, person.id);
    const token = await linkFor(person.email);

    const done = await completePasswordReset(
      db,
      { token, password: NEW_PASSWORD, address: "203.0.113.20" },
      START,
    );
    expect(done).toMatchObject({
      userId: person.id,
      email: person.email,
      origin: "email",
      sessionsClosed: 2,
    });
    expect(await sessionsOf(db, person.id)).toBe(0);
    expect(await signIn(person.email, OLD_PASSWORD)).toEqual({
      ok: false,
      reason: "invalid_credentials",
    });
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });

    const rows = (await auditOf(workspaceId)).filter(
      (r) => r.action === "password_reset.completed",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(person.id);
    expect(rows[0]?.ip).toBe("203.0.113.20");
    expect(rows[0]?.after).toEqual({
      email: person.email,
      origin: "email",
      linkCreatedBy: null,
      sessionsClosed: 2,
    });
    const everything = JSON.stringify(await auditOf(workspaceId)) + logLines.join("\n");
    expect(everything).not.toContain(token);
    expect(everything).not.toContain(NEW_PASSWORD);
  });

  it("una entrada con la contraseña de antes, a medio comprobar cuando cambia, no queda dentro", async () => {
    const { person } = await workspaceWith();
    const credential = and(
      eq(account.userId, person.id),
      eq(account.providerId, CREDENTIAL_PROVIDER),
    );
    const newHash = await hashPassword(NEW_PASSWORD);
    // A password change stopped just before committing: it already touched the account and already
    // deleted the sessions, same as on using the link.
    let confirm = () => {};
    const held = new Promise<void>((resolve) => {
      confirm = resolve;
    });
    let reached = () => {};
    const changing = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const change = db.transaction(async (tx) => {
      await tx.update(account).set({ password: newHash }).where(credential);
      await tx.delete(session).where(eq(session.userId, person.id));
      reached();
      await held;
    });
    await changing;

    // Someone signs in with the previous password: the database still shows the previous one, so
    // the check passes and the session is born after the change deleted the others.
    const attempt = service.signIn({ email: person.email, password: OLD_PASSWORD }, new Headers());
    await expect.poll(() => sessionsOf(db, person.id), { timeout: 10_000 }).toBe(1);
    confirm();
    await change;

    const { result, responseHeaders } = await attempt;
    expect(result).toEqual({ ok: false, reason: "invalid_credentials" });
    expect(responseHeaders.getSetCookie()).toEqual([]);
    expect(await sessionsOf(db, person.id)).toBe(0);
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });
  });

  it("entradas con la contraseña de antes lanzadas mientras se usa el enlace: ninguna queda dentro", async () => {
    const { person } = await workspaceWith();
    const token = await linkFor(person.email);
    const attempts = Array.from({ length: 6 }, () => signIn(person.email, OLD_PASSWORD));
    await completePasswordReset(db, { token, password: NEW_PASSWORD }, START);
    await Promise.all(attempts);
    // Those that ended before the change were closed by it; the rest did not come to be valid.
    expect(await sessionsOf(db, person.id)).toBe(0);
  });

  it("sirve una sola vez", async () => {
    const { person } = await workspaceWith();
    const token = await linkFor(person.email);
    await completePasswordReset(db, { token, password: NEW_PASSWORD }, START);
    expect(await findPasswordReset(db, token, START)).toBeNull();
    await expectCode(
      completePasswordReset(db, { token, password: "otra clave distinta 33" }, START),
      "not_found",
    );
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });
  });

  it("usado desde dos pestañas a la vez, gana una sola", async () => {
    const { person } = await workspaceWith();
    const token = await linkFor(person.email);
    const passwords = ["clave de la pestaña uno 1", "clave de la pestaña dos 2"];
    const results = await Promise.allSettled(
      passwords.map((password) => completePasswordReset(db, { token, password }, START)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const winner = passwords[results.findIndex((r) => r.status === "fulfilled")] ?? "";
    const loser = passwords.find((p) => p !== winner) ?? "";
    expect(await signIn(person.email, winner)).toMatchObject({ ok: true });
    expect(await signIn(person.email, loser)).toMatchObject({ ok: false });
  });

  it("the same link sent many times at once hashes a single password", async () => {
    const { person } = await workspaceWith();
    const token = await linkFor(person.email);
    const hash = vi.spyOn(passwordHash, "hashPassword");
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () =>
          completePasswordReset(db, { token, password: NEW_PASSWORD }, START),
        ),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(hash).toHaveBeenCalledTimes(1);
    } finally {
      hash.mockRestore();
    }
  });

  it("abrir el enlace no lo gasta", async () => {
    const { person } = await workspaceWith();
    const token = await linkFor(person.email);
    for (let i = 0; i < 3; i += 1) {
      expect(await findPasswordReset(db, token, START)).toEqual({ email: person.email });
    }
    await completePasswordReset(db, { token, password: NEW_PASSWORD }, START);
  });

  it("vence a los 30 minutos", async () => {
    const { person } = await workspaceWith();
    const token = await linkFor(person.email);
    const justBefore = new Date(START.getTime() + 30 * MINUTE - 1);
    const atExpiry = new Date(START.getTime() + 30 * MINUTE);
    expect(await findPasswordReset(db, token, justBefore)).not.toBeNull();
    expect(await findPasswordReset(db, token, atExpiry)).toBeNull();
    await expectCode(
      completePasswordReset(db, { token, password: NEW_PASSWORD }, atExpiry),
      "not_found",
    );
    expect(await signIn(person.email, OLD_PASSWORD)).toMatchObject({ ok: true });
  });

  it("una contraseña que no cumple no gasta el enlace", async () => {
    const { person } = await workspaceWith();
    const token = await linkFor(person.email);
    await expectCode(
      completePasswordReset(db, { token, password: "corta" }, START),
      "validation_failed",
    );
    await expectCode(
      completePasswordReset(db, { token, password: "x".repeat(129) }, START),
      "validation_failed",
    );
    expect(await findPasswordReset(db, token, START)).not.toBeNull();
    expect(await signIn(person.email, OLD_PASSWORD)).toMatchObject({ ok: true });
  });

  it("un token inventado, vacío o con otra forma no es de ningún enlace", async () => {
    const { person } = await workspaceWith();
    const token = await linkFor(person.email);
    const hash = sha256(token);
    for (const bad of [
      "",
      "x",
      hash,
      `${token}x`,
      token.slice(0, -1),
      "../login",
      "a".repeat(300),
    ]) {
      expect(await findPasswordReset(db, bad, START)).toBeNull();
      await expectCode(
        completePasswordReset(db, { token: bad, password: NEW_PASSWORD }, START),
        "not_found",
      );
    }
    expect(await findPasswordReset(db, token, START)).not.toBeNull();
  });

  it("levanta el freno de intentos de entrada de esa cuenta", async () => {
    const { person } = await workspaceWith();
    for (let i = 0; i < EMAIL_THROTTLE.maxFailures; i += 1) {
      await countAttempt(db, emailKey(person.email), EMAIL_THROTTLE, new Date());
    }
    expect(await signIn(person.email, OLD_PASSWORD)).toMatchObject({
      ok: false,
      reason: "too_many_attempts",
    });
    const token = await linkFor(person.email);
    await completePasswordReset(db, { token, password: NEW_PASSWORD }, START);
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });
  });

  it("un enlace que llegó por correo deja el correo de la cuenta como comprobado", async () => {
    const { person } = await workspaceWith();
    const token = await linkFor(person.email);
    await completePasswordReset(db, { token, password: NEW_PASSWORD }, START);
    const [row] = await db.select().from(user).where(eq(user.id, person.id));
    expect(row?.emailVerified).toBe(true);
  });

  it("si la cuenta se borró, el enlace se fue con ella", async () => {
    const { person } = await workspaceWith();
    const token = await linkFor(person.email);
    await db.delete(member).where(eq(member.userId, person.id));
    await db.delete(user).where(eq(user.id, person.id));
    await expectCode(
      completePasswordReset(db, { token, password: NEW_PASSWORD }, START),
      "not_found",
    );
  });
});

describe("enlace generado por un administrador (instalación sin correo)", () => {
  const noMail = { mailConfigured: false, providerConfigured: false, now: START };
  const noMailWithProvider = { ...noMail, providerConfigured: true };
  const PROVIDER_ID = "oidc:https://identidad.example.test";
  const linkIdentity = (userId: string) =>
    db.insert(account).values({ userId, providerId: PROVIDER_ID, accountId: `sub-${userId}` });

  it("lo genera, queda en la auditoría con su autor, y la persona cambia su contraseña", async () => {
    const { workspaceId, owner, ownerActor, person } = await workspaceWith("editor");
    await openSession(db, person.id);
    const created = await createResetLinkAsAdmin(
      db,
      ownerActor,
      { workspaceId, userId: person.id, address: "203.0.113.30" },
      noMail,
    );
    expect(created.email).toBe(person.email);
    expect(created.expiresAt.getTime()).toBe(START.getTime() + 30 * MINUTE);
    expect(resetLink(APP_URL, created.token)).toBe(`${APP_URL}/reset-password/${created.token}`);

    const [row] = await db.select().from(passwordReset).where(eq(passwordReset.userId, person.id));
    expect(row).toMatchObject({
      tokenHash: sha256(created.token),
      origin: "admin",
      createdBy: owner.id,
      workspaceId,
    });
    const [audit] = (await auditOf(workspaceId)).filter(
      (r) => r.action === "password_reset.link_created",
    );
    expect(audit).toMatchObject({
      actorId: owner.id,
      entityType: "user",
      entityId: person.id,
      ip: "203.0.113.30",
    });
    expect(audit?.after).toMatchObject({ email: person.email, origin: "admin" });
    expect(JSON.stringify(await auditOf(workspaceId))).not.toContain(created.token);
    // Generating the link changes nothing yet: the password and the sessions stay the same.
    expect(await sessionsOf(db, person.id)).toBe(1);

    const done = await completePasswordReset(
      db,
      { token: created.token, password: NEW_PASSWORD },
      START,
    );
    expect(done).toMatchObject({ origin: "admin", sessionsClosed: 1 });
    expect(await signIn(person.email, NEW_PASSWORD)).toMatchObject({ ok: true });
    const [completed] = (await auditOf(workspaceId)).filter(
      (r) => r.action === "password_reset.completed",
    );
    expect(completed?.after).toMatchObject({ origin: "admin", linkCreatedBy: owner.id });
    // The link did not arrive by email: it does not prove whose mailbox it is.
    const [account] = await db.select().from(user).where(eq(user.id, person.id));
    expect(account?.emailVerified).toBe(false);
  });

  it("solo quien administra miembros, y nunca sobre quien tiene más permisos", async () => {
    const { workspaceId, owner, ownerActor, person } = await workspaceWith("admin");
    const adminActor = actorFromMember({ workspaceId, userId: person.id, role: "admin" });
    const editor = await newPerson();
    const viewer = await newPerson();
    const editorActor = await addMember(db, workspaceId, editor.id, "editor");
    const viewerActor = await addMember(db, workspaceId, viewer.id, "viewer");

    for (const actor of [editorActor, viewerActor]) {
      await expectCode(
        createResetLinkAsAdmin(db, actor, { workspaceId, userId: viewer.id }, noMail),
        "forbidden",
        "missing_permission",
      );
    }
    await expectCode(
      createResetLinkAsAdmin(db, adminActor, { workspaceId, userId: owner.id }, noMail),
      "forbidden",
      "target_exceeds_actor",
    );
    // An administrator can with an editor, and an owner with an administrator.
    await createResetLinkAsAdmin(db, adminActor, { workspaceId, userId: editor.id }, noMail);
    await createResetLinkAsAdmin(db, ownerActor, { workspaceId, userId: person.id }, noMail);
    expect(await db.select().from(passwordReset)).not.toHaveLength(0);
  });

  it("nadie se genera un enlace a sí mismo", async () => {
    const { workspaceId, owner, ownerActor } = await workspaceWith();
    await expectCode(
      createResetLinkAsAdmin(db, ownerActor, { workspaceId, userId: owner.id }, noMail),
      "forbidden",
      "self_target",
    );
  });

  it("con correo configurado este camino está cerrado", async () => {
    const { workspaceId, ownerActor, person } = await workspaceWith();
    await expectCode(
      createResetLinkAsAdmin(
        db,
        ownerActor,
        { workspaceId, userId: person.id },
        { ...noMail, mailConfigured: true },
      ),
      "forbidden",
      "mail_configured",
    );
    expect(
      await db.select().from(passwordReset).where(eq(passwordReset.userId, person.id)),
    ).toHaveLength(0);
  });

  it("a quien puede entrar con el proveedor de identidad no se le genera enlace", async () => {
    // That person does not need the password to sign in. If an administrator changed it, they would
    // keep signing in with the provider without noticing anything, and the administrator would keep
    // a password of their account for when they have more permissions or join another workspace.
    const { workspaceId, ownerActor, person } = await workspaceWith();
    const linked = await newPerson();
    const verified = await newPerson();
    await addMember(db, workspaceId, linked.id, "viewer");
    await addMember(db, workspaceId, verified.id, "viewer");
    await linkIdentity(linked.id);
    // With the email checked, the provider links them without asking for the password.
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, verified.id));

    for (const target of [linked, verified]) {
      await expectCode(
        createResetLinkAsAdmin(
          db,
          ownerActor,
          { workspaceId, userId: target.id },
          noMailWithProvider,
        ),
        "forbidden",
        "signs_in_with_provider",
      );
    }
    expect(await db.select().from(passwordReset)).toHaveLength(0);
    const everyone = [person.id, linked.id, verified.id];
    const offered = await listResettableMembers(
      db,
      ownerActor,
      workspaceId,
      everyone,
      noMailWithProvider,
    );
    expect([...offered]).toEqual([person.id]);

    // Whoever only signs in with a password does receive their link, also with a provider
    // configured.
    await createResetLinkAsAdmin(
      db,
      ownerActor,
      { workspaceId, userId: person.id },
      noMailWithProvider,
    );
    // Without a configured provider, those identities let nobody in: the password is their only
    // path and the link can be generated for them.
    const withoutProvider = await listResettableMembers(
      db,
      ownerActor,
      workspaceId,
      everyone,
      noMail,
    );
    expect([...withoutProvider].sort()).toEqual([...everyone].sort());
    await createResetLinkAsAdmin(db, ownerActor, { workspaceId, userId: linked.id }, noMail);
  });

  it("a quien no administra miembros no se le dice si la persona entra con el proveedor", async () => {
    const { workspaceId, person } = await workspaceWith();
    const linked = await newPerson();
    await addMember(db, workspaceId, linked.id, "viewer");
    await linkIdentity(linked.id);
    const viewer = actorFromMember({ workspaceId, userId: person.id, role: "viewer" });
    await expectCode(
      createResetLinkAsAdmin(db, viewer, { workspaceId, userId: linked.id }, noMailWithProvider),
      "forbidden",
      "missing_permission",
    );
  });

  it("quien no es miembro del espacio, o un identificador mal formado, no existe", async () => {
    const { workspaceId, ownerActor } = await workspaceWith();
    const stranger = await newPerson();
    for (const userId of [stranger.id, "no-es-un-identificador", ""]) {
      await expectCode(
        createResetLinkAsAdmin(db, ownerActor, { workspaceId, userId }, noMail),
        "not_found",
      );
    }
    // Whoever does not administer members gets the same answer, whether the person exists or not.
    const outsider: Actor = actorFromMember({ workspaceId, userId: stranger.id, role: "owner" });
    await expectCode(
      createResetLinkAsAdmin(db, outsider, { workspaceId, userId: stranger.id }, noMail),
      "forbidden",
      "not_member",
    );
  });

  it("se decide con el rol de ahora, no con el que traía la petición", async () => {
    const { workspaceId, ownerActor, person } = await workspaceWith("admin");
    const staleAdmin = actorFromMember({ workspaceId, userId: person.id, role: "admin" });
    const target = await newPerson();
    await addMember(db, workspaceId, target.id, "viewer");
    await db
      .update(member)
      .set({ role: "viewer" })
      .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, person.id)));
    await expectCode(
      createResetLinkAsAdmin(db, staleAdmin, { workspaceId, userId: target.id }, noMail),
      "forbidden",
      "missing_permission",
    );
    await createResetLinkAsAdmin(db, ownerActor, { workspaceId, userId: target.id }, noMail);
  });

  it("administrar un espacio no sirve para entrar a otro", async () => {
    const { workspaceId, owner, ownerActor, person } = await workspaceWith();
    const elsewhere = await newWorkspace();
    const otherOwner = await newPerson();
    await addMember(db, elsewhere, otherOwner.id, "owner");
    await addMember(db, elsewhere, person.id, "viewer");

    // The person is also in a workspace where whoever asks is nobody.
    await expectCode(
      createResetLinkAsAdmin(db, ownerActor, { workspaceId, userId: person.id }, noMail),
      "forbidden",
      "member_of_other_workspace",
    );
    // Not even if there they are only a viewer.
    await addMember(db, elsewhere, owner.id, "viewer");
    await expectCode(
      createResetLinkAsAdmin(db, ownerActor, { workspaceId, userId: person.id }, noMail),
      "forbidden",
      "member_of_other_workspace",
    );
    // Not even if there they administer but the person has more permissions than them.
    await db
      .update(member)
      .set({ role: "admin" })
      .where(and(eq(member.workspaceId, elsewhere), eq(member.userId, owner.id)));
    await db
      .update(member)
      .set({ role: "owner" })
      .where(and(eq(member.workspaceId, elsewhere), eq(member.userId, person.id)));
    await expectCode(
      createResetLinkAsAdmin(db, ownerActor, { workspaceId, userId: person.id }, noMail),
      "forbidden",
      "member_of_other_workspace",
    );
    // When they can with the person in all their workspaces, yes.
    await db
      .update(member)
      .set({ role: "editor" })
      .where(and(eq(member.workspaceId, elsewhere), eq(member.userId, person.id)));
    const created = await createResetLinkAsAdmin(
      db,
      ownerActor,
      { workspaceId, userId: person.id },
      noMail,
    );
    await completePasswordReset(db, { token: created.token, password: NEW_PASSWORD }, START);
    // The change is noted in the person's two workspaces.
    for (const id of [workspaceId, elsewhere]) {
      const rows = (await auditOf(id)).filter((r) => r.action === "password_reset.completed");
      expect(rows).toHaveLength(1);
    }
    // A deleted workspace does not count: it no longer gives access to anyone.
    const gone = await newWorkspace();
    await addMember(db, gone, person.id, "owner");
    await db.update(workspace).set({ deletedAt: new Date() }).where(eq(workspace.id, gone));
    await createResetLinkAsAdmin(db, ownerActor, { workspaceId, userId: person.id }, noMail);
  });

  it("la pantalla ofrece el botón solo para quienes se puede", async () => {
    const { workspaceId, owner, ownerActor, person } = await workspaceWith("admin");
    const adminActor = actorFromMember({ workspaceId, userId: person.id, role: "admin" });
    const editor = await newPerson();
    const shared = await newPerson();
    await addMember(db, workspaceId, editor.id, "editor");
    await addMember(db, workspaceId, shared.id, "viewer");
    const elsewhere = await newWorkspace();
    await addMember(db, elsewhere, shared.id, "viewer");
    const everyone = [owner.id, person.id, editor.id, shared.id];

    const forOwner = await listResettableMembers(db, ownerActor, workspaceId, everyone, noMail);
    expect([...forOwner].sort()).toEqual([person.id, editor.id].sort());
    const forAdmin = await listResettableMembers(db, adminActor, workspaceId, everyone, noMail);
    expect([...forAdmin]).toEqual([editor.id]);
    const editorActor = actorFromMember({ workspaceId, userId: editor.id, role: "editor" });
    expect((await listResettableMembers(db, editorActor, workspaceId, everyone, noMail)).size).toBe(
      0,
    );
    expect((await listResettableMembers(db, ownerActor, workspaceId, [], noMail)).size).toBe(0);
  });

  describe("el enlace vale mientras quien lo generó siga pudiendo", () => {
    async function generated() {
      const base = await workspaceWith("admin");
      const target = await newPerson();
      await addMember(db, base.workspaceId, target.id, "viewer");
      const adminActor = actorFromMember({
        workspaceId: base.workspaceId,
        userId: base.person.id,
        role: "admin",
      });
      const created = await createResetLinkAsAdmin(
        db,
        adminActor,
        { workspaceId: base.workspaceId, userId: target.id },
        noMail,
      );
      expect(await findPasswordReset(db, created.token, START)).not.toBeNull();
      return { ...base, admin: base.person, target, token: created.token };
    }
    const dead = async (token: string) => {
      expect(await findPasswordReset(db, token, START)).toBeNull();
      await expectCode(
        completePasswordReset(db, { token, password: NEW_PASSWORD }, START),
        "not_found",
      );
    };

    it("deja de servir si a quien lo generó lo quitan del espacio", async () => {
      const { workspaceId, admin, target, token } = await generated();
      await db
        .delete(member)
        .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, admin.id)));
      await dead(token);
      expect(await signIn(target.email, OLD_PASSWORD)).toMatchObject({ ok: true });
    });

    it("deja de servir si a quien lo generó le bajan el rol", async () => {
      const { workspaceId, admin, token } = await generated();
      await db
        .update(member)
        .set({ role: "editor" })
        .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, admin.id)));
      await dead(token);
    });

    it("deja de servir si se borra la cuenta de quien lo generó", async () => {
      const { admin, token } = await generated();
      await db.delete(member).where(eq(member.userId, admin.id));
      await db.delete(user).where(eq(user.id, admin.id));
      await dead(token);
    });

    it("deja de servir si a la persona la suben por encima de quien lo generó", async () => {
      const { workspaceId, target, token } = await generated();
      await db
        .update(member)
        .set({ role: "owner" })
        .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, target.id)));
      await dead(token);
    });

    it("deja de servir si la persona entra a un espacio que quien lo generó no administra", async () => {
      const { target, token } = await generated();
      const elsewhere = await newWorkspace();
      await addMember(db, elsewhere, target.id, "viewer");
      await dead(token);
    });

    it("deja de servir si la persona ya puede entrar con el proveedor de identidad", async () => {
      const { target, token } = await generated();
      await linkIdentity(target.id);
      await dead(token);
      // On an installation without a provider that identity does not let in: the link stays valid.
      const setup = { providerConfigured: false };
      expect(await findPasswordReset(db, token, START, setup)).not.toBeNull();
      await completePasswordReset(db, { token, password: NEW_PASSWORD }, START, setup);
    });

    it("deja de servir si a la persona la quitan del espacio desde el que se generó", async () => {
      const { workspaceId, target, token } = await generated();
      await db
        .delete(member)
        .where(and(eq(member.workspaceId, workspaceId), eq(member.userId, target.id)));
      await dead(token);
    });
  });
});
