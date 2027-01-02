import { readFileSync } from "node:fs";
import type {
  WidgetColumn,
  WidgetComparison,
  WidgetInteractions,
  WidgetResult,
  WidgetViewProps,
} from "@mixto/widgets";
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

/** What a table of before version 9 says, which these tests are of (ADR 0450). */
const BEFORE = { look: "lines", search: "always", selectable: true, totalsPlace: "end" };

function render(
  language: Language,
  main: WidgetResult,
  options: unknown = {},
  extra: Record<string, WidgetResult> = {},
  problems: string[] = [],
  interactions?: WidgetInteractions,
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "table",
    options: { ...BEFORE, ...(options as object) },
    data: { main, extra },
    locale: language,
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
      <Table {...props} />
    </NextIntlClientProvider>,
  ).replace(/\s/g, " ");
}

const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
/** The data rows drawn, by their place in the result. */
const drawn = (html: string) => [...html.matchAll(/data-row="(\d+)"/g)].map((m) => Number(m[1]));
const headers = (html: string) =>
  [...html.matchAll(/<th[^>]*>(.*?)<\/th>/g)].map((m) => plain(m[1] ?? "").trim());

describe("a cut that goes by another column of its table (ADR 0462)", () => {
  const south = ["sur", "norte"];
  const said = (ordered?: readonly unknown[]) => {
    const [zone, ...others] = result().columns;
    return result({ columns: zone ? [{ ...zone, ordered }, ...others] : others });
  };
  const sorted = (sortDirection: string) => ({ expanded: true, sortBy: 0, sortDirection });

  it("sorts the rows by it, up and down, and not by its letters", () => {
    expect(drawn(render("en", said(), sorted("ascending")))).toEqual([0, 2, 1]);
    expect(drawn(render("en", said(south), sorted("ascending")))).toEqual([1, 0, 2]);
    expect(drawn(render("en", said(south), sorted("descending")))).toEqual([0, 2, 1]);
  });

  it("sorts its groups by it, each with its rows", () => {
    const names = (html: string) =>
      [...html.matchAll(/aria-label="Close (\w+)"/g)].map(([, name]) => name);
    for (const [direction, zones, rows] of [
      ["ascending", ["sur", "norte"], [1, 0, 2]],
      ["descending", ["norte", "sur"], [0, 2, 1]],
    ] as const) {
      const html = render("en", said(south), sorted(direction), { groups });
      expect(names(html)).toEqual(zones);
      expect(drawn(html)).toEqual(rows);
    }
  });
});

