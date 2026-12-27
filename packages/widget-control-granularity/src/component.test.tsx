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
import ControlGranularity from "./component";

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
  name: "grano",
  label: "Granularidad",
  type: "granularity",
  itemType: null,
  value: null,
  isDefault: true,
  choices: [],
  ...over,
});

const bound = (...shown: WidgetVariable[]): WidgetInteractions => ({
  events: {
    change: {
      writes: shown.map((v) => v.name),
      selects: [],
      clears: [],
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
    type: "control-granularity",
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
      <ControlGranularity {...props} />
    </NextIntlClientProvider>,
  );
}

const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .replaceAll("&#x27;", "'")
    .trim();
/** El texto de las opciones marcadas. */
const checked = (html: string) =>
  [
    ...html.matchAll(/<span[^>]*>([^<]*)<\/span><input type="(?:radio|checkbox)"[^>]*checked=""/g),
  ].map((m) => m[1]);

describe("el selector de granularidad", () => {
  it("ofrece hora, día, semana y mes, y marca la elegida", () => {
    for (const language of LANGUAGES) {
      const problems: string[] = [];
      const grain = words(language).grain;
      const html = render(language, bound(variable({ value: "week" })), {}, null, problems);
      expect(plain(html)).toBe(
        `Granularidad ${grain?.hour} ${grain?.day} ${grain?.week} ${grain?.month}`,
      );
      expect(html.match(/type="radio"/g)).toHaveLength(4);
      expect(checked(html)).toEqual([grain?.week]);
      expect(problems).toEqual([]);
    }
  });

  it("muestra las que se eligieron en las opciones, en su orden y una vez", () => {
    const grain = words("es").grain;
    const html = render("es", bound(variable({ value: "day" })), {
      grains: ["year", "day", "quarter"],
    });
    expect(plain(html)).toBe(`Granularidad ${grain?.day} ${grain?.quarter} ${grain?.year}`);
  });

  it("sin la etiqueta a la vista, la deja para el lector de pantalla", () => {
    const html = render("es", bound(variable({ value: "day" })), { showLabel: false });
    expect(html).toMatch(/<legend class="sr-only">Granularidad<\/legend>/);
  });

  it("sin una variable de granularidad lo dice en vez de dibujar opciones", () => {
    for (const language of LANGUAGES) {
      for (const interactions of [undefined, bound(variable({ type: "choice" }))]) {
        expect(plain(render(language, interactions))).toBe(words(language).unbound);
      }
    }
  });
});
