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
import ControlDateRange, { RangePanel } from "./component";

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

type RenderArgs = [
  language: Language,
  interactions: WidgetInteractions | undefined,
  options?: unknown,
  data?: WidgetResult | null,
  problems?: string[],
];
/** La ficha, como se ve en la página. */
const renderChip = (...args: RenderArgs) => renderWith(ControlDateRange, ...args);
/** Lo que tiene el cuadro que abre la ficha. */
const render = (...args: RenderArgs) => renderWith(RangePanel, ...args);

function renderWith(
  Component: (props: WidgetViewProps<ReactNode>) => ReactNode,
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
      <Component {...props} />
    </NextIntlClientProvider>,
  );
}

const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .replaceAll("&#x27;", "'")
    .trim();
/** El texto de los atajos marcados. */
const checked = (html: string) =>
  [...html.matchAll(/<button type="button" aria-pressed="true"[^>]*>(.*?)<\/button>/g)].map((m) =>
    plain(m[1] ?? ""),
  );
/** Los días marcados en la hoja. */
const days = (html: string) =>
  [...html.matchAll(/data-day="([0-9-]+)"[^>]*aria-pressed="true"/g)].map((m) => m[1]);

describe("el rango de fechas", () => {
  it("en la página es una ficha con el período elegido, sin los atajos a la vista", () => {
    for (const language of LANGUAGES) {
      const range = words(language).range;
      const html = renderChip(language, bound(variable({ value: SHORTCUT_VALUE.thisMonth })));
      expect(plain(html)).toBe(`Período ${range?.thisMonth}`);
      expect(html).toContain(`aria-label="Período: ${range?.thisMonth}"`);
      expect(html).not.toContain(range?.lastMonth);
      // Un rango que no es de los ofrecidos se lee igual en la ficha.
      const other = renderChip(language, bound(variable({ value: SHORTCUT_VALUE.last90 })), {
        custom: false,
      });
      expect(plain(other)).toBe(`Período ${range?.lastDays?.replace("{days}", "90")}`);
    }
  });

  it("con una semana entera elegida, la ficha dice su número y sus fechas", () => {
    const week = { kind: "fixed", from: "2026-12-14", to: "2026-12-20" } as const;
    const html = renderChip("es", bound(variable({ value: week })), { showLabel: false });
    expect(plain(html)).toMatch(/^Semana 51 14.+20 /);
    expect(html).toContain('aria-label="Período: Semana 51, 14');
  });

  it("el cuadro ofrece sus atajos y la hoja del mes, y marca el elegido", () => {
    for (const language of LANGUAGES) {
      const problems: string[] = [];
      const range = words(language).range;
      const shown = variable({ value: SHORTCUT_VALUE.thisMonth });
      const html = render(language, bound(shown), {}, null, problems);
      for (const text of [
        range?.today,
        range?.lastDays?.replace("{days}", "7"),
        range?.lastDays?.replace("{days}", "30"),
        range?.thisMonth,
        range?.thisYear,
        range?.lastMonth,
        range?.pickFrom,
        range?.apply,
      ]) {
        expect(plain(html)).toContain(text);
      }
      expect(checked(html)).toEqual([range?.thisMonth]);
      // Con un atajo elegido, cada opción guarda el lugar del visto bueno: quedan alineadas.
      expect(html.match(/<span class="inline-flex size-4/g)).toHaveLength(6);
      // La hoja es propia: ningún campo de fecha del navegador.
      expect(html).not.toContain('type="date"');
      expect(html).toContain(`aria-label="${range?.previousMonth}"`);
      expect(html).toContain(`aria-label="${range?.nextMonth}"`);
      // Sin dos fechas elegidas no hay nada que aplicar.
      expect(html).toMatch(/<button type="submit"[^>]*disabled=""/);
      expect(problems).toEqual([]);
    }
  });

  it("con dos fechas elegidas, la hoja parte en ellas, y lo aplicado no se vuelve a aplicar", () => {
    const shown = variable({ value: { kind: "fixed", from: "2026-03-01", to: "2026-03-04" } });
    for (const language of LANGUAGES) {
      const problems: string[] = [];
      const html = render(language, bound(shown), {}, null, problems);
      expect(checked(html)).toEqual([]);
      // Sin atajo elegido no se guarda el lugar del visto bueno: las opciones no quedan corridas.
      expect(html).not.toMatch(/<span class="inline-flex size-4/);
      expect(days(html)).toEqual(["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04"]);
      expect(html).toMatch(/<button type="submit"[^>]*disabled=""/);
      expect(problems).toEqual([]);
    }
  });

  it("sin «Otras fechas» no hay hoja", () => {
    for (const language of LANGUAGES) {
      const html = render(language, bound(variable({ value: null })), { custom: false });
      expect(html).not.toContain("data-day=");
      expect(html).not.toContain('type="submit"');
    }
  });

  it("sin una variable de rango lo dice en vez de dibujar opciones", () => {
    for (const language of LANGUAGES) {
      for (const interactions of [undefined, bound(variable({ type: "comparison" }))]) {
        expect(plain(renderChip(language, interactions))).toBe(words(language).unbound);
      }
    }
  });
});
