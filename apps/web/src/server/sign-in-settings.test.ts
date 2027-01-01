/**
 * Setting up what people sign in with from the app (ADR 0383): only the owner does it, the keys are
 * tried before they are saved, the secret does not come out again, and nobody is left without a way in
 * unnoticed. Against a real database and made-up providers.
 */
import { isAppError } from "@mixto/core";
import { account, auditLog, type Database, signInProvider } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPLE_KEY,
  type FakeProviders,
  type Installation,
  installation,
  keysOf,
  startFakeProviders,
  withoutPassword,
} from "./auth/testing/providers";
import {
  listProviderSettings,
  type ProviderInput,
  removeProvider,
  saveProvider,
  setProviderEnabled,
} from "./sign-in-settings";
import { addMember, insertUser } from "./test-helpers";

vi.mock("./auth/password-hash", async (importOriginal) =>
  (await import("./auth/testing/cheap-password-hash")).withCheapCost(await importOriginal()),
);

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
  await db.delete(account);
  here = await installation(db, fakes);
});

const save = (
  kind: "google" | "apple" | "other",
  changes: Partial<ProviderInput> = {},
  confirmed = false,
) =>
  saveProvider(
    here.deps,
    here.owner,
    here.workspaceId,
    kind,
    { ...keysOf(fakes, kind), ...changes },
    confirmed,
  );
const turn = (kind: "google" | "apple" | "other", on: boolean, confirmed = false) =>
  setProviderEnabled(here.deps, here.owner, here.workspaceId, kind, on, confirmed);
const viewOf = async (kind: string) =>
  (await listProviderSettings(db, here.deps.config)).find((one) => one.kind === kind);
const problemOf = (attempt: Promise<unknown>) =>
  attempt.then(
    () => null,
    (error: unknown) => (isAppError(error) ? { code: error.code, ...error.details } : error),
  );

/** Somebody who signs in only with Google. */
async function onlyGoogle(name: string) {
  const email = `${name}-${here.workspaceId}@ejemplo.test`;
  const person = await insertUser(db, email);
  await db.insert(account).values({
    userId: person.id,
    providerId: "oidc:https://accounts.google.com",
    accountId: email,
  });
  return person;
}

