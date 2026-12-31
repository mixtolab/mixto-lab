/** Nobody signs up on their own (ADR 0009): whoever arrives without an account is told what to do. */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import es from "../../../../messages/es.json";

let texts = es;
vi.mock("@/server/auth", () => ({ getSession: async () => null }));
vi.mock("@/server/auth/instance", () => ({ getOidc: () => null }));
vi.mock("@/server/auth/actions", () => ({ signInAction: async () => ({ status: "idle" }) }));
vi.mock("@/server/db", () => ({ getDb: () => ({}) }));
vi.mock("@/server/setup", () => ({ hasAnyUser: async () => true }));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await vi.importActual<typeof import("next-intl")>("next-intl");
  return {
    getTranslations: async (namespace: "auth.signIn") =>
      createTranslator({ locale: "en", messages: texts, namespace }),
  };
});

const { default: LoginPage } = await import("./page");

async function screen(messages: typeof es, query: { error?: string } = {}) {
  texts = messages;
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {await LoginPage({ searchParams: Promise.resolve(query) })}
    </NextIntlClientProvider>,
  );
}

describe("signing in without an account", () => {
  it("says how to get one, in both languages, and only once", async () => {
    expect(await screen(es)).toContain(
      "¿No tienes cuenta? Pide una invitación a quien administra tu espacio.",
    );
    const line = "No account? Ask whoever manages your workspace for an invitation.";
    expect(await screen(en)).toContain(line);
    // Whoever comes back from their provider without an account has just been told.
    const back = await screen(en, { error: "oidc_no_account" });
    expect(back).toContain(en.auth.signIn.errors.oidc_no_account);
    expect(back).not.toContain(line);
  });
});
