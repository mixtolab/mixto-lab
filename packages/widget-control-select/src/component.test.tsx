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
import ControlSelect, { SelectChoices } from "./component";

type Language = "es" | "en";

/** Los textos de la app, los mismos que ve una persona: aquí no se copia ninguno. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );
const words = (language: Language) =>
  (messages(language) as { widgets: { controls: Record<string, string> } }).widgets.controls;

/** Regiones inventadas; la segunda viene repetida y la última es la fila del «resto». */
const regions: WidgetResult = {
  columns: [
    { name: "region", type: "text", role: "dimension" },
    { name: "nombre", type: "text", role: "dimension" },
  ],
  rows: [
    ["N", "Norte"],
    ["S", "Sur"],
    ["S", "Sur"],
    ["E", "Este"],
    [null, "Otras"],
  ],
  slots: { value: ["region"], label: ["nombre"] },
  restRow: 4,
  rowsBeforeLimit: 5,
  truncated: false,
};

const variable = (over: Partial<WidgetVariable> = {}): WidgetVariable => ({
  name: "region",
  label: "Región",
  type: "choice",
  itemType: null,
  value: null,
  isDefault: true,
  choices: [],
  ...over,
});

const bound = (shown: WidgetVariable): WidgetInteractions => ({
  events: { change: { writes: [shown.name], selects: [], clears: [], opens: false } },
  variables: { [shown.name]: shown },
  emit: () => undefined,
});

type RenderArgs = [
  language: Language,
  interactions: WidgetInteractions | undefined,
  data?: WidgetResult | null,
  options?: unknown,
  problems?: string[],
];
/** La ficha, como se ve en la página. */
const renderChip = (...args: RenderArgs) => renderWith(ControlSelect, ...args);
/** Lo que tiene el cuadro que abre la ficha. */
const render = (...args: RenderArgs) =>
  renderWith((view: WidgetViewProps<ReactNode>) => <SelectChoices view={view} />, ...args);

function renderWith(
  Component: (props: WidgetViewProps<ReactNode>) => ReactNode,
  language: Language,
  interactions: WidgetInteractions | undefined,
  data: WidgetResult | null = regions,
  options: unknown = {},
  problems: string[] = [],
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "region",
    type: "control-select",
    options,
    data: data ? { main: data, extra: {} } : null,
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
      <Component {...props} />
    </NextIntlClientProvider>,
  );
}

const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const checked = (html: string) => [...html.matchAll(/<input[^>]*checked=""[^>]*>/g)].length;
/** Las opciones de una sola: botones que dicen si están elegidos. */
const pressed = (html: string) =>
  [...html.matchAll(/<button[^>]*aria-pressed="true"[^>]*>/g)].length;

describe("el selector", () => {
  it("en la página es una ficha que dice la variable y lo elegido, y no la lista", () => {
    for (const language of ["es", "en"] as const) {
      const one = renderChip(language, bound(variable({ value: "S" })));
      expect(plain(one)).toBe("Región Sur");
      expect(one).toContain('aria-label="Región: Sur"');
      expect(one).not.toContain('type="radio"');
      expect(plain(renderChip(language, bound(variable())))).toBe(`Región ${words(language).all}`);
    }
    const two = renderChip(
      "es",
      bound(variable({ type: "list", itemType: "text", value: ["N", "E"] })),
    );
    expect(plain(two)).toBe("Región 2 elegidas");
    // Sin la etiqueta a la vista, el botón la sigue diciendo.
    const bare = renderChip("es", bound(variable({ value: "N" })), regions, { showLabel: false });
    expect(plain(bare)).toBe("Norte");
    expect(bare).toContain('aria-label="Región: Norte"');
  });

  it("ofrece «Todas» y cada opción una vez, con su texto, y marca la elegida", () => {
    for (const language of ["es", "en"] as const) {
      const problems: string[] = [];
      const html = render(language, bound(variable({ value: "S" })), regions, {}, problems);
      expect(plain(html)).toBe(`Región ${words(language).all} Norte Sur Este`);
      // Botones y no botones de opción: con el teclado, la flecha recorre y Enter elige. Un botón
      // de opción elige con cada flecha, y elegir cierra el cuadro y pide datos.
      expect(html).not.toContain('type="radio"');
      expect(html.match(/<button[^>]*data-choice=""/g)).toHaveLength(4);
      expect(pressed(html)).toBe(1);
      expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*><span[^>]*>Sur<\/span>/);
      expect(problems).toEqual([]);
    }
  });

  it("con una lista se eligen varias, sin «Todas», y dice cuántas van", () => {
    const html = render(
      "es",
      bound(variable({ type: "list", itemType: "text", value: ["N", "E"] })),
    );
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(checked(html)).toBe(2);
    expect(plain(html)).toBe("Región Norte Sur Este 2 elegidas");
  });

  it("una variable de campo trae sus opciones en el documento y no necesita datos", () => {
    const field = variable({
      name: "metrica",
      label: "Métrica",
      type: "field",
      value: "venta",
      choices: [
        { field: "venta", label: "Venta" },
        { field: "unidades", label: "Unidades" },
      ],
    });
    const html = render("en", bound(field), null);
    expect(plain(html)).toBe("Métrica Venta Unidades");
    expect(pressed(html)).toBe(1);
  });

  it("con muchas opciones muestra la búsqueda, y con «nunca» no", () => {
    const many: WidgetResult = {
      ...regions,
      rows: Array.from({ length: 8 }, (_, i) => [`T${i}`, `Tienda ${i}`]),
      restRow: null,
    };
    const html = render("en", bound(variable()), many);
    expect(html).toContain('type="search"');
    expect(html).toContain(`aria-label="Search Región"`);
    expect(render("en", bound(variable()), many, { search: "never" })).not.toContain(
      'type="search"',
    );
    expect(render("en", bound(variable()), regions)).not.toContain('type="search"');
  });

  it("sin una variable que escribir lo dice, en vez de una lista que no haría nada", () => {
    for (const interactions of [
      undefined,
      { events: {}, variables: {}, emit: () => undefined },
      bound(variable({ type: "date_range", value: null })),
    ]) {
      expect(plain(renderChip("es", interactions))).toBe(words("es").unbound);
    }
  });
});

describe("cómo se dice «nada elegido»", () => {
  it("con su texto propio, en la ficha y en la lista; sin él, el de la app", () => {
    const options = { allLabel: "Todo el país" };
    const chip = renderChip("es", bound(variable()), regions, options);
    expect(chip).toContain('aria-label="Región: Todo el país"');
    expect(render("es", bound(variable()), regions, options)).toContain("Todo el país");
    expect(renderChip("es", bound(variable()))).toContain(
      `aria-label="Región: ${words("es").all}"`,
    );
  });
});

describe("la lista de una sola opción", () => {
  it("es un menú de filas, sin círculos: la elegida lleva su visto bueno", () => {
    const html = render("es", bound(variable({ value: "S" })));
    const rows = [...html.matchAll(/<button[^>]*data-choice=""[^>]*>.*?<\/button>/g)].map(
      (m) => m[0],
    );
    expect(rows.length).toBeGreaterThan(1);
    expect(html).not.toContain("rounded-pill");
    const chosen = rows.filter((row) => row.includes('aria-pressed="true"'));
    expect(chosen).toHaveLength(1);
    expect(chosen[0]).toContain("<svg");
    expect(rows.filter((row) => row.includes("<svg"))).toEqual(chosen);
  });
});
