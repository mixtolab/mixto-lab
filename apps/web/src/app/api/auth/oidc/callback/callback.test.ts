/**
 * The returns of the providers set up in the app (ADR 0383): the form Apple comes back with, the
 * address of each one, and the browser and the window of the desktop app. What the flow checks is
 * tested in `server/auth/`; here it is swapped for one that notes what reaches it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const APP_URL = "https://bi.ejemplo.test";
const state = vi.hoisted(() => ({
  desktop: false,
  on: ["google", "apple"],
  jar: new Map<string, string>(),
  set: [] as Array<{ name: string; value: string; maxAge: unknown }>,
  /** What reached the flow. */
  completed: [] as Array<{
    id: string;
    params: string;
    flowCookie: string | undefined;
    name?: string;
  }>,
}));

vi.mock("@/server/config", () => ({ getConfig: () => ({ LOG_LEVEL: "error", APP_URL }) }));
vi.mock("@/server/db", () => ({ getDb: () => ({}) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = state.jar.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string, attributes: { maxAge?: number }) => {
      state.set.push({ name, value, maxAge: attributes.maxAge });
    },
  }),
}));
vi.mock("@/server/auth/instance", async () => {
  const { createPasses } = await vi.importActual<typeof import("@/server/auth/pass-cookies")>(
    "@/server/auth/pass-cookies",
  );
  const { createFlowBox } =
    await vi.importActual<typeof import("@/server/auth/flow-box")>("@/server/auth/flow-box");
  const passes = createPasses(createFlowBox("p".repeat(40)), { secure: false });
  const providerOf = (id: string) => ({
    id,
    oidc: {
      // The cookie of these tests is the state itself.
      stateOf: async (cookie: string | undefined) => cookie ?? null,
      complete: async (input: {
        params: URLSearchParams;
        flowCookie: string | undefined;
        name?: string;
      }) => {
        const { flowCookie, name } = input;
        state.completed.push({
          id,
          params: input.params.toString(),
          flowCookie,
          ...(name ? { name } : {}),
        });
        return { kind: "rejected", reason: "no_account", next: "/", email: "x@ejemplo.test" };
      },
    },
  });
  return {
    addressOfRequest: () => null,
    getAuthService: () => ({}),
    getPasses: () => passes,
    getSignInProviders: async () => state.on.map(providerOf),
    getSignInProvider: async (id: string) => (state.on.includes(id) ? providerOf(id) : null),
    inDesktopApp: () => state.desktop,
    usesSecureCookies: () => false,
  };
});

const { NextRequest } = await import("next/server");
const { GET, POST } = await import("./[provider]/route");
const { GET: wait } = await import("../wait/route");
const { expectReturn, readWaiting } = await import("@/server/auth/browser-handoff");

const addressOf = (provider: string) => `${APP_URL}/api/auth/oidc/callback/${provider}`;
const at = (provider: string) => ({ params: Promise.resolve({ provider }) });
const comeBack = (provider: string, query: string) =>
  GET(new NextRequest(`${addressOf(provider)}?${query}`), at(provider));
const submit = (provider: string, fields: Record<string, string>) =>
  POST(
    new NextRequest(addressOf(provider), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    }),
    at(provider),
  );

beforeEach(() => {
  state.desktop = false;
  state.on = ["google", "apple"];
  state.jar.clear();
  state.set.length = 0;
  state.completed.length = 0;
});

