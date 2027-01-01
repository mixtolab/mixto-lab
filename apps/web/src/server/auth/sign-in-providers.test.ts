/**
 * Several identity providers at once (ADR 0383), against a real database and made-up providers that
 * answer as Google and Apple document: signing in, connecting one, accepting an invitation and
 * creating the first account.
 */
import { createLogger } from "@mixto/core";
import { account, type Database, invitation, member, signInProvider, user } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createInvitation } from "../invitations";
import { insertUser } from "../test-helpers";
import { createOwnPassword, reidentifyWithPassword, type SessionRef } from "./account";
import { expectReturn, leaveReturn, readWaiting, takeReturn } from "./browser-handoff";
import { createFlowBox } from "./flow-box";
import { disconnectProvider } from "./identities";
import { createPasses } from "./pass-cookies";
import type { FakePerson } from "./testing/fake-oidc-provider";
import {
  APP_URL,
  type FakeProviders,
  type Installation,
  installation,
  PASSWORD,
  startFakeProviders,
  withoutPassword,
} from "./testing/providers";

vi.mock("./password-hash", async (importOriginal) =>
  (await import("./testing/cheap-password-hash")).withCheapCost(await importOriginal()),
);

const GOOGLE = "oidc:https://accounts.google.com";
let t: TestDatabase;
let db: Database;
let fakes: FakeProviders;
let here: Installation;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  fakes = await startFakeProviders();
});
afterAll(async () => {
  await Promise.all(Object.values(fakes).map((fake) => fake.close()));
  await t.drop();
});
beforeEach(async () => {
  for (const fake of Object.values(fakes)) fake.reset();
  await db.delete(signInProvider);
  here = await installation(db, fakes);
});

let counter = 0;
const atProvider = (email: string, changes: Partial<FakePerson> = {}): FakePerson => {
  counter += 1;
  return { sub: `sub-${counter}`, email, emailVerified: true, name: "Ana de Google", ...changes };
};
const verified = () =>
  db.update(user).set({ emailVerified: true }).where(eq(user.id, here.owner.userId));

type Browser = SessionRef & { headers: Headers };

/** Who a browser is after a response that left cookies. */
async function withCookies(responseHeaders: Headers): Promise<Browser> {
  const cookie = responseHeaders
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  const headers = new Headers({ cookie });
  const presented = await here.service.readSession(headers);
  if (!presented) throw new Error("no session");
  const { user: person, session } = presented.current;
  return { userId: person.id, sessionId: session.id, sessionToken: presented.token, headers };
}

/** The owner signed in from a browser of their own. */
const browser = async () =>
  withCookies((await here.service.startSession(here.owner.userId, new Headers())).responseHeaders);

const logger = createLogger({ level: "error", sink: () => {} });

/** The same browser after writing its password again: its session has another token. */
async function identified(who: Browser): Promise<Browser> {
  let left = new Headers();
  const issueSessionCookie = async (token: string) => {
    left = (await here.service.issueSessionCookie(token, new Headers())).responseHeaders;
  };
  const result = await reidentifyWithPassword(
    { db, logger, issueSessionCookie },
    { ...who, currentPassword: PASSWORD },
  );
  expect(result).toEqual({ ok: true });
  return withCookies(left);
}

