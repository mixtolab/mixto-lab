import { readFileSync } from "node:fs";
import type {
  WidgetInteractions,
  WidgetResult,
  WidgetVariable,
  WidgetViewProps,
} from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ControlActiveFilters from "./component";

type Language = "es" | "en";
const LANGUAGES = ["es", "en"] as const;

/** Los textos de la app, los mismos que ve una persona: aquí no se copia ninguno. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );
type Words = Record<string, string> & Record<string, Record<string, string>>;
const words = (language: Language) =>
  (messages(language) as { widgets: { controls: Words } }).widgets.controls;

const variable = (over: Partial<WidgetVariable> = {}): WidgetVariable => ({
  name: "region",
  label: "Región",
  type: "choice",
  itemType: null,
  value: null,
  isDefault: true,
  choices: [],
  ...over,
});

const bound = (...shown: WidgetVariable[]): WidgetInteractions => ({
  events: {
    clear: {
      writes: [],
      selects: [],
      clears: shown.map((v) => v.name),
      opens: false,
    },
  },
  variables: Object.fromEntries(shown.map((v) => [v.name, v])),
  emit: () => undefined,
});

function render(
  language: Language,
  interactions: WidgetInteractions | undefined,
  options: unknown = {},
  data: WidgetResult | null = null,
  problems: string[] = [],
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "control",
    type: "control-active-filters",
    options,
    data: data ? { main: data, extra: {} } : null,
    locale: language,
    // El espacio escribe en `es`, sea cual sea el idioma de la pantalla.
    format: {
      environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
    interactions,
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={language}
      messages={messages(language)}
      timeZone="UTC"
      onError={(error) => problems.push(error.message)}
    >
      <ControlActiveFilters {...props} />
    </NextIntlClientProvider>,
  );
}

const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .replaceAll("&#x27;", "'")
    .trim();
/** Un atributo como lo escribe React. */
const attr = (text: string | undefined) => (text ?? "").replaceAll("'", "&#x27;");

const region = variable({ value: "Sur", isDefault: false });
const channel = variable({ name: "canal", label: "Canal", value: null, isDefault: true });

describe("los filtros activos", () => {
  it("muestra solo los que no están en el valor de la página, cada uno con su botón", () => {
    for (const language of LANGUAGES) {
      const problems: string[] = [];
      const active = words(language).active;
      const html = render(language, bound(region, channel), {}, null, problems);
      expect(plain(html)).toBe(`Región Sur ${active?.reset}`);
      expect(html).toContain(`aria-label="${attr(active?.label)}"`);
      expect(html).toContain(`aria-label="${attr(active?.remove?.replace("{name}", "Región"))}"`);
      expect(html).toContain(`aria-label="${attr(active?.resetLabel)}"`);
      expect(html.match(/<li/g)).toHaveLength(1);
      expect(problems).toEqual([]);
    }
  });

  it("una lista se lee con la conjunción del idioma del espacio", () => {
    const tiendas = variable({
      name: "tiendas",
      label: "Tiendas",
      type: "list",
      itemType: "text",
      value: ["Centro", "Puerto"],
      isDefault: false,
    });
    // El espacio escribe en `es`: la lista dice «y» también con la pantalla en inglés.
    for (const language of LANGUAGES) {
      expect(plain(render(language, bound(tiendas), { showReset: false }))).toBe(
        "Tiendas Centro y Puerto",
      );
    }
  });

  it("sin filtros activos lo dice, o no dibuja nada si la opción lo quita", () => {
    for (const language of LANGUAGES) {
      expect(plain(render(language, bound(channel)))).toBe(words(language).active?.empty);
      expect(render(language, bound(channel), { showEmpty: false })).toBe("");
    }
  });

  it("sin variables que limpiar lo dice en vez de dibujar filtros", () => {
    for (const language of LANGUAGES) {
      expect(plain(render(language, undefined))).toBe(words(language).unbound);
      expect(plain(render(language, bound()))).toBe(words(language).unbound);
    }
  });
});
