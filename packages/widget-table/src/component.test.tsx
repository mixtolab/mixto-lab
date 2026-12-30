import { readFileSync } from "node:fs";
import type { WidgetComparison, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Table from "./component";
import { FIRST_PAINT_ROWS, OVERSCAN, WINDOW_STEP } from "./rows";

type Language = "es" | "en";

/** The app texts, the same a person sees: none is copied here. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const result = (overrides: Partial<WidgetResult> = {}): WidgetResult => ({
  columns: [
    { name: "zona", type: "text", role: "dimension" },
    { name: "tienda", type: "text", role: "dimension" },
    { name: "venta", type: "decimal", role: "measure", format: "currency", decimals: 0 },
    { name: "venta_antes", type: "decimal", role: "measure", format: "currency", decimals: 0 },
    { name: "ficha", type: "text", role: "dimension" },
  ],
  rows: [
    ["norte", "Alameda", "1500", "1000", "https://ejemplo.test/alameda"],
    ["sur", "Bosque", "300", "600", "javascript:alert(1)"],
    ["norte", "Cerro", "-20", "0", null],
  ],
  slots: { columns: ["zona", "tienda", "venta", "ficha"], against: ["venta_antes"] },
  restRow: null,
  rowsBeforeLimit: 3,
  truncated: false,
  ...overrides,
});

const totals: WidgetResult = {
  columns: [{ name: "venta", type: "decimal", role: "measure", format: "currency", decimals: 0 }],
  rows: [["1780"]],
  slots: { values: ["venta"] },
  restRow: null,
  rowsBeforeLimit: 1,
  truncated: false,
};

const groups: WidgetResult = {
  columns: [
    { name: "zona", type: "text", role: "dimension" },
    { name: "venta", type: "decimal", role: "measure", format: "currency", decimals: 0 },
  ],
  rows: [
    ["norte", "1480"],
    ["sur", "300"],
  ],
  slots: { key: ["zona"], values: ["venta"] },
  restRow: null,
  rowsBeforeLimit: 2,
  truncated: false,
};

function render(
  language: Language,
  main: WidgetResult,
  options: unknown = {},
  extra: Record<string, WidgetResult> = {},
  problems: string[] = [],
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "table",
    options,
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
      <Table {...props} />
    </NextIntlClientProvider>,
  ).replace(/\s/g, " ");
}

const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
/** The data rows drawn, by their place in the result. */
const drawn = (html: string) => [...html.matchAll(/data-row="(\d+)"/g)].map((m) => Number(m[1]));
const headers = (html: string) =>
  [...html.matchAll(/<th[^>]*>(.*?)<\/th>/g)].map((m) => plain(m[1] ?? "").trim());

describe("la tabla", () => {
  it("dibuja una columna por campo de la ranura, con sus valores escritos por la función de formato", () => {
    const problems: string[] = [];
    const html = render("es", result(), {}, {}, problems);
    expect(headers(html)).toEqual(["zona", "tienda", "venta", "ficha"]);
    expect(drawn(html)).toEqual([0, 1, 2]);
    const text = plain(html);
    expect(text).toContain("1500 €");
    expect(text).toContain("-20 €");
    // What is missing is written by the format function, it is not left blank.
    expect(text).toContain("(missing)");
    expect(html).toContain('aria-rowcount="4"');
    expect(problems).toEqual([]);
  });

  it("los textos salen de las claves de idioma, en es y en en", () => {
    for (const [language, columns, label] of [
      ["es", "Columnas", "Tabla de datos"],
      ["en", "Columns", "Data table"],
    ] as const) {
      const problems: string[] = [];
      const html = render(language, result(), {}, { totals }, problems);
      expect(html).toContain(`aria-label="${label}"`);
      expect(plain(html)).toContain(columns);
      expect(plain(html)).toContain("Total");
      // Values are written with the workspace language, not the screen's.
      expect(plain(html)).toContain("1780 €");
      expect(problems).toEqual([]);
    }
  });

  it("el nombre, la forma y la alineación de cada columna salen de sus ajustes", () => {
    const html = render("es", result(), {
      columns: [{ label: "Zona" }, { label: "Tienda", align: "end" }, { decimals: 2 }],
    });
    expect(headers(html)).toEqual(["Zona", "Tienda", "venta", "ficha"]);
    expect(plain(html)).toContain("1500,00 €");
    expect(html).toMatch(/<th[^>]*text-right[^>]*>(?:(?!<\/th>).)*Tienda/);
  });

  it("con 100.000 filas dibuja solo las primeras y deja el resto en un espaciador", () => {
    const rows = Array.from({ length: 100_000 }, (_, i) => ["norte", `Tienda ${i}`, String(i)]);
    const html = render("es", result({ rows, slots: { columns: ["zona", "tienda", "venta"] } }));
    const expected = WINDOW_STEP + FIRST_PAINT_ROWS + OVERSCAN;
    expect(drawn(html)).toEqual(Array.from({ length: expected }, (_, i) => i));
    expect(html).toContain(`data-spacer="${100_000 - expected}"`);
    expect(html).toContain(`viewBox="0 0 1 ${100_000 - expected}"`);
    expect(html).toContain('aria-rowcount="100001"');
    // Without scroll anchoring: if not, on changing the window the browser scrolls the area to the
    // end (ADR 0191, point 1; the walkthrough `tablas.spec.ts` measures it in the browser).
    expect(html).toMatch(/<section[^>]*data-virtual="true"[^>]*\[overflow-anchor:none\]/);
    // The row that fixes the width brings the longest value of each column, without height.
    expect(html).toMatch(/data-sizer="".*Tienda 10000.*99\.999 €/);
    expect(html).not.toContain("style=");
  });

  it("por páginas dibuja solo la página, y dice qué filas son", () => {
    const rows = Array.from({ length: 60 }, (_, i) => ["norte", `Tienda ${i}`, String(i)]);
    const main = result({ rows, slots: { columns: ["zona", "tienda", "venta"] } });
    const html = render("es", main, { rows: "pages", pageSize: 25 });
    expect(drawn(html)).toEqual(Array.from({ length: 25 }, (_, i) => i));
    expect(html).not.toContain("data-spacer");
    expect(plain(html)).toContain("Filas 1 a 25 de 60");
    expect(plain(render("en", main, { rows: "pages", pageSize: 25 }))).toContain(
      "Rows 1 to 25 of 60",
    );
    // A single page does not carry the pager.
    expect(plain(render("es", main, { rows: "pages", pageSize: 100 }))).not.toContain("Filas 1 a");
  });

  it("la fila de totales sale de la forma totals, bajo la columna del mismo nombre", () => {
    const html = render("es", result(), {}, { totals });
    const foot = /<tfoot.*<\/tfoot>/.exec(html)?.[0] ?? "";
    expect(plain(foot).trim()).toBe("Total 1780 €");
    expect(html).toContain('aria-rowcount="5"');
    expect(render("es", result(), { showTotals: false }, { totals })).not.toContain("<tfoot");
    expect(render("es", result())).not.toContain("<tfoot");
  });

  it("con columnas en monedas distintas, cada total va en la suya y no se suman entre sí", () => {
    const money = (name: string, currency?: string): WidgetResult["columns"][number] => ({
      name,
      type: "decimal",
      role: "measure",
      format: "currency",
      decimals: 0,
      ...(currency ? { currency } : {}),
    });
    const columns = [money("venta"), money("costo", "USD")];
    const main = result({
      columns,
      rows: [
        ["1500", "200"],
        ["300", "40"],
      ],
      slots: { columns: ["venta", "costo"] },
    });
    const sums: WidgetResult = {
      ...totals,
      columns,
      rows: [["1800", "240"]],
      slots: { values: ["venta", "costo"] },
    };
    const html = render("es", main, {}, { totals: sums });
    const foot = plain(html.slice(html.indexOf("<tfoot"), html.indexOf("</tfoot>")));
    expect(foot).toContain("1800 €");
    expect(foot).toContain("240 US$");
    expect(plain(html)).not.toContain("2040");
  });

  it("los grupos parten cerrados, con su subtotal y su conteo, y abiertos muestran sus filas", () => {
    const closed = render("es", result(), {}, { groups });
    expect(drawn(closed)).toEqual([]);
    expect([...closed.matchAll(/data-group="([^"]*)"/g)].map((m) => m[1])).toEqual([
      "norte",
      "sur",
    ]);
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('aria-label="Abrir norte"');
    const text = plain(closed);
    expect(text).toContain("2 filas");
    expect(text).toContain("1 fila ");
    expect(text).toContain("1480 €");
    const open = render("es", result(), { expanded: true }, { groups });
    expect(drawn(open)).toEqual([0, 2, 1]);
    expect(open).toContain('aria-label="Cerrar norte"');
    expect(render("en", result(), {}, { groups })).toContain('aria-label="Open norte"');
  });

  it("un estado y un avance los elige la página: nada sale del nombre de la columna", () => {
    const html = render("es", result(), {
      columns: [
        { display: "status", marks: [{ value: "norte", tone: "success", icon: "check" }] },
        {},
        {
          display: "progress",
          full: 3000,
          rules: [{ when: "below", value: 0.9, tone: "warning" }],
        },
      ],
    });
    // The rule compares progress, not the value: 50 % is less than 90 %.
    expect(html).toContain('data-tone="warning"');
    expect(html).toContain('data-tone="success"');
    expect(html).toContain('data-icon="check"');
    // What the page does not name is left without a tone, with its dot.
    expect(html).toContain('data-tone="neutral"');
    // 1,500 of 3,000 is half, written like any percentage.
    expect(html).toContain('data-share="50"');
    expect(html).toMatch(/50,0\s%/);
    // Against a comparison measure, without a cap of its own.
    const against = render(
      "es",
      result({ slots: { columns: ["zona", "venta"], against: ["venta_antes"] } }),
      {
        columns: [{}, { display: "progress", against: 0 }],
      },
    );
    expect(against).toContain('data-share="100"');
    expect(against).toMatch(/150,0\s%/);
    // Against a total that does not serve (zero), the written value remains.
    expect(against).toContain("-20");
  });

  it("una comparación elegida que no llegó no se reemplaza por el 100 %", () => {
    const html = render("es", result({ slots: { columns: ["zona", "venta"] } }), {
      columns: [{}, { display: "progress", against: 0 }],
    });
    expect(html).not.toContain("data-share");
    expect(plain(html)).toContain("1500 €");
  });

  it("contra una meta en otra moneda no hay avance: se dice", () => {
    const money = (name: string, currency?: string): WidgetResult["columns"][number] => ({
      name,
      type: "decimal",
      role: "measure",
      format: "currency",
      decimals: 0,
      ...(currency ? { currency } : {}),
    });
    const html = render(
      "es",
      result({
        columns: [money("venta"), money("meta", "USD")],
        rows: [["1500", "1000"]],
        slots: { columns: ["venta"], against: ["meta"] },
      }),
      { columns: [{ display: "progress", against: 0 }] },
    );
    expect(html).not.toContain("data-share");
    expect(plain(html)).toContain("1500 €");
    expect(plain(html)).toContain("Sin comparación");
  });

  it("una barra, una variación y una regla se dibujan con el tema y con palabras", () => {
    const html = render(
      "es",
      result({ slots: { columns: ["tienda", "venta", "venta"], against: ["venta_antes"] } }),
      {
        columns: [
          {},
          { display: "bar", rules: [{ when: "below", value: 0, tone: "danger" }] },
          { display: "change", against: 0 },
        ],
      },
    );
    // 1500 is the largest: its bar goes whole; 300 is the fifth part.
    expect(html).toContain('d="M0 0h100v1H0z"');
    expect(html).toContain('d="M0 0h20v1H0z"');
    expect(html).toMatch(/data-tone="danger"[^>]*>-20 €<span class="sr-only"> mal<\/span>/);
    const text = plain(html);
    // (1500 − 1000) / 1000 and (300 − 600) / 600; against zero there is no variation.
    expect(text).toContain("+50,0 %");
    expect(text).toContain("-50,0 %");
    expect(text).toContain("Sin comparación");
  });

  it("la primera medida sin forma pedida lleva su barra, y se puede quitar", () => {
    const bars = (html: string) => html.match(/data-share=/g)?.length ?? 0;
    const options = { bars: true };
    expect(bars(render("es", result(), options))).toBeGreaterThanOrEqual(3);
    expect(bars(render("es", result(), { bars: false }))).toBe(0);
    // With another shape asked for that column, the bar is not put in its place.
    const link = { bars: true, columns: [{}, {}, { display: "link" }] };
    expect(bars(render("es", result(), link))).toBe(0);
  });

  it("con el otro período, cada cifra comparada dice cuánto cambió, fila por fila", () => {
    const compared = result({
      comparison: {
        measures: ["venta"],
        values: ["1000", "600", null].map((previous) => [previous]),
        against: { kind: "previous_period" },
        periods: {
          current: { from: "2031-03-01", to: "2031-03-31" },
          comparison: { from: "2031-02-01", to: "2031-02-28" },
          inProgress: true,
        },
      },
    });
    const problems: string[] = [];
    const text = plain(render("es", compared, { bars: false }, {}, problems));
    expect(problems).toEqual([]);
    expect(text).toContain("+50,0 %");
    expect(text).toContain("-50,0 %");
    // Against which dates, and that the period has not ended yet: without that, a part reads as a
    // drop.
    expect(text).toContain("Período en curso: se compara con 1 feb 2031 a 28 feb 2031 completo");
    // In progress it is not judged: in grey, without «better» or «worse». Closed, yes.
    expect(text).not.toMatch(/mejor|peor/);
    const periods = { current: { from: "2031-03-01", to: "2031-03-31" }, comparison: null };
    const closed = {
      ...compared,
      comparison: {
        ...(compared.comparison as WidgetComparison),
        periods: { ...periods, inProgress: false },
      },
    };
    expect(plain(render("es", closed, { bars: false }))).toMatch(/mejor[\s\S]*peor/);
    const quiet = plain(render("es", compared, { showChange: false }));
    expect(quiet).not.toContain("%");
    expect(quiet).not.toContain("se compara con");
    const failed = plain(render("es", result({ comparison: { failed: true } })));
    expect(failed).toContain("No se pudo comparar");
  });

  it("solo una dirección http o https se vuelve enlace, y abre sin dar acceso a la página", () => {
    const html = render("es", result(), { columns: [{}, {}, {}, { display: "link" }] });
    const links = [...html.matchAll(/<a [^>]*>/g)].map((m) => m[0]);
    expect(links).toHaveLength(1);
    expect(links[0]).toContain('href="https://ejemplo.test/alameda"');
    expect(links[0]).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain('href="javascript');
    expect(plain(html)).toContain("javascript:alert(1)");
  });

  it("una columna que parte escondida no se dibuja, y el botón del menú de columnas queda", () => {
    const html = render("es", result(), { columns: [{}, { hidden: true }] });
    expect(headers(html)).toEqual(["zona", "venta", "ficha"]);
    // The menu opens in the browser (its list is tested by `tablas.spec.ts`); here, its button.
    const menuButton = /<button[^>]*aria-haspopup="menu"[^>]*>Columnas<\/button>/;
    expect(html).toMatch(menuButton);
    expect(render("es", result(), { chooseColumns: false })).not.toMatch(menuButton);
  });

  it("trae buscador, filtros y casillas, y cada uno se puede apagar", () => {
    const problems: string[] = [];
    const html = render("es", result(), {}, {}, problems);
    expect(html).toContain('type="search"');
    expect(plain(html)).toContain("Filtros");
    expect(html).toContain('aria-label="Elegir todas las filas"');
    expect(html).toContain('aria-label="Elegir norte"');
    const fixed = render("es", result(), {
      search: false,
      columnFilters: false,
      selectable: false,
    });
    expect(fixed).not.toContain('type="search"');
    expect(plain(fixed)).not.toContain("Filtros");
    expect(fixed).not.toContain('type="checkbox"');
    expect(problems).toEqual([]);
  });

  it("sin columnas lo dice, y sin datos no dibuja nada", () => {
    expect(plain(render("es", result({ slots: {} })))).toContain("Esta tabla no tiene columnas.");
    expect(plain(render("en", result({ slots: {} })))).toContain("This table has no columns.");
  });
});

describe("names with a mark and column icons (version 5, ADR 0296)", () => {
  const icons = (html: string) =>
    [...html.matchAll(/<th[^>]*>.*?<\/th>/g)].map((m) => /data-icon="([a-z]+)"/i.exec(m[0])?.[1]);

  it("puts a square or initials next to the value, the same color for the same name", () => {
    const html = render("es", result(), {
      columns: [{ display: "tile" }, { display: "avatar" }],
    });
    expect(html).toMatch(/data-mark="tile"[^>]*>N</);
    expect(html).toMatch(/data-mark="avatar"[^>]*>A</);
    const north = [...html.matchAll(/data-mark="tile" class="([^"]*)"[^>]*>N</g)];
    expect(new Set(north.map((m) => m[1])).size).toBe(1);
  });

  it("says with an icon what each column holds, unless turned off", () => {
    const html = render("es", result(), {
      columns: [{}, { display: "avatar" }],
      sortable: false,
      selectable: false,
    });
    expect(icons(html)).toEqual(["text", "user", "coins", "text"]);
    expect(
      icons(render("es", result(), { headerIcons: false, sortable: false, selectable: false })),
    ).toEqual([undefined, undefined, undefined, undefined]);
  });
});
