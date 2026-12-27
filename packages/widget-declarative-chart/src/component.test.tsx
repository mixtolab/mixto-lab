import { readFileSync } from "node:fs";
import { factoryTheme } from "@mixto/core";
import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import DeclarativeChart from "./component";

type Language = "es" | "en";

/** Los textos de la app, los mismos que ve una persona: aquí no se copia ninguno. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const main: WidgetResult = {
  columns: [
    { name: "tienda", type: "text", role: "dimension" },
    { name: "venta", type: "decimal", role: "measure" },
    { name: "tasa", type: "decimal", role: "measure", format: "percent", decimals: 1 },
  ],
  rows: [
    ["Centro", "120", "0.4"],
    ["Norte", "80", "0.5"],
  ],
  slots: { axis: ["tienda"], values: ["venta", "tasa"] },
  restRow: null,
  rowsBeforeLimit: 2,
  truncated: false,
};

function render(language: Language, options: unknown, problems: string[]): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "declarative-chart",
    options,
    data: { main, extra: {} },
    locale: language,
    format: {
      environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={language}
      messages={messages(language)}
      timeZone="UTC"
      onError={(error) => problems.push(error.message)}
    >
      <ChartThemeProvider tokens={factoryTheme}>
        <DeclarativeChart {...props} />
      </ChartThemeProvider>
    </NextIntlClientProvider>,
  );
}

const GOOD = { layers: [{ kind: "bar", name: "Venta" }, { kind: "line" }] };
const BAD = { layers: [{ kind: "bar" }, { kind: "bar" }, { kind: "line" }] };

describe("declarative-chart: la celda", () => {
  for (const language of ["es", "en"] as const) {
    it(`dibuja el gráfico con su leyenda (${language})`, () => {
      const problems: string[] = [];
      const html = render(language, GOOD, problems);
      expect(problems).toEqual([]);
      expect(html).toContain("data-chart");
      // La leyenda, con las dos capas: la que tiene nombre y la que toma el de su columna.
      expect(html).toMatch(/<li[^>]*>.*Venta.*<\/li>.*<li[^>]*>.*tasa.*<\/li>/);
      expect(html).not.toContain('role="alert"');
    });

    it(`dice qué campo no se puede dibujar y por qué, sin dibujar (${language})`, () => {
      const problems: string[] = [];
      const html = render(language, BAD, problems);
      expect(problems).toEqual([]);
      expect(html).toContain('role="alert"');
      expect(html).toContain("/layers");
      // El estado de error del catálogo (D5), no uno propio.
      expect(html).toContain("data-mx-state-slot");
      expect(html).toContain(language === "es" ? "3 capas" : "3 layers");
      expect(html).toContain(language === "es" ? "2 columnas" : "2 columns");
      expect(html).not.toContain("data-chart");
    });
  }

  it("cada razón tiene su texto en es y en", async () => {
    const { SPEC_PROBLEMS } = await import("./compile");
    for (const language of ["es", "en"] as const) {
      const texts = messages(language) as {
        widgets: { declarativeChart: { problems: Record<string, string> } };
      };
      expect(Object.keys(texts.widgets.declarativeChart.problems).sort()).toEqual(
        [...SPEC_PROBLEMS].sort(),
      );
    }
  });
});
