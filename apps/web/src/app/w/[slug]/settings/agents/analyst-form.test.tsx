/** The analyst's form (ADR 0300), as the server's HTML. Saving is covered by the service's tests. */
import { engineCatalog } from "@mixto/agent/pi";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../../../../../../messages/en.json";
import { AnalystForm } from "./analyst-form";

const providers = engineCatalog();

const render = (initial: ComponentProps<typeof AnalystForm>["initial"]) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <AnalystForm
        action={async (state) => state}
        remove={async () => {}}
        providers={providers}
        initial={initial}
        defaultPerDay="30"
      />
    </NextIntlClientProvider>,
  );

const chosen = (html: string) =>
  /<select[^>]*id="analyst-model".*?<option value="([^"]*)" selected=""/.exec(html)?.[1];

describe("the model of the analyst", () => {
  it("comes with none chosen, with a provider or another", () => {
    const html = render(null);
    expect(chosen(html)).toBe("");
    expect(html).toContain(en.settings.agents.analyst.choose);
    for (const { id } of providers) {
      // A stored model the provider does not offer does not turn into another one.
      expect(chosen(render({ provider: id, model: "gone", questionsPerDay: null })), id).toBe("");
    }
  });

  it("keeps the one that was saved", () => {
    const provider = providers[0]?.id ?? "";
    const model = providers[0]?.models[1]?.id ?? "";
    const html = render({ provider, model, questionsPerDay: null });
    expect(chosen(html)).toBe(model);
    expect(html).not.toContain(en.settings.agents.analyst.choose);
  });
});
