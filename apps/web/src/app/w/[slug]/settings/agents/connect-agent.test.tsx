/**
 * The panel that connects an agent (ADR 0317 and 0318), as the server's HTML. Creating, showing
 * once, waiting for the first call and revoking are walked in the browser by
 * `e2e/agent-keys.spec.ts`.
 */
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "../../../../../../messages/en.json";
import es from "../../../../../../messages/es.json";
import { ConnectAgent } from "./connect-agent";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const MESSAGES = { en, es };

const render = (
  locale: "en" | "es",
  { identify = null, enabled = true }: { identify?: ReactNode; enabled?: boolean } = {},
) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <ConnectAgent
        state={{ errors: {} }}
        submit={() => {}}
        pending={false}
        identify={identify}
        address="https://bi.ejemplo.test/api/mcp"
        terms={[7, 90]}
        defaultTerm={90}
        enabled={enabled}
        arrivals={{}}
        onClose={null}
      />
    </NextIntlClientProvider>,
  );

describe("connecting an agent", () => {
  it.each(["en", "es"] as const)("says the three steps and offers the form (%s)", (locale) => {
    const html = render(locale);
    const { keys } = MESSAGES[locale].settings.agents;
    for (const step of [keys.stepCreate, keys.stepPaste, keys.stepAsk, keys.create]) {
      expect(html).toContain(step);
    }
    for (const scope of Object.values(keys.scopes)) expect(html).toContain(scope);
    // There is nothing to paste yet.
    expect(html).not.toContain("Bearer");
  });

  it("does not offer the form until the person confirms who they are", () => {
    const html = render("en", { identify: <p>confirm first</p> });
    expect(html).toContain("confirm first");
    expect(html).not.toContain(en.settings.agents.keys.create);
  });

  it("warns that the key will not work with agents turned off", () => {
    const { doorOff } = en.settings.agents.keys;
    expect(render("en", { enabled: false })).toContain(doorOff);
    expect(render("en")).not.toContain(doorOff);
  });
});