describe("setting up a provider", () => {
  it("is only for the owner, in the three things that can be done with it", async () => {
    const other = await insertUser(db, `beto-${here.workspaceId}@ejemplo.test`);
    const admin = await addMember(db, here.workspaceId, other.id, "admin");
    const { deps, workspaceId } = here;
    for (const attempt of [
      () => saveProvider(deps, admin, workspaceId, "google", keysOf(fakes, "google"), false),
      () => setProviderEnabled(deps, admin, workspaceId, "google", false, false),
      () => removeProvider(deps, admin, workspaceId, "google"),
    ]) {
      expect(await problemOf(attempt())).toMatchObject({ code: "forbidden" });
    }
    expect(await db.select().from(signInProvider)).toEqual([]);
  });

  it("the three are tried, saved and on, and their secrets are neither stored readable nor shown", async () => {
    for (const kind of ["google", "apple", "other"] as const) {
      expect(await save(kind)).toEqual({ ok: true });
      expect(await viewOf(kind)).toMatchObject({ source: "app", on: true, people: 0 });
      // It asked for a token with a made-up code: nobody signed in.
      expect(fakes[kind].tokenRequests).toMatchObject([{ clientIdOk: true, secretOk: true }]);
    }
    expect((await here.providers()).map(({ id, name }) => [id, name])).toEqual([
      ["google", "Google"],
      ["apple", "Apple"],
      ["other", "Identidad Ejemplo"],
    ]);
    const secrets = [fakes.google.clientSecret, fakes.other.clientSecret, APPLE_KEY.split("\n")[1]];
    const seen = JSON.stringify([
      await db.select().from(signInProvider),
      await db.select().from(auditLog),
      await listProviderSettings(db, here.deps.config),
      here.logs,
    ]);
    for (const secret of secrets) expect(seen).not.toContain(secret);
    const actions = (await db.select().from(auditLog)).map((row) => row.action);
    expect(actions.filter((one) => one === "sign_in_provider.changed")).toHaveLength(3);
  });

  it("keys that are not good are said on their field and nothing is saved", async () => {
    const cases: [() => Promise<unknown>, string, string][] = [
      [() => save("google", { secret: "otro" }), "secret", "provider_keys"],
      [() => save("google", { clientId: "otro" }), "secret", "provider_keys"],
      [() => save("google", { clientId: " " }), "clientId", "required"],
      [() => save("google", { secret: "" }), "secret", "required"],
      [() => save("apple", { secret: "no es una clave" }), "secret", "appleKey"],
      [() => save("apple", { keyId: "OTRA123456" }), "secret", "provider_keys"],
      [() => save("other", { issuer: "http://otra.ejemplo.test" }), "issuer", "issuerUrl"],
      [() => save("other", { issuer: "http://127.0.0.1:1" }), "issuer", "provider_unreachable"],
      [() => save("other", { name: "" }), "name", "required"],
    ];
    for (const [attempt, field, problem] of cases) {
      expect(await problemOf(attempt()), `${field} ${problem}`).toEqual({
        code: "validation_failed",
        field,
        problem,
      });
    }
    expect(await db.select().from(signInProvider)).toEqual([]);
  });

  it("an address that is not registered there is said before anybody tries to get in", async () => {
    here = await installation(db, fakes, { APP_URL: "https://otra.ejemplo.test" });
    expect(await problemOf(save("google"))).toMatchObject({
      field: "clientId",
      problem: "provider_return_address",
    });
  });

  it("the secret is kept if it is left empty, and only for the same client", async () => {
    await save("other");
    expect(await save("other", { secret: "", name: "Otro nombre" })).toEqual({ ok: true });
    expect(await viewOf("other")).toMatchObject({ name: "Otro nombre", on: true });
    fakes.other.reset();
    // To another address the one that is kept is not sent.
    const elsewhere = { secret: "", issuer: fakes.other.issuer.replace("127.0.0.1", "localhost") };
    expect(await problemOf(save("other", elsewhere))).toMatchObject({ problem: "required" });
    expect(await problemOf(save("other", { secret: "", clientId: "x" }))).toMatchObject({
      problem: "required",
    });
    expect(fakes.other.tokenRequests).toEqual([]);
  });
});

describe("turning a provider off", () => {
  it("says how many are left out before doing it, and does it if it is asked again", async () => {
    await save("google");
    await onlyGoogle("carla");
    expect(await turn("google", false)).toEqual({ ok: false, leavesOut: 1 });
    expect(await viewOf("google")).toMatchObject({ on: true, people: 1 });
    expect(await turn("google", false, true)).toEqual({ ok: true });
    expect(await here.providers()).toEqual([]);
    // The keys are still there: it is turned on without writing them again.
    expect(await turn("google", true)).toEqual({ ok: true });
    expect((await here.providers()).map(({ id }) => id)).toEqual(["google"]);
  });

  it("whoever has another way in does not count", async () => {
    await save("google");
    await save("other");
    const carla = await onlyGoogle("carla");
    await db.insert(account).values({
      userId: carla.id,
      providerId: `oidc:${fakes.other.issuer}`,
      accountId: "carla",
    });
    expect(await turn("google", false)).toEqual({ ok: true });
    // And now the other one is the only one left.
    expect(await turn("other", false)).toEqual({ ok: false, leavesOut: 1 });
  });

  it("nobody takes away their own only way in, also if they insist", async () => {
    await save("google");
    await db.insert(account).values({
      userId: here.owner.userId,
      providerId: "oidc:https://accounts.google.com",
      accountId: "ana",
    });
    await withoutPassword(db, here.owner.userId);
    for (const confirmed of [false, true]) {
      expect(await problemOf(turn("google", false, confirmed))).toMatchObject({
        code: "conflict",
        reason: "own_way_in",
      });
    }
    expect(await viewOf("google")).toMatchObject({ on: true });
  });

  it("is forgotten only when it is off, with its keys", async () => {
    await save("google");
    const remove = () => removeProvider(here.deps, here.owner, here.workspaceId, "google");
    expect(await problemOf(remove())).toMatchObject({ reason: "provider_on" });
    await turn("google", false);
    await remove();
    expect(await db.select().from(signInProvider)).toEqual([]);
    expect(await viewOf("google")).toMatchObject({ source: null, clientId: null });
    const actions = (await db.select().from(auditLog)).map((row) => row.action);
    expect(actions.filter((one) => one === "sign_in_provider.removed")).toHaveLength(1);
  });

  it("with another company's provider in its place, the people of the first one are counted", async () => {
    await save("other");
    const person = await insertUser(db, "dora@ejemplo.test");
    await db.insert(account).values({
      userId: person.id,
      providerId: "oidc:https://la-de-antes.ejemplo.test",
      accountId: "dora",
    });
    // Nobody signs in with the one there is: changing it leaves nobody out.
    expect(await save("other")).toEqual({ ok: true });
    await db.update(signInProvider).set({ issuer: "https://la-de-antes.ejemplo.test" });
    expect(await save("other")).toEqual({ ok: false, leavesOut: 1 });
  });
});