describe("the return of each provider", () => {
  it("reaches the flow of the one in its address, and no other exists", async () => {
    state.jar.set("mixto.oidc_flow", "uno");
    const response = await comeBack("google", "code=abc&state=uno");
    expect(response.headers.get("location")).toBe(`${APP_URL}/login?error=oidc_no_account`);
    expect(state.completed).toEqual([
      { id: "google", params: "code=abc&state=uno", flowCookie: "uno" },
    ]);
    for (const provider of ["other", "server", "facebook"]) {
      expect((await comeBack(provider, "code=abc&state=uno")).status).toBe(404);
    }
    expect(state.completed).toHaveLength(1);
  });

  it("Apple's form becomes an address, and the name travels sealed and apart", async () => {
    const response = await submit("apple", {
      code: "abc",
      state: "uno",
      user: JSON.stringify({ name: { firstName: "Ana", lastName: "Prueba" }, email: "a@b.test" }),
      next: "https://otro.test",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${addressOf("apple")}?code=abc&state=uno`);
    // It lets nobody in: the flow is only looked at on the address, with its cookie.
    expect(state.completed).toEqual([]);
    const [pass] = state.set;
    expect(pass?.name).toBe("mixto.sign_in_name");
    expect(pass?.value).not.toContain("Ana");

    state.jar.set("mixto.sign_in_name", pass?.value ?? "");
    state.jar.set("mixto.oidc_flow", "uno");
    await comeBack("apple", "code=abc&state=uno");
    expect(state.completed[0]).toMatchObject({ id: "apple", name: "Ana Prueba" });
    expect(state.set.at(-1)).toMatchObject({ name: "mixto.sign_in_name", value: "", maxAge: 0 });
    // The name of one flow is not that of another.
    await comeBack("apple", "code=abc&state=dos");
    expect(state.completed[1]).not.toHaveProperty("name");
  });

  it("only Apple comes back with a form, and an odd one brings nothing", async () => {
    expect((await submit("google", { code: "abc", state: "uno" })).status).toBe(404);
    for (const user of ["{", "null", '{"name":null}', '{"name":{"firstName":7}}']) {
      const response = await submit("apple", {
        state: "uno",
        error: "user_cancelled_authorize",
        user,
      });
      expect(response.headers.get("location")).toBe(
        `${addressOf("apple")}?state=uno&error=user_cancelled_authorize`,
      );
    }
    const huge = await submit("apple", { code: "a".repeat(20_000) });
    expect(huge.headers.get("location")).toBe(`${addressOf("apple")}?`);
    expect(state.set).toEqual([]);
    state.on = ["google"];
    expect((await submit("apple", { code: "abc", state: "uno" })).status).toBe(404);
  });
});

describe("the desktop app", () => {
  const entry = { target: "https://x.test", provider: "Google", back: "/login", callback: "/c" };
  const statusOf = async () => ((await (await wait()).json()) as { status: string }).status;

  it("the browser leaves the return and the window, which has the cookie, finishes it", async () => {
    state.desktop = true;
    expectReturn("espera-1", entry);
    state.jar.set("mixto.oidc_flow", "espera-1");
    expect(await statusOf()).toBe("waiting");

    // The browser of the system does not have the cookie of the window.
    state.jar.clear();
    const inBrowser = await comeBack("google", "code=abc&state=espera-1");
    expect(inBrowser.headers.get("location")).toBe(`${APP_URL}/login/browser/done`);
    expect(state.completed).toEqual([]);
    expect(state.set).toEqual([]);

    state.jar.set("mixto.oidc_flow", "espera-1");
    expect(await statusOf()).toBe("ready");
    await comeBack("google", "");
    expect(state.completed).toMatchObject([{ id: "google", params: "code=abc&state=espera-1" }]);
    expect(readWaiting("espera-1")).toBeNull();
    expect(await statusOf()).toBe("gone");
  });

  it("a return nobody waits for says so, and on a server there is no waiting", async () => {
    state.desktop = true;
    const late = await comeBack("google", "code=abc&state=de-nadie");
    expect(late.headers.get("location")).toBe(`${APP_URL}/login/browser/done?late=1`);
    expect(await statusOf()).toBe("gone");
    state.desktop = false;
    expect((await wait()).status).toBe(404);
    // There, a state that is not that of the cookie is for the flow to reject.
    await comeBack("google", "code=abc&state=de-nadie");
    expect(state.completed).toHaveLength(1);
  });
});