describe("signing in with Google and with Apple", () => {
  it("each one returns to its own address and gets in who has that email here", async () => {
    await here.setUp("google");
    await here.setUp("apple");
    await verified();
    for (const id of ["google", "apple"] as const) {
      // Both document that theirs may come as text.
      const person = atProvider(here.owner.email, { emailVerified: "true" });
      expect(await here.arrive(id, person, { next: "/w/demo" })).toEqual({
        kind: "signed_in",
        userId: here.owner.userId,
        next: "/w/demo",
        linked: true,
      });
      expect(fakes[id].tokenRequests.at(-1)?.params.redirect_uri).toBe(
        `${APP_URL}/api/auth/oidc/callback/${id}`,
      );
    }
    expect(await here.identitiesOf(here.owner.userId)).toHaveLength(2);
  });

  it("Google is asked to let choose the account, and Apple for a form and without PKCE", async () => {
    await here.setUp("google");
    await here.setUp("apple");
    const asked = async (id: string) =>
      new URL((await (await here.provider(id)).oidc.begin("/")).redirectTo).searchParams;
    const google = await asked("google");
    expect(google.get("prompt")).toBe("select_account");
    expect(google.get("code_challenge_method")).toBe("S256");
    const apple = await asked("apple");
    expect(apple.get("response_mode")).toBe("form_post");
    expect(apple.has("code_challenge")).toBe(false);
    expect(apple.get("nonce")).toMatch(/^[\w-]{20,}$/);
  });

  it("what one of them started is not finished by another", async () => {
    await here.setUp("google");
    await here.setUp("other");
    const google = (await here.provider("google")).oidc;
    const other = (await here.provider("other")).oidc;
    const started = await google.begin("/w/demo");
    const params = fakes.google.authorize(
      started.redirectTo,
      atProvider("x@ejemplo.test"),
    ).searchParams;
    const back = { params, flowCookie: started.flowCookie, request: {} };
    expect(await other.complete(back)).toMatchObject({ kind: "rejected", reason: "flow_invalid" });
    expect(fakes.other.tokenRequests).toHaveLength(1); // That of trying its keys.
  });

  it("whoever has no account is told with which one they arrived, and none is created", async () => {
    await here.setUp("google");
    const before = (await db.select().from(user)).length;
    const result = await here.finish("google", atProvider("nadie@ejemplo.test"));
    expect(result.location).toBe("/login?error=oidc_no_account");
    expect(result.sessionCookies).toEqual([]);
    const pass = result.cookies.find((cookie) => cookie.name.includes("stranger"));
    expect(await here.passes.read("stranger", pass?.value)).toEqual({
      provider: "google",
      email: "nadie@ejemplo.test",
    });
    expect(await db.select().from(user)).toHaveLength(before);
    // Nor does the log say who it was.
    expect(here.logs.join("\n")).not.toContain("nadie@ejemplo.test");
  });

  it("identifying again with them only counts for whoever has no password here", async () => {
    await here.setUp("google");
    await verified();
    const person = atProvider(here.owner.email);
    await here.arrive("google", person);
    const { userId, sessionId } = await browser();
    const reauth = { userId, sessionId };
    expect(await here.arrive("google", person, { reauth })).toMatchObject({
      kind: "rejected",
      reason: "reauth_unproven",
    });
    await withoutPassword(db, userId);
    expect(await here.arrive("google", person, { reauth })).toMatchObject({
      kind: "reidentified",
      userId,
      sessionId,
    });
    // And never with the account of somebody else.
    expect(await here.arrive("google", atProvider("otra@ejemplo.test"), { reauth })).toMatchObject({
      reason: "reauth_other_person",
    });
  });

  it("one whose secret no longer opens does not take the others with it", async () => {
    await here.setUp("google");
    await here.setUp("other");
    await db
      .update(signInProvider)
      .set({ secretSealed: "mxs1.k0.ilegible" })
      .where(eq(signInProvider.kind, "google"));
    expect((await here.providers()).map(({ id }) => id)).toEqual(["other"]);
    expect(here.logs.join("\n")).toContain('"auth.provider_unreadable"');
  });
});

