import { readFileSync } from "node:fs";
import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import BulletChart from "./component";
import { widget } from "./index";

type Language = "es" | "en";

/** The app texts, the same a person sees: none is copied here. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const money = (name: string) =>
  ({ name, type: "decimal", role: "measure", format: "currency", decimals: 0 }) as const;

/** A result with the value and, if they come, the goal and the range limits. */
function result(value: unknown, goal?: unknown, ranges: unknown[] = []): WidgetResult {
  const names = ranges.map((_, i) => `rango_${i + 1}`);
  return {
    columns: [money("ventas"), money("meta"), ...names.map(money)],
    rows: [[value, goal ?? null, ...ranges]],
    slots: {
      value: ["ventas"],
      ...(goal === undefined ? {} : { goal: ["meta"] }),
      ...(names.length === 0 ? {} : { ranges: names }),
    },
    restRow: null,
    rowsBeforeLimit: 1,
    truncated: false,
  };
}

function render(
  language: Language,
  main: WidgetResult,
  options: unknown = {},
  problems: string[] = [],
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "bullet-chart",
    // As the conversion leaves one made before the zones (ADR 0376): it has to look the same.
    options: widget.upgrades[1]?.({ options: Object(options) }).options,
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
      <BulletChart {...props} />
    </NextIntlClientProvider>,
  ).replace(/\s/g, " ");
}

const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const paths = (html: string) => [...html.matchAll(/<path d="([^"]*)" [^>]*class="([^"]*)"/g)];

