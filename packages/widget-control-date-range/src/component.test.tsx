import { readFileSync } from "node:fs";
import type {
  WidgetInteractions,
  WidgetResult,
  WidgetVariable,
  WidgetViewProps,
} from "@mixto/widgets";
import { SHORTCUT_VALUE } from "@mixto/widgets-kit/control-text";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ControlDateRange from "./component";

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
  name: "periodo",
  label: "Período",
  type: "date_range",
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
    type: "control-date-range",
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
      <ControlDateRange {...props} />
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

describe("el rango de fechas", () => {
  it("ofrece sus atajos y «Otras fechas», y marca el elegido", () => {
    for (const language of LANGUAGES) {
      const problems: string[] = [];
      const range = words(language).range;
      const shown = variable({ value: SHORTCUT_VALUE.thisMonth });
      const html = render(language, bound(shown), {}, null, problems);
      expect(plain(html)).toBe(
        [
          "Período",
          range?.today,
          range?.lastDays?.replace("{days}", "7"),
          range?.lastDays?.replace("{days}", "30"),
          range?.thisMonth,
          range?.thisYear,
          range?.lastMonth,
          range?.custom,
        ].join(" "),
      );
      expect(checked(html)).toEqual([range?.thisMonth]);
      // Las fechas solo se piden al elegir «Otras fechas».
      expect(html).not.toContain('type="date"');
      expect(problems).toEqual([]);
    }
  });

  it("con dos fechas elegidas, las deja a la vista para cambiarlas", () => {
    const shown = variable({ value: { kind: "fixed", from: "2026-03-01", to: "2026-03-31" } });
    for (const language of LANGUAGES) {
      const problems: string[] = [];
      const html = render(language, bound(shown), {}, null, problems);
      expect(checked(html)).toHaveLength(1);
      expect(html).toMatch(/type="date"[^>]*value="2026-03-01"/);
      expect(html).toMatch(/type="date"[^>]*value="2026-03-31"/);
      // Lo que ya está aplicado no se vuelve a aplicar.
      expect(html).toMatch(/<button type="submit"[^>]*disabled=""/);
      expect(problems).toEqual([]);
    }
  });

  it("un rango que no ofrece se muestra también, elegido", () => {
    const shown = variable({ value: SHORTCUT_VALUE.last90 });
    for (const language of LANGUAGES) {
      const html = render(language, bound(shown), { custom: false });
      expect(checked(html)).toEqual([words(language).range?.lastDays?.replace("{days}", "90")]);
      expect(plain(html)).not.toContain(words(language).range?.custom);
    }
  });

  it("sin una variable de rango lo dice en vez de dibujar opciones", () => {
    for (const language of LANGUAGES) {
      for (const interactions of [undefined, bound(variable({ type: "comparison" }))]) {
        expect(plain(render(language, interactions))).toBe(words(language).unbound);
      }
    }
  });
});