describe("accepting an invitation with a provider", () => {
  async function invited(email: string) {
    const { token } = await createInvitation(db, here.owner, {
      workspaceId: here.workspaceId,
      email,
      role: "editor",
    });
    return token;
  }

  it("creates the account of the invited email, without a password, and that account gets in later", async () => {
    await here.setUp("google");
    const token = await invited("beto@ejemplo.test");
    // Google knows them by another email: whoever has the link is who was invited.
    const person = atProvider("beto.personal@ejemplo.test", { name: "Beto Prueba" });
    const result = await here.finish("google", person, { purpose: { kind: "invite", token } });
    expect(result.location).toMatch(/^\/w\/huerto-/);
    expect(result.sessionCookies.length).toBeGreaterThan(0);
    const [created] = await db.select().from(user).where(eq(user.email, "beto@ejemplo.test"));
    expect(created).toMatchObject({ name: "Beto Prueba", emailVerified: false });
    const ways = await db
      .select()
      .from(account)
      .where(eq(account.userId, created?.id ?? ""));
    expect(ways).toMatchObject([{ providerId: GOOGLE, password: null }]);
    const roles = await db
      .select()
      .from(member)
      .where(eq(member.userId, created?.id ?? ""));
    expect(roles).toMatchObject([{ role: "editor" }]);
    expect(await here.arrive("google", person)).toMatchObject({
      kind: "signed_in",
      userId: created?.id,
    });
  });

  it("an account that is already somebody's here does not take it, and the invitation stays", async () => {
    await here.setUp("google");
    await verified();
    const person = atProvider(here.owner.email);
    await here.arrive("google", person);
    const token = await invited("carla@ejemplo.test");
    const result = await here.finish("google", person, {
      purpose: { kind: "invite", token },
      next: `/invite/${token}`,
    });
    expect(result.location).toBe(`/invite/${token}?error=oidc_taken`);
    expect(result.sessionCookies).toEqual([]);
    expect(await db.select().from(user).where(eq(user.email, "carla@ejemplo.test"))).toEqual([]);
    const pending = await db
      .select()
      .from(invitation)
      .where(eq(invitation.email, "carla@ejemplo.test"));
    expect(pending).toMatchObject([{ acceptedAt: null }]);
  });
});

describe("the first account of an installation", () => {
  it("leaves the confirmed identity sealed for the screen that finishes it, and creates nothing", async () => {
    await here.setUp("google");
    const before = (await db.select().from(user)).length;
    const purpose = { kind: "setup" } as const;
    const result = await here.finish("google", atProvider("nueva@ejemplo.test"), {
      purpose,
      next: "/setup",
    });
    expect(result).toMatchObject({ location: "/setup", sessionCookies: [] });
    const pass = result.cookies.find((cookie) => cookie.name.includes("setup"));
    expect(await here.passes.read("setup", pass?.value)).toMatchObject({
      provider: "google",
      providerId: GOOGLE,
      email: "nueva@ejemplo.test",
      name: "Ana de Google",
    });
    expect(await db.select().from(user)).toHaveLength(before);
    // An email the provider did not check is not the one of an owner.
    const unchecked = atProvider("nueva@ejemplo.test", { emailVerified: false });
    const refused = await here.finish("google", unchecked, { purpose, next: "/setup" });
    expect(refused.location).toBe("/setup?error=oidc_email");
  });

  it("what is left for the next screen expires, and one does not serve as another", async () => {
    let now = new Date("2026-12-31T12:00:00Z");
    const passes = createPasses(createFlowBox("p".repeat(40)), { secure: true, now: () => now });
    const value = { provider: "google", email: "x@ejemplo.test" };
    const { value: cookie } = await passes.leave("stranger", value);
    expect(cookie).not.toContain("ejemplo");
    expect(await passes.read("stranger", cookie)).toEqual(value);
    expect(await passes.read("setup", cookie)).toBeNull();
    expect(await passes.read("stranger", `${cookie}x`)).toBeNull();
    now = new Date("2026-12-31T12:10:01Z");
    expect(await passes.read("stranger", cookie)).toBeNull();
  });
});

