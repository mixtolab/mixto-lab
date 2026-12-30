/**
 * The panel that connects an agent (ADR 0317), as the server's HTML. Creating, showing once and
 * revoking are walked in the browser by `e2e/agent-keys.spec.ts`.
 */
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../../../../../../messages/en.json";
import es from "../../../../../../messages/es.json";
import { ConnectAgent } from "./agent-keys";

const ADDRESS = "https://bi.ejemplo.test/api/mcp";
const MESSAGES = { en, es };

const render = (locale: "en" | "es", identify: ReactNode | null = null) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <ConnectAgent
        action={async (state) => state}
        identify={identify}
        address={ADDRESS}
        terms={[7, 90]}
        defaultTerm={90}
      />
    </NextIntlClientProvider>,
  );

describe("connecting an agent", () => {
  it.each(["en", "es"] as const)("gives the address and where the key goes (%s)", (locale) => {
    const html = render(locale);
    const { keys } = MESSAGES[locale].settings.agents;
    expect(html).toContain(ADDRESS);
    expect(html).toContain(`Bearer ${keys.placeholder}`);
    expect(html).toContain(keys.create);
    for (const scope of Object.values(keys.scopes)) expect(html).toContain(scope);
  });

  it("does not offer the form until the person confirms who they are", () => {
    const html = render("en", <p>confirm first</p>);
    expect(html).toContain("confirm first");
    expect(html).not.toContain(en.settings.agents.keys.create);
    // The instructions are not a secret: they stay.
    expect(html).toContain(ADDRESS);
  });
});
