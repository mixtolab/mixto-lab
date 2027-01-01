/**
 * The ways in a person adds to their account and takes away from it (ADR 0383), against a real
 * database: a provider that is connected, one that is removed and the first password of whoever had
 * none. They show what each one asks for, that nobody is left without a way in and that each one
 * leaves its row in the audit. The people, emails and keys are made up.
 */
import { createLogger } from "@mixto/core";
import { account, auditLog, type Database, session } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addMember, insertWorkspace } from "../test-helpers";
import { createOwnPassword, type SessionRef } from "./account";
import { connectIdentity, disconnectProvider } from "./identities";
import { oidcProviderId } from "./oidc";
import { createUserWithIdentity, createUserWithPassword } from "./users";

vi.mock("./password-hash", async (importOriginal) =>
  (await import("./testing/cheap-password-hash")).withCheapCost(await importOriginal()),
);

const ONE = "https://uno.ejemplo.test";
const TWO = "https://dos.ejemplo.test";
const ADDRESS = "203.0.113.7";
const NEW_PASSWORD = "una clave inventada y larga 7";

let t: TestDatabase;
let db: Database;
const deps = () => ({ db, logger: createLogger({ level: "error", sink: () => {} }) });
beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});

let counter = 0;
/** Somebody of a workspace, with a password or with the provider `ONE` only. */
async function someone(way: "password" | "provider") {
  counter += 1;
  const data = { email: `persona${counter}@ejemplo.test`, name: `Persona ${counter}` };
  const { id } =
    way === "password"
      ? await createUserWithPassword(db, { ...data, password: "la clave de siempre 0001" })
      : await createUserWithIdentity(db, {
          ...data,
          emailVerified: true,
          identity: { providerId: oidcProviderId(ONE), sub: `uno-${counter}` },
        });
  const workspaceId = await insertWorkspace(db, `formas-${counter}`, "XTS");
  await addMember(db, workspaceId, id, "viewer");
  return { id, workspaceId, email: data.email, sub: `uno-${counter}` };
}

/** A session of theirs, that identified itself again just now or never did. */
async function sessionOf(userId: string, { identified = true } = {}): Promise<SessionRef> {
  counter += 1;
  const [row] = await db
    .insert(session)
    .values({
      userId,
      token: `token-inventado-${counter}`,
      expiresAt: new Date(Date.now() + 3_600_000),
      identifiedAt: identified ? sql`now()` : null,
    })
    .returning({ id: session.id, token: session.token });
  if (!row) throw new Error("no session");
  return { userId, sessionId: row.id, sessionToken: row.token };
}

const waysOf = async (userId: string) =>
  (
    await db
      .select({ provider: account.providerId })
      .from(account)
      .where(eq(account.userId, userId))
  )
    .map((row) => row.provider)
    .sort();
const auditOf = (workspaceId: string) =>
  db
    .select({ action: auditLog.action, actorId: auditLog.actorId, after: auditLog.after })
    .from(auditLog)
    .where(eq(auditLog.workspaceId, workspaceId));
const sessionsOf = async (userId: string) =>
  (await db.select({ id: session.id }).from(session).where(eq(session.userId, userId))).map(
    (row) => row.id,
  );

