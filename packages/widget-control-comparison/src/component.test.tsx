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
import ControlComparison from "./component";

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
  name: "comparar",
  label: "Comparar con",
  type: "comparison",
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
    type: "control-comparison",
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
      <ControlComparison {...props} />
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

describe("el alternador de comparación", () => {
  it("ofrece no comparar, el período y el año anteriores, y marca el elegido", () => {
    for (const language of LANGUAGES) {
      const problems: string[] = [];
      const c = words(language).comparison;
      const shown = variable({ value: { kind: "previous_year" } });
      const html = render(language, bound(shown), {}, null, problems);
      expect(plain(html)).toBe(`Comparar con ${c?.none} ${c?.previous_period} ${c?.previous_year}`);
      expect(checked(html)).toEqual([c?.previous_year]);
      expect(problems).toEqual([]);
    }
  });

  it("sin comparación elegida, marca «sin comparar»", () => {
    const c = words("es").comparison;
    expect(checked(render("es", bound(variable({ value: null }))))).toEqual([c?.none]);
  });

  it("una comparación que no ofrece se muestra también, elegida", () => {
    const shift = variable({ value: { kind: "shift", amount: 2, unit: "week" } });
    for (const language of LANGUAGES) {
      const problems: string[] = [];
      const html = render(language, bound(shift), { choices: ["none"] }, null, problems);
      const text = language === "es" ? "2 semanas antes" : "2 weeks before";
      expect(checked(html)).toEqual([text]);
      expect(html.match(/type="radio"/g)).toHaveLength(2);
      expect(problems).toEqual([]);
    }
  });

  it("sin una variable de comparación lo dice en vez de dibujar opciones", () => {
    for (const language of LANGUAGES) {
      for (const interactions of [undefined, bound(variable({ type: "granularity" }))]) {
        expect(plain(render(language, interactions))).toBe(words(language).unbound);
      }
    }
  });
});