describe("the figures of a column go with the same decimals (ADR 0455)", () => {
  const cover = { name: "cover", type: "decimal", role: "measure", divided: true } as const;
  const said = (more: Partial<WidgetColumn> = {}, own: object = {}, look = "lines") => {
    const columns = [
      { name: "shop", type: "text", role: "dimension" } as const,
      { ...cover, ...more },
    ];
    const slots = { columns: ["shop", "cover"] };
    const rows = [
      ["A", 1.1],
      ["B", 0.979],
      ["C", 1.23],
    ];
    const main = result({ columns, rows, slots });
    const all = { ...totals, columns: [{ ...cover, ...more }], rows: [[1.0956]] };
    const html = render("en", main, { look, columns: [{}, own] }, { totals: all });
    // Besides its rows and its total, the widest ones are written out of sight to measure the column.
    return [...new Set(plain(html).match(/\d+,\d+/g))].sort();
  };

  it("the rows and their total, in every look", () => {
    for (const look of ["lines", "plain", "compact"]) {
      expect(said({}, {}, look), look).toEqual(["0,98", "1,10", "1,23"]);
    }
  });

  it("and the shortened ones, with their total", () => {
    const sale = { name: "sale", type: "integer", role: "measure", agg: "sum" } as const;
    const columns = [{ name: "shop", type: "text", role: "dimension" } as const, sale];
    const rows = [
      ["A", 40_000_000],
      ["B", 29_900_000],
    ];
    const main = result({ columns, rows, slots: { columns: ["shop", "sale"] } });
    for (const total of [69_900_000, 70_000_000]) {
      const all = { ...totals, columns: [sale], rows: [[total]] };
      for (const look of ["lines", "plain", "compact"]) {
        const text = plain(render("en", main, { look, abbreviate: "always" }, { totals: all }));
        const found = [...new Set(text.match(/\d+(,\d+)?(?=\s?M)/g))].sort();
        expect(found, look).toEqual(["29,9", "40,0", total === 70_000_000 ? "70,0" : "69,9"]);
      }
    }
  });

  it("and if somebody chose them, in the data or in the widget, those", () => {
    expect(said({ decimals: 1 })).toEqual(["1,0", "1,1", "1,2"]);
    expect(said({ decimals: 1 }, { decimals: 3 })).toEqual(["0,979", "1,096", "1,100", "1,230"]);
  });
});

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
    expect(plain(html)).toContain("Otra moneda o unidad");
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

  it("a figure and its change have a cell each, in the rows, the groups and the total", () => {
    const comparison = (values: unknown[][]) => ({
      measures: ["venta"],
      values,
      against: { kind: "previous_period" as const },
      periods: {
        current: { from: "2031-03-01", to: "2031-03-31" },
        comparison: { from: "2031-02-01", to: "2031-02-28" },
        inProgress: false,
      },
    });
    const compared = result({ comparison: comparison([["1000"], ["600"], [null]]) });
    const all = { ...totals, comparison: comparison([["1600"]]) };
    /** What the cell of each figure says, and the one after it. */
    const pairs = (html: string, from: string) =>
      [
        ...html
          .slice(html.indexOf(from))
          .matchAll(/<td data-figure[^>]*>(.*?)<\/td><td[^>]*>(.*?)<\/td>/g),
      ].map(([, figure, change]) => [plain(figure ?? ""), plain(change ?? "")]);
    for (const look of ["lines", "plain"]) {
      const html = render("es", compared, { look }, { totals: all });
      const [first, second, third, total] = pairs(html, "<tbody");
      expect(first?.[0], look).toContain("1500 €");
      expect(first?.[1], look).toContain("+50,0 %");
      expect(second?.[1], look).toContain("-50,0 %");
      expect(third?.[1], look).not.toContain("%");
      expect(total?.[0], look).toContain("1780 €");
      // What the whole changed, which the total did not say.
      expect(total?.[1], look).toContain("+11,3 %");
      // Its name goes over both.
      expect(html.match(/<th[^>]*colSpan="2"/gi), look).toHaveLength(1);
      // Without the change there is one cell.
      expect(render("es", compared, { look, showChange: false }), look).not.toContain(
        "<td data-figure",
      );
    }
    const grouped = { ...groups, comparison: comparison([["1000"], ["600"]]) };
    const closed = pairs(render("es", compared, {}, { groups: grouped }), "<tbody");
    expect(closed.length).toBeGreaterThan(0);
    expect(
      closed.every(([figure, change]) => /€/.test(figure ?? "") && /%/.test(change ?? "")),
    ).toBe(true);
  });

  it("the widest changes of a column fix its width, whichever rows are drawn", () => {
    const rows = Array.from({ length: 500 }, (_, i) => ["norte", `T${i}`, "100", "0", ""]);
    const before = rows.map((_, i) => [
      i === 400 ? "1" : i === 300 ? "9000" : i === 200 ? null : "99",
    ]);
    const compared = result({
      rows,
      comparison: {
        measures: ["venta"],
        values: before,
        against: { kind: "previous_period" },
        periods: {
          current: { from: "2031-03-01", to: "2031-03-31" },
          comparison: null,
          inProgress: false,
        },
      },
    });
    const html = render("es", compared, { look: "lines" });
    expect(drawn(html)).not.toContain(300);
    const sizer = plain(html.slice(html.indexOf("data-sizer"), html.indexOf("</thead>")));
    expect(sizer).toMatch(/9900,0 %/);
    expect(sizer).toMatch(/-98,9 %/);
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
      search: "never",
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

describe("the quiet look (version 6, ADR 0311)", () => {
  const stores = result({
    columns: [
      { name: "store", type: "text", role: "dimension" },
      { name: "share", type: "float", role: "measure", format: "percent", decimals: 1 },
      { name: "gap", type: "decimal", role: "measure", format: "currency", decimals: 0 },
    ],
    rows: [
      ["Coast", 0.776, "-25974"],
      ["North", 0.975, "-3637"],
      ["South", 1.148, "14184"],
    ],
    slots: { columns: ["store", "share", "share", "gap"], against: [] },
  });
  const rules = [
    { when: "below", value: 0.95, tone: "danger", label: "Behind" },
    { when: "below", value: 1, tone: "warning", label: "Close" },
    { when: "atLeast", value: 1, tone: "success", label: "Ahead" },
  ];
  const options = {
    look: "plain",
    search: "never",
    columnFilters: false,
    chooseColumns: false,
    selectable: false,
    sortable: false,
    columns: [
      { display: "tile", names: [{ value: "Coast", icon: "waves", accent: "chart2" }] },
      { display: "status", rules },
      { display: "progress", full: 1, upTo: 1.25, rules },
      { signed: true, toneBy: 1, rules: rules.slice(0, 2) },
    ],
  };

  it("says the state in words, the sign of what is over and the tone of another column", () => {
    const problems: string[] = [];
    const html = render("en", stores, options, {}, problems);
    const text = plain(html);
    for (const said of ["Behind", "Close", "Ahead", "77.6%", "114.8%", "+14.184 €", "-25.974 €"]) {
      expect(text.replace(/,(\d %)/g, ".$1").replaceAll(" %", "%")).toContain(said);
    }
    expect(html).toContain("text-chart-2");
    // The bar goes past the mark of its goal: 114.8 % of 125 %.
    expect(html).toContain('data-share="91.8"');
    expect(problems).toEqual([]);
  });

  it("without a header the names of the columns stay for whoever does not see them", () => {
    const html = render("en", stores, { ...options, showHeader: false });
    expect(headers(html)).toEqual(["store", "share", "share", "gap"]);
    expect(html.match(/<th[^>]*><span class="sr-only">/g)).toHaveLength(4);
  });

  it("a view keeps only the rows that meet it, and says how many each one has", () => {
    const views = [
      { label: "Behind", column: 3, when: "below", value: 0 },
      { label: "On goal", column: 3, when: "atLeast", value: 0 },
    ];
    const html = render("en", stores, { ...options, views });
    expect(drawn(html)).toEqual([0, 1]);
    expect(plain(html)).toMatch(/Behind 2 .*On goal 1/);
    // One that looks at a column that is not there is not offered.
    const missing = render("en", stores, {
      ...options,
      views: [{ label: "Lost", column: 9, value: 0 }],
    });
    expect(plain(missing)).not.toContain("Lost");
    expect(drawn(missing)).toEqual([0, 1, 2]);
  });

  it("with a tap on a row, its name is a button, and the one the page shows is marked", () => {
    const interactions: WidgetInteractions = {
      variables: {
        store: {
          name: "store",
          label: "Store",
          type: "text",
          itemType: null,
          value: "North",
          isDefault: false,
          choices: [],
        },
      },
      events: {
        select: {
          writes: [],
          selects: ["store"],
          fields: { store: "store" },
          clears: [],
          opens: false,
        },
      },
      emit: () => undefined,
    };
    const html = render("en", stores, options, {}, [], interactions);
    expect([...html.matchAll(/aria-pressed="(\w+)"/g)].map((m) => m[1])).toEqual([
      "false",
      "true",
      "false",
    ]);
    expect(html.match(/data-shown/g)).toHaveLength(1);
    expect(render("en", stores, options)).not.toContain("aria-pressed");
  });

  it("the row over time against zero shares its scale between rows and says what it is", () => {
    const trend: WidgetResult = {
      columns: [
        { name: "store", type: "text", role: "dimension" },
        { name: "week", type: "date", role: "dimension" },
        { name: "gap", type: "decimal", role: "measure" },
      ],
      rows: [
        ["Coast", "2026-12-13", "-10"],
        ["Coast", "2026-12-20", "-5"],
        ["South", "2026-12-13", "0"],
        ["South", "2026-12-20", "5"],
      ],
      slots: { key: ["store"], axis: ["week"], values: ["gap"] },
      restRow: null,
      rowsBeforeLimit: 4,
      truncated: false,
    };
    const html = render(
      "en",
      stores,
      { ...options, columns: [{}, {}, { label: "Weeks", display: "balance" }, {}] },
      { trend },
    );
    expect(html).toContain('aria-label="Weeks, step by step"');
    // The largest fills its half; half of it, half; zero keeps a sliver.
    const tall = [...html.matchAll(/M\d+ 12v(-?[\d.]+)h4V12z/g)].map((m) => m[1]);
    expect(tall.slice(-4)).toEqual(["11", "5.5", "-1.5", "-5.5"]);
  });

  it("the line of each row curves between its points, or goes straight when asked", () => {
    const trend: WidgetResult = {
      columns: [
        { name: "store", type: "text", role: "dimension" },
        { name: "week", type: "date", role: "dimension" },
        { name: "gap", type: "decimal", role: "measure" },
      ],
      rows: [
        ["Coast", "2026-12-13", "-10"],
        ["Coast", "2026-12-20", "-5"],
      ],
      slots: { key: ["store"], axis: ["week"], values: ["gap"] },
      restRow: null,
      rowsBeforeLimit: 2,
      truncated: false,
    };
    const columns = [{}, {}, { label: "Weeks", display: "trend" }, {}];
    const drawn = (own: object) => render("en", stores, { ...options, columns, ...own }, { trend });
    expect(drawn({})).toContain('d="M0 100 C40 100 60 0 100 0"');
    expect(drawn({ smooth: false })).toContain('d="M0 100 L100 0"');
  });
});

describe("a missing value and an empty text on screen (ADR 0324)", () => {
  const main: WidgetResult = {
    columns: [
      { name: "store", type: "text", role: "dimension" },
      { name: "sales", type: "decimal", role: "measure" },
    ],
    rows: [
      [null, "30"],
      ["", "10"],
    ],
    slots: { columns: ["store", "sales"] },
    restRow: null,
    rowsBeforeLimit: 2,
    truncated: false,
  };
  const keyed = (name: string, rows: unknown[][], slots: Record<string, string[]>) => ({
    ...main,
    columns: [
      { name: "store", type: "text" as const, role: "dimension" as const },
      { name, type: "decimal" as const, role: "measure" as const },
    ],
    rows,
    slots,
    rowsBeforeLimit: rows.length,
  });

  it("they are told apart in the cells and are two groups, each with its subtotal", () => {
    const groups = keyed(
      "sales",
      [
        [null, "30"],
        ["", "10"],
      ],
      { key: ["store"], values: ["sales"] },
    );
    const html = render("en", main, { expanded: true }, { groups });
    expect(html.match(/data-group=/g)).toHaveLength(2);
    expect(plain(html)).toContain("(empty text)");
    expect(plain(render("es", main))).toContain("(texto vacío)");
  });

  it("each one draws its own trend", () => {
    const trend = {
      ...main,
      columns: [
        { name: "store", type: "text" as const, role: "dimension" as const },
        { name: "week", type: "date" as const, role: "dimension" as const },
        { name: "sales", type: "decimal" as const, role: "measure" as const },
      ],
      rows: [
        [null, "2026-12-06", "1"],
        ["", "2026-12-06", "-1"],
      ],
      slots: { key: ["store"], axis: ["week"], values: ["sales"] },
    };
    const html = render(
      "en",
      { ...main, slots: { columns: ["store", "sales"] } },
      { columns: [{}, { display: "balance" }] },
      { trend },
    );
    const paths = [...html.matchAll(/<path d="([^"]*)" class="fill-trend-(up|down)"/g)].map(
      (match) => `${match[2]}:${match[1] === "" ? "none" : "drawn"}`,
    );
    // The missing one is over, the empty one is short. The grid draws a hidden copy before them.
    expect(paths.slice(-4)).toEqual(["up:drawn", "down:none", "up:none", "down:drawn"]);
  });

  it("a progress against a goal in another currency says so", () => {
    const priced: WidgetResult = {
      columns: [
        { name: "sales", type: "decimal", role: "measure", format: "currency", currency: "USD" },
        { name: "goal", type: "decimal", role: "measure", format: "currency", currency: "EUR" },
      ],
      rows: [["100", "90"]],
      slots: { columns: ["sales"], against: ["goal"] },
      restRow: null,
      rowsBeforeLimit: 1,
      truncated: false,
    };
    const options = { columns: [{ display: "progress", against: 0 }] };
    expect(plain(render("en", priced, options))).toContain("Other currency or unit");
    expect(plain(render("es", priced, options))).toContain("Otra moneda o unidad");
  });
});

describe("what the table decided by itself (version 8, ADR 0399)", () => {
  const rowOf = (html: string, total: string) =>
    plain(html.match(new RegExp(`<tr[^>]*data-total="${total}".*?</tr>`))?.[0] ?? "").trim();

  it("a figure asked for alone has no bar, and the next one does not take it", () => {
    const two = result({
      columns: [
        { name: "store", type: "text", role: "dimension" },
        { name: "sales", type: "decimal", role: "measure" },
        { name: "left", type: "decimal", role: "measure" },
      ],
      rows: [["North", "10", "4"]],
      slots: { columns: ["store", "sales", "left"] },
    });
    const bars = (columns: object[]) =>
      render("en", two, { columns }).match(/data-share=/g)?.length ?? 0;
    // It is drawn once as a row and once as a card.
    expect(bars([])).toBe(2);
    expect(bars([{}, { display: "plain" }])).toBe(0);
    expect(bars([{}, { display: "plain" }, { display: "bar" }])).toBe(2);
  });

  it("the total has the name and the place it is given", () => {
    const usual = render("en", result(), {}, { totals });
    expect(rowOf(usual, "all")).toMatch(/^Total /);
    expect(usual.indexOf("<tfoot")).toBeGreaterThan(-1);
    const own = render(
      "en",
      result(),
      { totalsName: "  All stores ", totalsPlace: "start" },
      { totals },
    );
    expect(rowOf(own, "all")).toMatch(/^All stores /);
    // Over the rows, with the names of the columns, and only once.
    expect(own).not.toContain("<tfoot");
    expect(own.indexOf("data-total=")).toBeLessThan(own.indexOf("<tbody"));
    expect(own.match(/data-total=/g)).toHaveLength(1);
    // What a screen reader counts goes on in order: names, total, rows.
    expect(own).toMatch(/data-total="all" aria-rowindex="2"/);
    expect(own).toMatch(
      /<tr[^>]*aria-rowindex="3"[^>]*data-row="0"|data-row="0"[^>]*aria-rowindex="3"/,
    );
  });

  it("a column may go without its total, and without any there is no row", () => {
    const two: WidgetResult = {
      ...totals,
      columns: [
        { name: "venta", type: "decimal", role: "measure", format: "number", decimals: 0 },
        { name: "visitas", type: "integer", role: "measure", format: "number", decimals: 0 },
      ],
      rows: [["1780", 90]],
      slots: { values: ["venta", "visitas"] },
    };
    const main = result({
      columns: [
        { name: "tienda", type: "text", role: "dimension" },
        { name: "venta", type: "decimal", role: "measure", format: "number", decimals: 0 },
        { name: "visitas", type: "integer", role: "measure", format: "number", decimals: 0 },
      ],
      rows: [["Alameda", "1780", 90]],
      slots: { columns: ["tienda", "venta", "visitas"] },
    });
    expect(rowOf(render("en", main, {}, { totals: two }), "all")).toMatch(/1780.* 90$/);
    const one = render("en", main, { columns: [{}, {}, { total: false }] }, { totals: two });
    expect(rowOf(one, "all")).toMatch(/1780$/);
    const none = [{}, { total: false }, { total: false }];
    expect(render("en", main, { columns: none }, { totals: two })).not.toContain("data-total");
  });

  it("the rows start in the order that is chosen, and the header says it", () => {
    expect(drawn(render("en", result()))).toEqual([0, 1, 2]);
    const most = render("en", result(), { sortBy: 2 });
    expect(drawn(most)).toEqual([0, 1, 2]);
    expect(most).toContain('aria-sort="descending"');
    const least = render("en", result(), { sortBy: 2, sortDirection: "ascending" });
    expect(drawn(least)).toEqual([2, 1, 0]);
    expect(least).toContain('aria-sort="ascending"');
    // A column that is not there orders nothing.
    expect(drawn(render("en", result(), { sortBy: 9 }))).toEqual([0, 1, 2]);
  });

  /** What the foot says in each column, its name aside. */
  const foot = (html: string, key = "all") => rowOf(html, key).replace(/\s+/g, " ").trim();
  const withGoal = (rows: unknown[][], more: Partial<WidgetResult> = {}): WidgetResult => ({
    ...totals,
    columns: [...totals.columns, { ...totals.columns[0], name: "venta_antes" } as never],
    rows,
    slots: { values: ["venta"], against: ["venta_antes"] },
    ...more,
  });
  /** The rows as they come from the source: each figure says how it was gathered. */
  const gathered = (agg: "sum" | "avg", more: Partial<WidgetResult> = {}): WidgetResult =>
    result({
      columns: result().columns.map((one) => (one.role === "measure" ? { ...one, agg } : one)),
      ...more,
    });
  const changing = (more: object = {}) => ({
    columns: [{}, {}, { display: "change", against: 0 }],
    ...more,
  });

  it("the total of a change is how much the whole changed, and not the sum of what is compared", () => {
    // 1780 against 1600, which is not the sum nor the average of the changes of the rows.
    const html = render("en", result(), changing(), { totals: withGoal([["1780", "1600"]]) });
    expect(foot(html)).toMatch(/\+11,3 %/);
    expect(foot(html)).not.toContain("1780");
    // With the decimals of the column, which its rows follow too.
    const whole = render(
      "en",
      result(),
      { columns: [{}, {}, { display: "change", against: 0, decimals: 0 }] },
      { totals: withGoal([["1780", "1600"]]) },
    );
    expect(foot(whole)).toMatch(/\+11 %/);
    expect(plain(whole)).toContain("+50 %");
    // Against zero there is no change, in the total as in a row.
    const none = render("en", result(), changing(), { totals: withGoal([["1780", "0"]]) });
    expect(foot(none)).toContain("No comparison");
  });

  it("and if the total of the comparison did not come, it is that of its rows while they are all here", () => {
    // 1000 + 600 + 0.
    const said = (main: WidgetResult) => foot(render("en", main, changing(), { totals }));
    expect(said(gathered("sum"))).toMatch(/\+11,3 %/);
    expect(said(gathered("sum", { truncated: true }))).toMatch(/—$/);
    // An average of averages is none.
    expect(said(gathered("avg"))).toMatch(/—$/);
  });

  it("the total of a progress is how much of its goal the whole made", () => {
    const options = { columns: [{}, {}, { display: "progress", against: 0 }] };
    const html = render("en", result(), options, { totals: withGoal([["1780", "2000"]]) });
    expect(foot(html)).toMatch(/89,0 %/);
    expect(foot(html)).not.toContain("1780");
    // In another currency there is no progress: it says what it made.
    const other = withGoal([["1780", "2000"]]);
    const columns = result().columns.map((column) =>
      column.name === "venta_antes" ? { ...column, currency: "USD" } : column,
    );
    expect(foot(render("en", result({ columns }), options, { totals: other }))).toContain("1780");
    // A fixed goal is the one of a row: of a sum it is not said how much of it there is.
    const fixed = { columns: [{}, {}, { display: "progress", full: 1000 }] };
    const sum = { ...totals, columns: [{ ...totals.columns[0], agg: "sum" } as never] };
    expect(foot(render("en", result(), fixed, { totals: sum }))).toContain("1780");
    const mean = {
      ...sum,
      columns: [{ ...totals.columns[0], agg: "avg" } as never],
      rows: [["590"]],
    };
    expect(foot(render("en", result(), fixed, { totals: mean }))).toMatch(/59,0 %/);
  });

  it("a group says of a change what its rows say", () => {
    const html = render("en", gathered("sum"), changing(), { groups });
    // 1480 against 1000 and 300 against 600: of each group, its own rows.
    const text = plain(html);
    expect(text).toMatch(/\+48,0 %/);
    expect(text).toMatch(/-50,0 %/);
    expect(text).not.toContain("1480");
  });

  it("a change or a progress sorts by what it says", () => {
    // +50 %, −50 % and none, which goes at the end whichever way it goes.
    const main = result({
      rows: [
        ["norte", "Alameda", "1500", "1000", null],
        ["sur", "Bosque", "300", "100", null],
        ["norte", "Cerro", "2000", "4000", null],
        ["norte", "Duna", "5000", "0", null],
      ],
    });
    const sorted = (display: string, sortDirection: string) =>
      drawn(
        render("en", main, {
          columns: [{}, {}, { display, against: 0 }],
          sortBy: 2,
          sortDirection,
        }),
      );
    expect(sorted("change", "descending")).toEqual([1, 0, 2, 3]);
    expect(sorted("change", "ascending")).toEqual([2, 0, 1, 3]);
    expect(sorted("progress", "descending")).toEqual([1, 0, 2, 3]);
    expect(sorted("auto", "descending")).toEqual([3, 2, 0, 1]);
  });

  it("the same field in two columns sorts by the one that is chosen, and only that one says it", () => {
    const main = result({
      slots: { columns: ["tienda", "venta", "venta"], against: ["venta_antes"] },
    });
    const given = (sortBy: number) =>
      render("en", main, { columns: [{}, {}, { display: "change", against: 0 }], sortBy });
    expect(given(1).match(/aria-sort="descending"/g)).toHaveLength(1);
    expect(given(2).match(/aria-sort="descending"/g)).toHaveLength(1);
    const places = (html: string) => [...html.matchAll(/aria-sort="(\w+)"/g)].map(([, one]) => one);
    expect(places(given(1))).toEqual(["none", "descending", "none"]);
    expect(places(given(2))).toEqual(["none", "none", "descending"]);
  });

  it("a group says how many rows it has, or not", () => {
    const given = (options: object) => plain(render("en", result(), options, { groups }));
    expect(given({})).toContain("2 rows");
    expect(given({ groupCount: false })).not.toContain("2 rows");
  });

  it("the rows take the room and the tint they are given", () => {
    const usual = render("en", result());
    expect(usual).not.toContain("--mx-table-row-height:");
    expect(usual).not.toContain("bg-muted/50");
    for (const look of ["lines", "plain"]) {
      const tight = render("en", result(), { look, rowSpace: "tight", striped: true });
      expect(tight.match(/\[--mx-table-row-height:[^\]]*\]/g), look).toEqual([
        "[--mx-table-row-height:calc(var(--mx-data-row-height)-var(--spacing))]",
      ]);
      const tinted = [...tight.matchAll(/<tr[^>]*data-row="(\d)"[^>]*>/g)]
        .filter(([row]) => row.includes("bg-muted/50"))
        .map(([, at]) => at);
      expect(tinted, look).toEqual(["1"]);
    }
  });

  it("a column has the width it is given: a text is cut, and a figure never is", () => {
    const html = render("en", result(), { columns: [{}, { width: "narrow" }, { width: "wide" }] });
    expect(html).toMatch(/<span class="[^"]*truncate[^"]*w-24[^"]*" title="Alameda">/);
    const figures = [...html.matchAll(/<span class="([^"]*min-w-52[^"]*)">/g)];
    expect(figures.length).toBeGreaterThan(0);
    expect(figures.some(([, classes]) => classes?.includes("truncate"))).toBe(false);
  });
});