describe("connecting a provider", () => {
  const two = (sub: string) => ({ providerId: oidcProviderId(TWO), sub });

  it("adds it to the account and says so in the audit, once", async () => {
    const person = await someone("password");
    const here = await sessionOf(person.id);
    expect(await connectIdentity(deps(), here, two("dos-a"), ADDRESS)).toEqual({ ok: true });
    expect(await connectIdentity(deps(), here, two("dos-a"), ADDRESS)).toEqual({ ok: true });
    expect(await waysOf(person.id)).toEqual(["credential", oidcProviderId(TWO)]);
    expect(await auditOf(person.workspaceId)).toEqual([
      {
        action: "account.provider_connected",
        actorId: person.id,
        after: { email: person.email, provider: TWO },
      },
    ]);
  });

  it("neither takes it from somebody else nor adds a second one of the same provider", async () => {
    const [first, second] = [await someone("password"), await someone("password")];
    await connectIdentity(deps(), await sessionOf(first.id), two("dos-b"), null);
    const theirs = await sessionOf(second.id);
    expect(await connectIdentity(deps(), theirs, two("dos-b"), null)).toEqual({
      ok: false,
      reason: "taken",
    });
    await connectIdentity(deps(), theirs, two("dos-c"), null);
    expect(await connectIdentity(deps(), theirs, two("dos-d"), null)).toEqual({
      ok: false,
      reason: "has_another",
    });
  });

  it("does nothing if the session that left for the provider is no longer open", async () => {
    const person = await someone("password");
    const here = await sessionOf(person.id);
    await db.delete(session).where(eq(session.id, here.sessionId));
    expect(await connectIdentity(deps(), here, two("dos-e"), null)).toEqual({
      ok: false,
      reason: "session_closed",
    });
    expect(await waysOf(person.id)).toEqual(["credential"]);
  });
});

describe("removing a provider", () => {
  it("asks to identify again, and then removes it and closes the other sessions", async () => {
    const person = await someone("provider");
    await createOwnPassword(deps(), {
      ...(await sessionOf(person.id)),
      newPassword: NEW_PASSWORD,
      address: null,
    });
    const unknown = await sessionOf(person.id, { identified: false });
    expect(await disconnectProvider(deps(), unknown, ONE, [ONE], null)).toEqual({
      ok: false,
      reason: "identify_first",
    });
    const here = await sessionOf(person.id);
    expect(await disconnectProvider(deps(), here, ONE, [ONE], ADDRESS)).toEqual({
      ok: true,
      sessionsClosed: 2,
    });
    expect(await waysOf(person.id)).toEqual(["credential"]);
    expect(await sessionsOf(person.id)).toEqual([here.sessionId]);
    expect((await auditOf(person.workspaceId)).at(-1)).toEqual({
      action: "account.provider_removed",
      actorId: person.id,
      after: { email: person.email, provider: ONE, sessionsClosed: 2 },
    });
  });

  it("never the only way in: one the installation no longer has does not count", async () => {
    const person = await someone("provider");
    const here = await sessionOf(person.id);
    const remove = (active: string[]) => disconnectProvider(deps(), here, ONE, active, null);
    const onlyWayIn = { ok: false, reason: "only_way_in" };
    expect(await remove([ONE, TWO])).toEqual(onlyWayIn);
    await connectIdentity(
      deps(),
      here,
      { providerId: oidcProviderId(TWO), sub: `dos-${person.sub}` },
      null,
    );
    expect(await remove([ONE])).toEqual(onlyWayIn);
    expect(await remove([ONE, TWO])).toEqual({ ok: true, sessionsClosed: 0 });
    expect(await waysOf(person.id)).toEqual([oidcProviderId(TWO)]);
  });

  it("leaves the accounts of the others alone", async () => {
    const [person, other] = [await someone("password"), await someone("provider")];
    const here = await sessionOf(person.id);
    expect(await disconnectProvider(deps(), here, ONE, [ONE], null)).toEqual({
      ok: true,
      sessionsClosed: 0,
    });
    expect(await waysOf(other.id)).toEqual([oidcProviderId(ONE)]);
  });
});

describe("the first password of whoever signs in with a provider", () => {
  const create = (who: SessionRef) =>
    createOwnPassword(deps(), { ...who, newPassword: NEW_PASSWORD, address: ADDRESS });

  it("asks to identify again, and is created once, without the password in the audit", async () => {
    const person = await someone("provider");
    const unknown = await sessionOf(person.id, { identified: false });
    expect(await create(unknown)).toEqual({ ok: false, reason: "identify_first" });
    const here = await sessionOf(person.id);
    expect(await create(here)).toMatchObject({ ok: true });
    expect(await create(here)).toEqual({ ok: false, reason: "has_password" });
    expect(await waysOf(person.id)).toEqual(["credential", oidcProviderId(ONE)]);
    expect(await auditOf(person.workspaceId)).toEqual([
      {
        action: "account.password_created",
        actorId: person.id,
        after: { email: person.email },
      },
    ]);
  });
});
