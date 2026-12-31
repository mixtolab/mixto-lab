import { readFileSync } from "node:fs";
import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import RankingList from "./component";
import { widget } from "./index";

type Language = "es" | "en";

/** The app texts, the same a person sees: none is copied here. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

/** Made-up stores, already in order: that is how the data shape delivers them. */
const result = (overrides: Partial<WidgetResult> = {}): WidgetResult => ({
  columns: [
    { name: "tienda", type: "text", role: "dimension" },
    { name: "ventas", type: "decimal", role: "measure", format: "currency", decimals: 0 },
    { name: "ventas_antes", type: "decimal", role: "measure", format: "currency", decimals: 0 },
  ],
  rows: [
    ["Plaza Norte", "2000", "1600"],
    ["Alameda", "1500", "1500"],
    ["Puerto Viejo", "500", "1000"],
    ["Los Olivos", "-250", null],
  ],
  slots: { label: ["tienda"], value: ["ventas"], against: ["ventas_antes"] },
  restRow: null,
  rowsBeforeLimit: 4,
  truncated: false,
  ...overrides,
});

/** A list made before version 4, as its page opens today: it has to look the same. */
const madeBefore = (options: unknown): unknown =>
  widget.upgrades?.[3]?.({ options: options as Record<string, unknown> }).options;

function render(
  language: Language,
  main: WidgetResult,
  options: unknown = {},
  problems: string[] = [],
  extra: Record<string, WidgetResult> = {},
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "ranking-list",
    options: madeBefore(options),
    data: { main, extra },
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
      <RankingList {...props} />
    </NextIntlClientProvider>,
  ).replace(/\s/g, " ");
}

const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const items = (html: string) =>
  [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((m) => plain(m[1] ?? "").trim());
const shares = (html: string) => [...html.matchAll(/data-share="([^"]*)"/g)].map((m) => m[1]);

describe("la lista de ranking", () => {
  it("dibuja un renglón por fila, en el orden en que llegan, con lugar, nombre, valor y variación", () => {
    const problems: string[] = [];
    const html = render("es", result(), {}, problems);
    const lines = items(html);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/^1 Plaza Norte 2000 €/);
    // (2000 − 1600) / 1600
    expect(lines[0]).toContain("+25,0 %");
    expect(lines[1]).toMatch(/^2 Alameda 1500 €/);
    expect(lines[1]).toContain("0,0 %");
    expect(lines[2]).toContain("-50,0 %");
    expect(lines[3]).toMatch(/^4 Los Olivos -250 €/);
    expect(html).toContain('aria-label="Ranking"');
    expect(html).not.toContain("style=");
    expect(problems).toEqual([]);
  });

  it("la barra mide cada valor contra el mayor de los que se muestran, sin signo", () => {
    expect(shares(render("es", result()))).toEqual(["100", "75", "25", "12.5"]);
    // With only three in view, the largest is still the first.
    expect(shares(render("es", result(), { limit: 3 }))).toEqual(["100", "75", "25"]);
  });

  it("muestra los primeros del tope y dice cuántos quedan fuera, en es y en en", () => {
    const problems: string[] = [];
    const es = render("es", result(), { limit: 3 }, problems);
    expect(items(es)).toHaveLength(3);
    expect(plain(es)).toContain("Y 1 más que no se muestra.");
    const en = render("en", result(), { limit: 3 }, problems);
    expect(plain(en)).toContain("And 1 more not shown.");
    // Numbers keep the workspace language.
    expect(plain(en)).toContain("2000 €");
    expect(plain(render("es", result(), {}, problems))).not.toContain("más que no se");
    expect(problems).toEqual([]);
  });

  it("la fila del resto va al final, sin lugar ni barra, y no cuenta para el mayor", () => {
    const html = render(
      "es",
      result({
        rows: [
          ["Plaza Norte", "2000", "1600"],
          ["Otras", "9000", "9000"],
          ["Alameda", "1000", "1500"],
        ],
        restRow: 1,
      }),
    );
    expect(items(html).map((line) => line.split(" ").slice(0, 2).join(" "))).toEqual([
      "1 Plaza",
      "2 Alameda",
    ]);
    expect(shares(html)).toEqual(["100", "50"]);
    expect(html).toMatch(/data-rest=""[^>]*>.*Otras.*9000 €/);
  });

  it("las opciones esconden el lugar, la barra y la variación", () => {
    const html = render("es", result(), {
      showPosition: false,
      showBar: false,
      showChange: false,
    });
    expect(items(html)[0]).toBe("Plaza Norte 2000 €");
    expect(shares(html)).toEqual([]);
  });

  it("sin la ranura de comparación no hay variación, y sin la de valor lo dice", () => {
    const alone = render("es", result({ slots: { label: ["tienda"], value: ["ventas"] } }));
    expect(items(alone)[0]).toBe("1 Plaza Norte 2000 €");
    const problems: string[] = [];
    expect(plain(render("es", result({ slots: { label: ["tienda"] } }), {}, problems))).toContain(
      "Esta lista no tiene qué ordenar.",
    );
    expect(plain(render("en", result({ slots: {} }), {}, problems))).toContain(
      "This list has nothing to rank.",
    );
    expect(problems).toEqual([]);
  });

  it("un valor que Number redondearía se escribe como llegó", () => {
    const html = render(
      "es",
      result({
        columns: [
          { name: "tienda", type: "text", role: "dimension" },
          { name: "ventas", type: "integer", role: "measure" },
        ],
        rows: [["Plaza Norte", "9007199254740993"]],
        slots: { label: ["tienda"], value: ["ventas"] },
      }),
      { abbreviate: "never" },
    );
    expect(plain(html)).toContain("9.007.199.254.740.993");
  });
});

