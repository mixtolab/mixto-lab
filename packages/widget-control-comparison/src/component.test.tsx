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

/** The app texts, the same a person sees: none is copied here. */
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
    // The workspace writes in `es`, whatever the screen language.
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
/** The text of the checked options. */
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
      const only = { offerPreviousPeriod: false, offerPreviousYear: false };
      const html = render(language, bound(shift), only, null, problems);
      const text = language === "es" ? "2 semanas antes" : "2 weeks before";
      expect(checked(html)).toEqual([text]);
      expect(html.match(/type="radio"/g)).toHaveLength(2);
      expect(problems).toEqual([]);
    }
  });

  it("offers the time before that whoever builds the page wrote, and chooses it (ADR 0433)", () => {
    const back = { kind: "shift", amount: 52, unit: "week" } as const;
    const options = { offerShift: true, offerPreviousPeriod: false };
    for (const language of LANGUAGES) {
      const html = render(language, bound(variable({ value: back })), options);
      const c = words(language).comparison;
      const text = language === "es" ? "52 semanas antes" : "52 weeks before";
      expect(plain(html)).toBe(`Comparar con ${c?.none} ${c?.previous_year} ${text}`);
      expect(checked(html)).toEqual([text]);
    }
    const days = { ...options, shiftAmount: 1, shiftUnit: "day" };
    expect(plain(render("es", bound(variable()), days))).toContain("1 día antes");
  });

  it("sin una variable de comparación lo dice en vez de dibujar opciones", () => {
    for (const language of LANGUAGES) {
      for (const interactions of [undefined, bound(variable({ type: "granularity" }))]) {
        expect(plain(render(language, interactions))).toBe(words(language).unbound);
      }
    }
  });
});

describe("the switch", () => {
  const year = { from: "2027-01-04", to: "2027-01-10" };
  const draw = (
    language: Language,
    over: Partial<WidgetVariable>,
    period: WidgetViewProps["period"],
    options: unknown = { look: "switch" },
  ) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale={language} messages={messages(language)}>
        <ControlComparison
          id="control"
          type="control-comparison"
          options={options}
          data={null}
          locale={language}
          format={{} as never}
          areas={{}}
          interactions={bound(variable(over))}
          period={period}
        />
      </NextIntlClientProvider>,
    );

  it.each([
    ["es", "Comparar con 2026"],
    ["en", "Compare with 2026"],
  ] as const)("names the year before the period in sight (%s)", (language, label) => {
    const html = draw(language, {}, year);
    expect(html).toContain('role="switch"');
    expect(html).toContain(label);
    expect(html).not.toContain('checked=""');
  });

  it("is on while the page compares", () => {
    const html = draw("es", { value: { kind: "previous_year" } }, year);
    expect(html).toContain('checked=""');
    expect(html).toContain("Comparar con 2026");
  });

  it.each([
    ["no period", null],
    ["a period that spans two years", { from: "2026-12-28", to: "2027-01-03" }],
  ])("names no year with %s", (_case, period) => {
    const html = draw("es", {}, period);
    expect(html).toContain("Comparar con el año anterior");
    expect(html).not.toMatch(/20\d\d/);
  });

  it("names a comparison it does not offer", () => {
    const html = draw("es", { value: { kind: "previous_period" } }, year);
    expect(html).toContain('checked=""');
    expect(html).toContain(words("es").comparison?.previous_period ?? "");
  });

  it("can compare with some time before", () => {
    const options = { look: "switch", switchTo: "shift" };
    expect(draw("es", {}, year, options)).toContain("Comparar con 52 semanas antes");
    const on = draw("en", { value: { kind: "shift", amount: 52, unit: "week" } }, year, options);
    expect(on).toContain("Compare with 52 weeks before");
    expect(on).toContain('checked=""');
  });

  it("can compare with the previous period instead", () => {
    const html = draw("es", {}, year, { look: "switch", switchTo: "previous_period" });
    expect(html).toContain("Comparar con el período anterior");
  });
});
