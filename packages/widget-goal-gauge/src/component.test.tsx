import { readFileSync } from "node:fs";
import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import GoalGauge from "./component";

type Language = "es" | "en";

/** Los textos de la app, los mismos que ve una persona: aquí no se copia ninguno. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const result = (value: unknown, goal?: unknown): WidgetResult => ({
  columns: [
    { name: "ventas", type: "decimal", role: "measure", format: "currency", decimals: 0 },
    { name: "meta", type: "decimal", role: "measure", format: "currency", decimals: 0 },
  ],
  rows: [[value, goal ?? null]],
  slots: goal === undefined ? { value: ["ventas"] } : { value: ["ventas"], goal: ["meta"] },
  restRow: null,
  rowsBeforeLimit: 1,
  truncated: false,
});

function render(
  language: Language,
  main: WidgetResult,
  options: unknown = {},
  problems: string[] = [],
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "goal-gauge",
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
      <GoalGauge {...props} />
    </NextIntlClientProvider>,
  ).replace(/\s/g, " ");
}

const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("el medidor de cumplimiento", () => {
  it("llena el arco hasta el valor sobre su meta, con el porcentaje adentro y el valor debajo", () => {
    const problems: string[] = [];
    const html = render("es", result("750", "1000"), {}, problems);
    expect(html).toContain("<meter");
    expect(html).toContain('value="75"');
    expect(html).toContain('aria-label="Avance hacia la meta"');
    expect(html).toContain('aria-valuetext="75,0 %"');
    // Tres cuartos de la media circunferencia, con el color de acento de fábrica.
    expect(html).toContain('d="M0 50 A50 50 0 0 1 85.36 14.64"');
    expect(html).toMatch(/stroke-\(length:--spacing\) stroke-chart-1/);
    expect(plain(html)).toContain("75,0 %");
    expect(plain(html)).toContain("750 € de 1000 €");
    expect(problems).toEqual([]);
  });

  it("al pasar la meta el arco queda lleno y marcado, y el avance sigue contando", () => {
    const html = render("es", result("1500", "1000"));
    expect(html).toContain('value="100"');
    expect(html).toContain("stroke-success");
    expect(plain(html)).toContain("150,0 %");
    // Quien no quiere la marca deja el color de acento.
    const plainArc = render("es", result("1500", "1000"), { highlightReached: false });
    expect(plainArc).not.toContain("stroke-success");
    expect(plainArc).toContain("stroke-chart-1");
  });

  it("el color del arco es un lugar de la paleta del tema, y el valor de abajo se puede apagar", () => {
    expect(render("es", result("750", "1000"), { accent: "chart4" })).toContain("stroke-chart-4");
    const off = plain(render("es", result("750", "1000"), { showValue: false }));
    expect(off).toContain("75,0 %");
    expect(off).not.toContain("750 €");
  });

  it("sin la ranura de meta usa la opción, escrita con la forma del valor", () => {
    const html = render("es", result("250"), { goal: 1000 });
    expect(html).toContain('value="25"');
    expect(plain(html)).toContain("250 € de 1000 €");
  });

  it("la meta de la ranura manda sobre la opción", () => {
    expect(render("es", result("250", "500"), { goal: 1000 })).toContain('value="50"');
  });

  it("una meta en otra moneda no da avance: se dice cuál es y por qué", () => {
    const main = result("750", "1000");
    const html = render("es", {
      ...main,
      columns: main.columns.map((column) =>
        column.name === "meta" ? { ...column, currency: "USD" } : column,
      ),
    });
    expect(html).not.toContain("<meter");
    expect(plain(html)).not.toContain("75,0 %");
    expect(plain(html)).toContain("La meta, 1000 US$, está en otra moneda o unidad.");
  });

  it("los valores grandes van abreviados y la forma la elige la persona", () => {
    const big = result("35600000", "47500000");
    // Los decimales de la columna (cero) son los de la unidad: no redondean la cifra abreviada.
    expect(plain(render("es", big))).toContain("35,6 M € de 47,5 M €");
    expect(plain(render("es", big))).not.toContain("48 M €");
    expect(plain(render("es", big, { abbreviate: "never" }))).toContain(
      "35.600.000 € de 47.500.000 €",
    );
    expect(plain(render("es", big, { format: "number", decimals: 1 }))).toContain(
      "35,6 M de 47,5 M",
    );
  });

  it("la meta de la ranura se escribe como llegó, sin pasar por Number", () => {
    // 2^53 + 1: pasado por `Number` se leería 9.007.199.254.740.992.
    const html = render("es", result("4503599627370496", "9007199254740993"), {
      abbreviate: "never",
    });
    expect(plain(html)).toContain("de 9.007.199.254.740.993 €");
    expect(plain(html)).toContain("50,0 %");
  });

  it("en inglés cambian los textos y no los números del espacio", () => {
    const problems: string[] = [];
    const html = render("en", result("750", "1000"), {}, problems);
    expect(plain(html)).toContain("750 € of 1000 €");
    expect(html).toContain('aria-label="Progress towards the goal"');
    expect(problems).toEqual([]);
  });

  it("sin una meta mayor que cero deja el arco vacío con el valor y dice qué falta", () => {
    for (const main of [
      result("750"),
      result("750", "0"),
      result("750", "-5"),
      result("750", null),
    ]) {
      const html = render("es", main);
      expect(html).not.toContain("<meter");
      // Solo el fondo del arco: un trazo, no dos.
      expect([...html.matchAll(/<path/g)]).toHaveLength(1);
      expect(plain(html)).toContain("750 €");
      expect(plain(html)).toContain("Falta una meta mayor que cero.");
    }
  });

  it("un valor negativo no dibuja avance pero el porcentaje dice la verdad", () => {
    const html = render("es", result("-100", "1000"));
    expect(html).toContain('value="0"');
    expect([...html.matchAll(/<path/g)]).toHaveLength(2);
    expect(html).toContain('d=""');
    expect(plain(html)).toContain("-10,0 %");
  });

  it("«100,0 %» solo con la meta cumplida: lo que no llega se lee 99,9 %", () => {
    // 99.996 de 100.000 es 99,996 %: redondeado se leería «100,0 %» sin la meta cumplida.
    const almost = render("es", result("99996", "100000"));
    expect(plain(almost)).toContain("99,9 %");
    expect(plain(almost)).not.toContain("100,0 %");
    expect(almost).toContain('aria-valuetext="99,9 %"');
    expect(almost).toContain('value="99.9"');
    expect(almost).not.toContain("stroke-success");
    // 99,95 % también redondearía a 100,0 %.
    expect(plain(render("es", result("99950", "100000")))).toContain("99,9 %");
    // Justo en la meta: «100,0 %» y marcada.
    const reached = render("es", result("100000", "100000"));
    expect(plain(reached)).toContain("100,0 %");
    expect(reached).toContain("stroke-success");
    // Por debajo de eso redondea como todo porcentaje: 74,96 % es 75,0 %.
    expect(plain(render("es", result("74960", "100000")))).toContain("75,0 %");
  });
});
