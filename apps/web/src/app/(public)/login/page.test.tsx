/** Nobody signs up on their own (ADR 0009): whoever arrives without an account is told what to do. */
import { NextIntlClientProvider } from "next-intl";
import { renderToReadableStream } from "react-dom/server.edge";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import es from "../../../../messages/es.json";

let texts = es;
vi.mock("@/server/auth", () => ({ getSession: async () => null }));
/** What the installation is, and what this browser brings. */
const state = {
  desktop: false,
  providers: [] as { id: string; kind: string; name: string | null }[],
  stranger: null as { provider: string; email: string } | null,
  last: undefined as string | undefined,
};
vi.mock("@/server/auth/instance", () => ({
  getPasses: () => ({ read: async () => state.stranger }),
  getSignInProviders: async () => state.providers,
  inDesktopApp: () => state.desktop,
  usesSecureCookies: () => false,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "mixto.sign_in_last" && state.last ? { name, value: state.last } : undefined,
  }),
}));
vi.mock("@/server/auth/actions", () => ({ signInAction: async () => ({ status: "idle" }) }));
vi.mock("@/server/db", () => ({ getDb: () => ({}) }));
vi.mock("@/server/setup", () => ({ hasAnyUser: async () => true }));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await vi.importActual<typeof import("next-intl")>("next-intl");
  return {
    getTranslations: async (namespace: "auth.signIn" | "auth.signIn.stranger") =>
      createTranslator({ locale: "en", messages: texts, namespace }),
  };
});

const { default: LoginPage } = await import("./page");

async function screen(messages: typeof es, query: { error?: string } = {}) {
  texts = messages;
  const stream = await renderToReadableStream(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {await LoginPage({ searchParams: Promise.resolve(query) })}
    </NextIntlClientProvider>,
  );
  await stream.allReady;
  return new Response(stream).text();
}

const GOOGLE = { id: "google", kind: "google", name: "Google" };
const OTHER = { id: "other", kind: "other", name: "Identidad Ejemplo" };

beforeEach(() => {
  Object.assign(state, { desktop: false, providers: [], stranger: null, last: undefined });
});

describe("signing in without an account", () => {
  it("says how to get one, in both languages, and not on one's own computer", async () => {
    expect(await screen(es)).toContain(es.auth.signIn.noAccount);
    expect(await screen(en)).toContain(en.auth.signIn.noAccount);
    state.desktop = true;
    expect(await screen(en)).not.toContain(en.auth.signIn.noAccount);
  });

  it("whoever comes back from a provider without one is told with which they arrived (ADR 0383)", async () => {
    Object.assign(state, {
      providers: [GOOGLE],
      stranger: { provider: "google", email: "nadie@ejemplo.test" },
    });
    const back = await screen(en, { error: "oidc_no_account" });
    expect(back).toContain(en.auth.signIn.stranger.title);
    expect(back).toContain("nadie@ejemplo.test");
    expect(back).toContain('value="google"');
    // Without what the browser kept, or with the provider turned off since, it is still explained.
    Object.assign(state, { providers: [], stranger: null });
    expect(await screen(en, { error: "oidc_no_account" })).toContain(en.auth.signIn.stranger.title);
  });
});

describe("the ways of signing in (ADR 0383)", () => {
  it("each provider that is on has its button, before the email, and the last one used says so", async () => {
    Object.assign(state, { providers: [GOOGLE, OTHER], last: "other" });
    const html = await screen(es);
    const places = ["Continuar con Google", "Continuar con Identidad Ejemplo", 'name="email"'].map(
      (text) => html.indexOf(text),
    );
    expect(places).not.toContain(-1);
    expect([...places].sort((a, b) => a - b)).toEqual(places);
    expect(html.split(es.auth.signIn.lastTime)).toHaveLength(2);
    expect(html.indexOf(es.auth.signIn.lastTime)).toBeGreaterThan(places[1] ?? 0);
  });

  it("without any, there is only the email", async () => {
    expect(await screen(es)).not.toContain("/api/auth/oidc/start");
  });
});