describe("each entry's share and the total (version 2, ADR 0296)", () => {
  const summed = (overrides: Partial<WidgetResult> = {}) =>
    result({
      columns: result().columns.map((c) => (c.name === "ventas" ? { ...c, agg: "sum" } : c)),
      rows: [
        ["North", "300", "200"],
        ["South", "100", "100"],
      ],
      ...overrides,
    });

  it("says what part of the total each is, and the total below", () => {
    const problems: string[] = [];
    const html = render("es", summed(), {}, problems);
    expect(items(html)[0]).toContain("75,0 %");
    expect(items(html)[1]).toContain("25,0 %");
    expect(plain(html)).toContain("Total 400 €");
    expect(problems).toEqual([]);
  });

  it("says neither when adding would not be true", () => {
    for (const main of [
      summed({ truncated: true }),
      summed({
        rows: [
          ["North", "300", "200"],
          ["South", "-100", "100"],
        ],
      }),
      result(),
    ]) {
      expect(render("es", main)).not.toContain("data-total");
    }
    expect(render("es", summed(), { showTotal: false })).not.toContain("data-total");
  });
});

describe("the compact look (version 3, ADR 0311)", () => {
  const main = result({
    columns: [
      { name: "product", type: "text", role: "dimension" },
      { name: "category", type: "text", role: "dimension" },
      { name: "gap", type: "decimal", role: "measure", format: "currency", decimals: 2 },
      { name: "share", type: "float", role: "measure" },
    ],
    rows: [
      ["Drill", "Tools", "-4620.01", 0.756],
      ["Frying pan", "Kitchen", "-2542.94", 0.795],
      ["Others", null, "-9045.2", null],
    ],
    slots: { label: ["product"], group: ["category"], value: ["gap"], detail: ["share"] },
    restRow: 2,
    rowsBeforeLimit: 8,
  });
  const options = {
    look: "compact",
    decimals: 0,
    signed: true,
    detailFormat: "percent",
    detailDecimals: 1,
    names: [
      { value: "Tools", icon: "hammer", accent: "chart1" },
      { value: "Kitchen", icon: "pot", accent: "chart3" },
      { value: "Coast", icon: "waves", accent: "chart2" },
    ],
  };
  const about: WidgetResult = {
    columns: [
      { name: "store", type: "text", role: "dimension" },
      { name: "gap", type: "decimal", role: "measure", format: "currency", decimals: 2 },
    ],
    rows: [["Coast", "-25973.64"]],
    slots: { label: ["store"], value: ["gap"] },
    restRow: null,
    rowsBeforeLimit: 1,
    truncated: false,
  };

  it("writes each one with the color of its group, its second figure and what is left", () => {
    const problems: string[] = [];
    const html = render("en", main, options, problems);
    // What is left closes the list: it is read, and enters, after the ones above it.
    expect(items(html)).toEqual([
      "Drill 75,6 % -4620 €",
      "Frying pan 79,5 % -2543 €",
      "+6 more -9045 €",
    ]);
    expect([...html.matchAll(/data-mark="square"[^>]*text-chart-(\d)/g)].map((m) => m[1])).toEqual([
      "1",
      "3",
    ]);
    // 8 came before joining and 2 are shown.
    expect(plain(html)).toContain("+6 more -9045 €");
    expect(problems).toEqual([]);
  });

  it("says whom it is about when that arrives as a single row", () => {
    const html = render("en", main, options, [], { about });
    expect(plain(html)).toContain("Coast -25.974 €");
    expect(html).toContain("text-danger");
    const two = { ...about, rows: [...about.rows, ["North", "1"]] };
    expect(plain(render("en", main, options, [], { about: two }))).not.toContain("Coast");
  });

  it("does not add what is left if the shape did not bring it", () => {
    const html = render("en", { ...main, restRow: null, rows: main.rows.slice(0, 2) }, options);
    expect(plain(html)).toMatch(/\+6 more\s*$/);
  });
});