describe("the accounts a person signs in with", () => {
  const connect = (who: Browser, id: string, person: FakePerson) =>
    here.finish(id, person, {
      purpose: { kind: "connect", userId: who.userId, sessionId: who.sessionId },
      next: "/account",
      headers: who.headers,
    });

  it("one is connected with any email, only to the session that asked, and never one of another person", async () => {
    await here.setUp("google");
    const who = await browser();
    const person = atProvider("otro-correo@ejemplo.test");
    // Another browser brings the same return: it is not the session that asked for it.
    const stranger = await connect({ ...who, headers: new Headers() }, "google", person);
    expect(stranger.location).toBe("/account?connect=failed");
    expect(await here.identitiesOf(who.userId)).toEqual([]);

    expect((await connect(who, "google", person)).location).toBe("/account");
    expect(await here.identitiesOf(who.userId)).toEqual([GOOGLE]);
    expect((await connect(who, "google", atProvider("z@ejemplo.test"))).location).toBe(
      "/account?connect=has_another",
    );
    const other = await insertUser(db, `beto-${here.workspaceId}@ejemplo.test`);
    await db
      .insert(account)
      .values({ userId: other.id, providerId: GOOGLE, accountId: "sub-de-beto" });
    await db.delete(account).where(eq(account.accountId, person.sub));
    const taken = await connect(who, "google", { ...person, sub: "sub-de-beto" });
    expect(taken.location).toBe("/account?connect=taken");
  });

  it("one is removed after identifying again, closes the other sessions and never leaves without a way in", async () => {
    await here.setUp("google");
    await verified();
    await here.arrive("google", atProvider(here.owner.email));
    let who = await browser();
    const elsewhere = await browser();
    const deps = { db, logger };
    const remove = (active = ["https://accounts.google.com"]) =>
      disconnectProvider(deps, who, "https://accounts.google.com", active, null);
    expect(await remove()).toEqual({ ok: false, reason: "identify_first" });
    who = await identified(who);
    await withoutPassword(db, who.userId);
    expect(await remove()).toEqual({ ok: false, reason: "only_way_in" });
    // Another one that is turned off is not a way in.
    await db
      .insert(account)
      .values({ userId: who.userId, providerId: "oidc:https://otro.test", accountId: "ana" });
    expect(await remove()).toEqual({ ok: false, reason: "only_way_in" });

    const created = await createOwnPassword(deps, {
      ...who,
      newPassword: "otra clave bien larga 2",
      address: null,
    });
    expect(created).toMatchObject({ ok: true, email: here.owner.email });
    expect(await remove()).toMatchObject({ ok: true });
    expect(await here.identitiesOf(who.userId)).toEqual(["oidc:https://otro.test"]);
    expect(await here.service.getSession(elsewhere.headers)).toBeNull();
    expect(await here.service.getSession(who.headers)).not.toBeNull();
    // Whoever has a password changes it with the current one.
    expect(
      await createOwnPassword(deps, { ...who, newPassword: "una tercera clave 3", address: null }),
    ).toEqual({ ok: false, reason: "has_password" });
  });
});

describe("the browser and the window of the desktop app", () => {
  it("the return is left once for the window that waits, and expires with its flow", () => {
    const entry = { target: "https://x.test", provider: "Google", back: "/login", callback: "/c" };
    expectReturn("estado-1", entry, 1_000);
    expect(readWaiting("estado-1", 2_000)).toMatchObject(entry);
    expect(leaveReturn(new URLSearchParams({ state: "de-nadie", code: "x" }), 2_000)).toBe(false);
    expect(takeReturn("estado-1", 2_000)).toBeNull();
    expect(leaveReturn(new URLSearchParams({ state: "estado-1", code: "uno" }), 2_000)).toBe(true);
    // A second one does not take the place of the first.
    leaveReturn(new URLSearchParams({ state: "estado-1", code: "dos" }), 2_000);
    expect(takeReturn("estado-1", 3_000)?.get("code")).toBe("uno");
    expect(takeReturn("estado-1", 3_000)).toBeNull();
    expectReturn("estado-2", entry, 1_000);
    expect(readWaiting("estado-2", 1_000 + 10 * 60_000)).toBeNull();
  });
});
