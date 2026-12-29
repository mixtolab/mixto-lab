import { DATA_STATES, UI_CATALOG, UI_COMPONENT_IDS } from "@mixto/ui/catalog";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { UiCatalog } from "./ui-catalog";

const LANGUAGES = [
  ["es", es],
  ["en", en],
] as const;

function render(locale: "es" | "en", messages: typeof es): string {
  const problems: string[] = [];
  const html = renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      timeZone="UTC"
      messages={messages}
      onError={(error) => problems.push(error.message)}
    >
      <UiCatalog />
    </NextIntlClientProvider>,
  );
  expect(problems).toEqual([]);
  return html;
}

/** The piece of the catalog for a component. */
function sectionOf(html: string, id: string): string {
  const parts = html.split(/(?=<section id="ui-)/);
  const found = parts.find((part) => part.startsWith(`<section id="ui-${id}"`));
  if (found === undefined) throw new Error(`no section for ${id}`);
  return found;
}

describe.each(LANGUAGES)("el catálogo de componentes en %s", (locale, messages) => {
  it("dibuja cada componente con todas sus variantes y estados, sin textos que falten", () => {
    const html = render(locale, messages);
    const missing: string[] = [];
    for (const id of UI_COMPONENT_IDS) {
      const section = sectionOf(html, id);
      for (const variant of UI_CATALOG[id].variants) {
        if (!section.includes(`data-variant="${variant}"`)) missing.push(`${id} ${variant}`);
      }
      for (const state of UI_CATALOG[id].states) {
        if (!section.includes(`data-state="${state}"`)) missing.push(`${id} ${state}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("no escribe atributos style: la política de contenido los bloquea (ADR 0058)", () => {
    expect(render(locale, messages)).not.toMatch(/\sstyle=/);
  });

  it("cada estado de los datos sale con su texto", () => {
    const section = sectionOf(render(locale, messages), "dataState");
    for (const kind of DATA_STATES) {
      expect(section, kind).toContain(messages.dataStates[kind].title);
    }
  });
});

describe("los textos de los estados", () => {
  it("hay uno por estado, en los dos idiomas, y ninguno sobra", () => {
    for (const [, messages] of LANGUAGES) {
      expect(Object.keys(messages.dataStates).toSorted()).toEqual([...DATA_STATES].toSorted());
    }
    for (const kind of DATA_STATES) {
      expect(es.dataStates[kind].title).not.toBe(en.dataStates[kind].title);
    }
  });
});
