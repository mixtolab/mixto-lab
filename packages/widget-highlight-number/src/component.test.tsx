import type { WidgetColumn, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import HighlightNumber from "./component";

type Language = "es" | "en";

const result = (
  value: unknown,
  format: WidgetColumn["format"] = "number",
  decimals = 0,
): WidgetResult => ({
  columns: [{ name: "valor", type: "decimal", role: "measure", format, decimals }],
  rows: [[value]],
  slots: { value: ["valor"] },
  restRow: null,
  rowsBeforeLimit: 1,
  truncated: false,
});

/**
 * El widget no tiene textos propios (ADR 0209): no usa claves de idioma. Lo que cambia con el
 * idioma de la pantalla es `locale`; los números siguen el del espacio (`es`).
 */
function render(language: Language, main: WidgetResult, options: unknown = {}): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "highlight-number",
    options,
    data: { main, extra: {} },
    locale: language,
    format: {
      environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
  };
  return renderToStaticMarkup(<HighlightNumber {...props} />).replace(/\s/g, " ");
}

const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const TEXT = "Clientes que compraron por primera vez.";

describe("el número destacado con texto", () => {
  it("escribe la cifra con su unidad más chica y, debajo, el texto de la página", () => {
    const html = render("es", result("0.932", "percent", 1), { text: TEXT });
    // La unidad va del mismo tamaño y peso que los dígitos (la base del ADR 0198).
    expect(html).toMatch(/font-figure text-foreground text-display">93,2 ?%</);
    expect(plain(html)).toContain(TEXT);
    expect(html).toContain("whitespace-pre-line");
    expect(html).not.toContain("items-center");
  });

  it("en inglés el texto de la página y los números del espacio no cambian", () => {
    const html = render("en", result("182430"), { text: TEXT });
    expect(plain(html)).toContain("182.430");
    expect(plain(html)).toContain(TEXT);
  });

  it("sin texto queda solo la cifra; centrado, el bloque va al medio", () => {
    const html = render("es", result("182430"));
    expect([...html.matchAll(/<p /g)]).toHaveLength(1);
    expect(render("es", result("182430"), { align: "center", text: TEXT })).toContain(
      "items-center text-center",
    );
  });

  it("abrevia desde un millón sin los decimales de la columna, y la persona elige la forma", () => {
    expect(plain(render("es", result("48200000")))).toContain("48,2 M");
    expect(plain(render("es", result("48200000"), { abbreviate: "never" }))).toContain(
      "48.200.000",
    );
    expect(plain(render("es", result("1500"), { format: "currency", decimals: 2 }))).toContain(
      "1500,00 €",
    );
  });

  it("un valor que no es número se dice como la función de formato, sin gritarlo", () => {
    const html = render("es", result(null), { text: TEXT });
    expect(plain(html)).toContain("(missing)");
    expect(html).toContain('data-figure="missing"');
  });

  it("los valores de más de 15 dígitos se escriben como llegaron", () => {
    const html = render("es", result("9007199254740993"), { abbreviate: "never" });
    expect(plain(html)).toContain("9.007.199.254.740.993");
  });
});
