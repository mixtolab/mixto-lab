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
import ControlSegmented from "./component";
import { SEGMENTS_MAX } from "./options";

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
  name: "canal",
  label: "Canal",
  type: "choice",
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
    type: "control-segmented",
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
      <ControlSegmented {...props} />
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

/** Canales inventados; el segundo viene repetido. */
const channels = (names: readonly string[]): WidgetResult => ({
  columns: [{ name: "canal", type: "text", role: "dimension" }],
  rows: names.map((name) => [name]),
  slots: { value: ["canal"] },
  restRow: null,
  rowsBeforeLimit: names.length,
  truncated: false,
});

describe("el control segmentado", () => {
  it("ofrece «Todas» y cada opción una vez, y marca la elegida", () => {
    for (const language of LANGUAGES) {
      const problems: string[] = [];
      const data = channels(["Tienda", "Web", "Web"]);
      const html = render(language, bound(variable({ value: "Web" })), {}, data, problems);
      expect(plain(html)).toBe(`Canal ${words(language).all} Tienda Web`);
      expect(checked(html)).toEqual(["Web"]);
      expect(problems).toEqual([]);
    }
  });

  it("sin «Todas» cuando la opción lo quita", () => {
    const html = render(
      "es",
      bound(variable({ value: "Web" })),
      { allowAll: false },
      channels(["Tienda", "Web"]),
    );
    expect(plain(html)).toBe("Canal Tienda Web");
  });

  it("una variable lógica ofrece sí y no, sin datos", () => {
    for (const language of LANGUAGES) {
      const shown = variable({
        name: "propios",
        label: "Solo propios",
        type: "boolean",
        value: false,
      });
      const html = render(language, bound(shown), { allowAll: false });
      expect(plain(html)).toBe(`Solo propios ${words(language).yes} ${words(language).no}`);
      expect(checked(html)).toEqual([words(language).no]);
    }
  });

  it("una variable de campo ofrece sus candidatos y nunca «Todas»", () => {
    const shown = variable({
      name: "metrica",
      label: "Métrica",
      type: "field",
      value: "tickets",
      choices: [
        { field: "ventas", label: "Ventas" },
        { field: "tickets", label: "Tickets" },
      ],
    });
    const html = render("es", bound(shown));
    expect(plain(html)).toBe("Métrica Ventas Tickets");
    expect(checked(html)).toEqual(["Tickets"]);
  });

  it(`dibuja a lo más ${SEGMENTS_MAX} opciones y dice que hay más`, () => {
    const names = Array.from(
      { length: SEGMENTS_MAX + 1 },
      (_, i) => `C${String(i).padStart(2, "0")}`,
    );
    for (const language of LANGUAGES) {
      const html = render(language, bound(variable()), { allowAll: false }, channels(names));
      expect(html.match(/type="radio"/g)).toHaveLength(SEGMENTS_MAX);
      expect(plain(html)).not.toContain(names.at(-1));
      const note = (words(language).truncated ?? "").replace("{count}", String(SEGMENTS_MAX));
      expect(plain(html)).toContain(note);
    }
  });

  it("sin una variable que sepa escribir lo dice en vez de dibujar opciones", () => {
    for (const language of LANGUAGES) {
      for (const interactions of [undefined, bound(variable({ type: "date_range" }))]) {
        expect(plain(render(language, interactions))).toBe(words(language).unbound);
      }
    }
  });
});