describe("el indicador con viñeta", () => {
  it("dibuja la barra del valor sobre sus rangos, con la meta como raya, y lo dice con palabras", () => {
    const problems: string[] = [];
    const html = render("es", result("750", "1000", ["600", "900", "1200"]), {}, problems);
    // The scale goes from 0 to 1200: ranges from 0 to 600, from 600 to 900 and from 900 to the end.
    expect(paths(html).map(([, d, fill]) => [d, fill])).toEqual([
      ["M0 0H50V12H0Z", "fill-chart-sequential-3"],
      ["M50 0H75V12H50Z", "fill-chart-sequential-2"],
      ["M75 0H100V12H75Z", "fill-chart-sequential-1"],
      ["M0 4H62.5V8H0Z", "fill-chart-1"],
      ["M83.33 1V11", "fill-none stroke-foreground stroke-(length:--mx-border-thick)"],
    ]);
    expect(html).toContain('role="img"');
    expect(html).toContain(
      'aria-label="750 €, en una escala de 0 € a 1200 €. Meta: 1000 €. Rangos hasta 600 €, 900 € y 1200 €."',
    );
    expect(plain(html)).toContain("750 €");
    expect(plain(html)).toContain("Meta 75,0 % de 1000 €");
    expect(html).toContain('<span class="font-strong text-foreground">75,0 %</span>');
    expect(problems).toEqual([]);
  });

  it("en inglés cambian los textos y no los números del espacio", () => {
    const problems: string[] = [];
    const html = render("en", result("750", "1000", ["600", "900", "1200"]), {}, problems);
    expect(html).toContain(
      'aria-label="750 €, on a scale from 0 € to 1200 €. Goal: 1000 €. Ranges up to 600 €, 900 € and 1200 €."',
    );
    expect(plain(html)).toContain("Goal 75,0 % of 1000 €");
    expect(problems).toEqual([]);
  });

  it("al cumplir la meta la barra se marca; quien no lo quiere deja el color de acento", () => {
    const html = render("es", result("1100", "1000"));
    expect(html).toContain('data-reached="true"');
    expect(html).toContain("fill-success");
    const off = render("es", result("1100", "1000"), { highlightReached: false, accent: "chart4" });
    expect(off).not.toContain("fill-success");
    expect(off).toContain("fill-chart-4");
    // What does not arrive is not marked, even if it reads almost 100 %.
    expect(render("es", result("99996", "100000"))).not.toContain("fill-success");
  });

  it("si lo bueno es bajar, cumplir es no pasar la meta y el peor rango es el de arriba", () => {
    const under = render("es", result("80", "100", ["50", "100"]), { goodWhen: "down" });
    expect(under).toContain("fill-success");
    expect(
      paths(under)
        .slice(0, 2)
        .map(([, , fill]) => fill),
    ).toEqual(["fill-chart-sequential-1", "fill-chart-sequential-2"]);
    expect(render("es", result("120", "100"), { goodWhen: "down" })).not.toContain("fill-success");
    // With «ninguna» there is no met goal to mark.
    expect(render("es", result("120", "100"), { goodWhen: "neither" })).not.toContain(
      "fill-success",
    );
  });

  it("sin ranuras de meta y rangos usa las opciones, escritas con la forma del valor", () => {
    const html = render("es", result("250"), { goal: 400, ranges: [500, 200] });
    // The limits are sorted: 200 and 500, and the scale reaches 500.
    expect(html).toContain("Meta: 400 €. Rangos hasta 200 € y 500 €.");
    expect(plain(html)).toContain("62,5 % de 400 €");
    expect(paths(html)[0]?.[1]).toBe("M0 0H40V12H0Z");
  });

  it("las ranuras mandan sobre las opciones", () => {
    const html = render("es", result("250", "500", ["300"]), { goal: 1000, ranges: [100, 200] });
    expect(plain(html)).toContain("50,0 % de 500 €");
    // A single limit does not separate: one background is left, and no ranges are named.
    expect(paths(html)[0]?.slice(1)).toEqual(["M0 0H100V12H0Z", "fill-chart-sequential-1"]);
    expect(html).not.toContain("Rangos hasta");
  });

  it("sin meta ni rangos queda la barra sobre un fondo, sin raya ni avance", () => {
    const html = render("es", result("750"));
    expect(paths(html).map(([, d, fill]) => [d, fill])).toEqual([
      ["M0 0H100V12H0Z", "fill-chart-sequential-1"],
      ["M0 4H100V8H0Z", "fill-chart-1"],
    ]);
    expect(plain(html)).not.toContain("Meta ");
    expect(html).toContain('aria-label="750 €, en una escala de 0 € a 750 €."');
  });

  it("un valor negativo va hacia la izquierda del cero, y la escala lo incluye", () => {
    const html = render("es", result("-250", "750"));
    expect(paths(html)[1]?.slice(1)).toEqual(["M0 4H25V8H0Z", "fill-chart-1"]);
    expect(plain(html)).toContain("-250 €");
    expect(html).toContain("en una escala de -250 € a 750 €");
  });

  it("un valor que no es número no dibuja barra y se dice como la función de formato", () => {
    const html = render("es", result(null, "1000"));
    expect(paths(html)).toHaveLength(2);
    expect(plain(html)).toContain("(missing)");
    expect(plain(html)).not.toContain("Meta ");
  });

  it("la escala y el avance se pueden apagar", () => {
    const html = plain(render("es", result("750", "1000"), { showScale: false, showGoal: false }));
    expect(plain(html)).not.toContain("Meta ");
    expect(html).not.toContain("1000 €");
  });

  it("los valores grandes van abreviados, y el final de la escala se escribe como llegó", () => {
    const big = render("es", result("35600000", "47500000", ["20000000", "40000000", "50000000"]));
    expect(plain(big)).toContain("35,6 M €");
    expect(plain(big)).toContain("74,9 % de 47,5 M €");
    expect(plain(big)).toContain("50 M €");
    // 2^53 + 1: passed through `Number` it would read …992.
    const huge = render("es", result("4503599627370496", "9007199254740993"), {
      abbreviate: "never",
    });
    expect(plain(huge)).toContain("9.007.199.254.740.993 €");
    expect(plain(huge)).not.toContain("740.992");
  });
});

describe("el indicador con viñeta con monedas distintas (ADR 0223)", () => {
  it("no pone en su escala una meta ni un rango en otra moneda", () => {
    const base = result("750", "1000", ["600", "900"]);
    const problems: string[] = [];
    const html = render(
      "es",
      {
        ...base,
        columns: base.columns.map((column) =>
          column.name === "meta" || column.name === "rango_2"
            ? { ...column, currency: "USD" }
            : column,
        ),
      },
      {},
      problems,
    );
    expect(plain(html)).toContain("La meta, 1000 US$, está en otra moneda o unidad.");
    expect(plain(html)).not.toContain("75,0 %");
    // The scale goes from zero to the value, with the only range that is in its currency.
    expect(html).toContain('aria-label="750 €, en una escala de 0 € a 750 €."');
    expect(paths(html).map(([, d]) => d)).not.toContain("M83.33 1V11");
    expect(problems).toEqual([]);
  });
});