describe("what an installation brings", () => {
  it("what the server's variables say is not changed from the app", async () => {
    here = await installation(db, fakes, {
      OIDC_ISSUER: "https://accounts.google.com/",
      OIDC_CLIENT_ID: "del-servidor",
      OIDC_CLIENT_SECRET: "secreto-del-servidor",
    });
    // It is Google: it takes the place of Google, and the other two are still free.
    expect(await viewOf("google")).toMatchObject({ source: "server", on: true, clientId: null });
    for (const attempt of [() => save("google"), () => turn("google", false)]) {
      expect(await problemOf(attempt())).toMatchObject({ reason: "provider_not_from_app" });
    }
    expect(await save("other")).toEqual({ ok: true });
  });

  it("the Google client it came with is on without a row, and is turned off and on", async () => {
    here = await installation(db, fakes, {
      GOOGLE_CLIENT_ID: fakes.google.clientId,
      GOOGLE_CLIENT_SECRET: fakes.google.clientSecret,
    });
    expect(await viewOf("google")).toMatchObject({ source: "installation", on: true });
    await turn("google", false);
    expect(await here.providers()).toEqual([]);
    expect(await viewOf("google")).toMatchObject({ source: "installation", on: false });
    await turn("google", true);
    expect((await here.providers()).map(({ source }) => source)).toEqual(["installation"]);
    // One written in the app goes before it.
    await save("google");
    expect(await viewOf("google")).toMatchObject({
      source: "app",
      clientId: fakes.google.clientId,
    });
  });

  it("says why Google or Apple cannot be set up on an address they do not take", async () => {
    const impedimentsAt = async (APP_URL: string, DESKTOP_APP: "0" | "1" = "0") =>
      (await listProviderSettings(db, { ...here.deps.config, APP_URL, DESKTOP_APP })).map(
        (one) => one.impediment,
      );
    expect(await impedimentsAt("https://bi.ejemplo.test")).toEqual([null, null, null]);
    expect(await impedimentsAt("http://bi.ejemplo.test")).toEqual(["address", "address", null]);
    expect(await impedimentsAt("https://192.0.2.10")).toEqual(["address", "address", null]);
    expect(await impedimentsAt("https://[2001:db8::1]")).toEqual(["address", "address", null]);
    expect(await impedimentsAt("https://servidor")).toEqual(["address", "address", null]);
    expect(await impedimentsAt("http://localhost:3000")).toEqual([null, "address", null]);
    expect(await impedimentsAt("http://localhost:47600", "1")).toEqual([null, "desktop", null]);
    here = await installation(db, fakes, { APP_URL: "http://bi.ejemplo.test" });
    expect(await problemOf(save("google"))).toMatchObject({ reason: "provider_not_from_app" });
  });
});
