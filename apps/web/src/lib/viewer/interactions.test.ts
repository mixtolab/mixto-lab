/**
 * What a widget event does (ADR 0195): which variable it writes, which goes back to the page value
 * and which page it opens, and how the address is left.
 */
import type { PageVariableValue } from "@mixto/core";
import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { fitsVariable, resolveEvent, valueFromCell, widgetInteractionView } from "./interactions";
import type { ViewInteraction, ViewVariable } from "./model";
import { changeSearch, passSearch, variableSearch } from "./variables-url";

const variable = (
  name: string,
  type: ViewVariable["type"],
  value: PageVariableValue,
  more: Partial<ViewVariable> = {},
): ViewVariable => ({
  name,
  label: name,
  type,
  value,
  default: null,
  remember: false,
  itemType: null,
  choices: [],
  ...more,
});

const result: WidgetResult = {
  columns: [
    { name: "zona", type: "text", role: "dimension" },
    { name: "ventas", type: "integer", role: "measure" },
    { name: "dia", type: "date", role: "dimension" },
  ],
  rows: [
    ["Norte", 120, "2026-03-01"],
    ["Sur", 80, "2026-03-02"],
    [null, 5, null],
  ],
  slots: {},
  restRow: null,
  rowsBeforeLimit: 3,
  truncated: false,
};

const zona = variable("zona", "choice", null);
const ciudad = variable("ciudad", "choice", "Lima", { default: "Todas" });
const zonas = variable("zonas", "list", ["Norte"], { itemType: "text" });

describe("resolveEvent", () => {
  it("un control escribe su valor en la variable de su set_variable", () => {
    const out = resolveEvent({
      interactions: [{ on: "change", action: "set_variable", variable: "zona", from: null }],
      event: "change",
      detail: { value: "Sur" },
      result: null,
      variables: [zona],
    });
    expect([...out.changes]).toEqual([["zona", "Sur"]]);
    expect(out.reset).toEqual([]);
    expect(out.open).toBeNull();
  });

  it("no aplica un valor que no es del tipo de la variable, ni un evento que el documento no nombra", () => {
    const interactions: ViewInteraction[] = [
      { on: "change", action: "set_variable", variable: "zona", from: null },
    ];
    const wrong = resolveEvent({
      interactions,
      event: "change",
      detail: { value: 7 },
      result: null,
      variables: [zona],
    });
    expect(wrong.changes.size).toBe(0);
    const other = resolveEvent({
      interactions,
      event: "otro",
      detail: { value: "Sur" },
      result: null,
      variables: [zona],
    });
    expect(other.changes.size).toBe(0);
  });

  it("la cascada: el control padre escribe lo suyo y devuelve al hijo al valor de la página", () => {
    const out = resolveEvent({
      interactions: [
        { on: "change", action: "set_variable", variable: "zona", from: null },
        { on: "change", action: "clear_variables", variables: ["ciudad"] },
      ],
      event: "change",
      detail: { value: "Sur" },
      result: null,
      variables: [zona, ciudad],
    });
    expect([...out.changes]).toEqual([["zona", "Sur"]]);
    expect(out.reset).toEqual(["ciudad"]);
  });

  it("choosing again what is already chosen leaves the child, however the parent is written", () => {
    const cascade = (parent: ViewVariable, detail: { value?: PageVariableValue; row?: number }) =>
      resolveEvent({
        interactions: [
          {
            on: "change",
            action: "set_variable",
            variable: parent.name,
            from: detail.row === undefined ? null : "zona",
          },
          { on: "change", action: "clear_variables", variables: ["ciudad"] },
        ],
        event: "change",
        detail,
        result,
        variables: [parent, ciudad],
      });
    const kept = [
      cascade({ ...zona, value: "Sur" }, { value: "Sur" }),
      // Nothing chosen, and «all» is chosen again.
      cascade(zona, { value: null }),
      cascade(variable("zonas", "list", ["Norte", "Sur"]), { value: ["Norte", "Sur"] }),
      cascade(
        variable("periodo", "date_range", {
          kind: "relative",
          preset: "this_month",
          days: null,
          previous: false,
        }),
        { value: { previous: false, days: null, preset: "this_month", kind: "relative" } },
      ),
    ];
    for (const out of kept) {
      expect([...out.changes]).toEqual([]);
      expect(out.reset).toEqual([]);
    }
    // What does move the parent still returns the child to the value of the page: another value,
    // the same list in another order, and a cell that is taken out by repeating it.
    const moved = [
      cascade({ ...zona, value: "Sur" }, { value: "Norte" }),
      cascade(variable("zonas", "list", ["Norte", "Sur"]), { value: ["Sur", "Norte"] }),
      cascade({ ...zona, value: "Sur" }, { row: 1 }),
    ];
    for (const out of moved) expect(out.reset).toEqual(["ciudad"]);
  });

  it("an event that writes two variables clears as soon as one moves", () => {
    const run = (metric: string) =>
      resolveEvent({
        interactions: [
          { on: "change", action: "set_variable", variable: "zona", from: null },
          { on: "change", action: "set_variable", variable: "metrica", from: null },
          { on: "change", action: "clear_variables", variables: ["ciudad", "zona"] },
        ],
        event: "change",
        detail: { value: "Sur" },
        result: null,
        variables: [{ ...zona, value: "Sur" }, variable("metrica", "choice", metric), ciudad],
      });
    // Nothing moves: the other variable stays, and the one the event also names to clear is
    // cleared, because the document asks for it by name.
    expect(run("Sur").reset).toEqual(["zona"]);
    expect(run("Norte").reset).toEqual(["ciudad", "zona"]);
  });

  it("limpiar solo algunas de las que el evento nombra, nunca una que no nombra", () => {
    const out = resolveEvent({
      interactions: [{ on: "clear", action: "clear_variables", variables: ["zona", "ciudad"] }],
      event: "clear",
      detail: { only: ["ciudad", "zonas"] },
      result: null,
      variables: [zona, ciudad, zonas],
    });
    expect(out.reset).toEqual(["ciudad"]);
  });

  it("la selección cruzada escribe la celda del punto, y repetirla la quita", () => {
    const interactions: ViewInteraction[] = [
      { on: "select", action: "set_variable", variable: "zona", from: "zona" },
    ];
    const first = resolveEvent({
      interactions,
      event: "select",
      detail: { row: 1 },
      result,
      variables: [zona],
    });
    expect([...first.changes]).toEqual([["zona", "Sur"]]);
    const again = resolveEvent({
      interactions,
      event: "select",
      detail: { row: 1 },
      result,
      variables: [{ ...zona, value: "Sur" }],
    });
    expect([...again.changes]).toEqual([["zona", null]]);
  });

  it("un punto sin fila, sin esa columna o con una celda que no sirve no escribe nada", () => {
    const at = (row: number | undefined, from: string) =>
      resolveEvent({
        interactions: [{ on: "select", action: "set_variable", variable: "zona", from }],
        event: "select",
        detail: row === undefined ? {} : { row },
        result,
        variables: [zona],
      }).changes.size;
    expect(at(undefined, "zona")).toBe(0);
    expect(at(9, "zona")).toBe(0);
    expect(at(0, "no_esta")).toBe(0);
    expect(at(0, "ventas")).toBe(0);
    expect(at(2, "zona")).toBe(0);
  });

  it("abre otra página con un valor fijo, una variable como queda y una celda del punto", () => {
    const out = resolveEvent({
      interactions: [
        { on: "select", action: "set_variable", variable: "zona", from: "zona" },
        {
          on: "select",
          action: "open_page",
          slug: "detalle",
          pass: {
            zona: { kind: "variable", name: "zona" },
            dia: { kind: "point", field: "dia" },
            modo: { kind: "value", value: "tabla" },
            falta: { kind: "variable", name: "no_esta" },
          },
        },
      ],
      event: "select",
      detail: { row: 0 },
      result,
      variables: [zona],
    });
    expect(out.open?.slug).toBe("detalle");
    expect(Object.fromEntries(out.open?.pass ?? [])).toEqual({
      zona: "Norte",
      dia: "2026-03-01",
      modo: "tabla",
    });
    expect(out.missingTarget).toBe(false);
  });

  it("dice que el destino no está cuando la página no se puede abrir", () => {
    const out = resolveEvent({
      interactions: [{ on: "select", action: "open_page", slug: null, pass: {} }],
      event: "select",
      detail: { row: 0 },
      result,
      variables: [],
    });
    expect(out.open).toBeNull();
    expect(out.missingTarget).toBe(true);
  });
});

describe("valueFromCell", () => {
  it("en una lista suma el elemento y, si ya estaba, lo saca", () => {
    expect(valueFromCell(zonas, "Sur")).toEqual({ value: ["Norte", "Sur"] });
    expect(valueFromCell(zonas, "Norte")).toEqual({ value: null });
    expect(valueFromCell(zonas, 4)).toBeNull();
  });

  it("escribe cada tipo desde su celda", () => {
    expect(valueFromCell(variable("d", "date", null), "2026-03-01T00:00:00Z")).toEqual({
      value: { kind: "fixed", value: "2026-03-01" },
    });
    expect(valueFromCell(variable("n", "number", null), 4.5)).toEqual({ value: 4.5 });
    expect(valueFromCell(variable("n", "number", null), Number.NaN)).toBeNull();
    expect(valueFromCell(variable("t", "text", null), 12)).toEqual({ value: "12" });
    expect(valueFromCell(variable("g", "granularity", null), "day")).toBeNull();
  });

  it("una variable de campo solo toma un candidato y nunca queda sin valor", () => {
    const campo = variable("campo", "field", "ventas", {
      choices: [
        { field: "ventas", label: "Ventas" },
        { field: "margen", label: "Margen" },
      ],
    });
    expect(valueFromCell(campo, "margen")).toEqual({ value: "margen" });
    expect(valueFromCell(campo, "ventas")).toEqual({ value: "ventas" });
    expect(valueFromCell(campo, "otra")).toBeNull();
    expect(fitsVariable(campo, null)).toBe(false);
    expect(fitsVariable(campo, "otra")).toBe(false);
  });
});

describe("a choice the page says what it offers (ADR 0412)", () => {
  const universo = variable("universo", "choice", null, {
    choices: [
      { field: "comparables", label: "Comparables" },
      { field: "nuevas", label: "Nuevas" },
    ],
  });

  it("takes what it offers, or nothing, and no other value", () => {
    expect(fitsVariable(universo, "nuevas")).toBe(true);
    expect(fitsVariable(universo, null)).toBe(true);
    expect(fitsVariable(universo, "otra")).toBe(false);
    expect(valueFromCell(universo, "nuevas")).toEqual({ value: "nuevas" });
    expect(valueFromCell(universo, "otra")).toBeNull();
  });

  it("one that says nothing takes whatever its data bring", () => {
    expect(fitsVariable(zona, "otra")).toBe(true);
  });
});

describe("widgetInteractionView", () => {
  it("un widget ve solo las variables que nombran sus interacciones", () => {
    const view = widgetInteractionView(
      [
        { on: "change", action: "set_variable", variable: "zona", from: null },
        { on: "change", action: "clear_variables", variables: ["ciudad"] },
        { on: "select", action: "set_variable", variable: "zona", from: "zona" },
        { on: "select", action: "open_page", slug: "detalle", pass: {} },
      ],
      [zona, ciudad, zonas],
    );
    expect(Object.keys(view.variables).sort()).toEqual(["ciudad", "zona"]);
    expect(view.variables.ciudad?.isDefault).toBe(false);
    expect(view.variables.zona?.isDefault).toBe(true);
    expect(view.events).toEqual({
      change: { writes: ["zona"], selects: [], clears: ["ciudad"], opens: false },
      select: {
        writes: [],
        selects: ["zona"],
        fields: { zona: "zona" },
        clears: [],
        opens: true,
      },
    });
  });
});

describe("changeSearch", () => {
  const long = "x".repeat(60);
  const a = { name: "a", value: long, default: null };
  const b = { name: "b", value: "corto", default: null };
  // Both fit as they are; a longer `b` does not fit next to `a`.
  const max = variableSearch([a, b]).search.length + 10;

  it("aplica un cambio que cabe", () => {
    const out = changeSearch([a, b], new Map([["b", "otro"]]), "?pestana=1", max);
    expect(out).toEqual({ ok: true, search: `?pestana=1&v.a=${long}&v.b=otro` });
  });

  it("no deja crecer: un cambio que sacaría a otra variable de la dirección no se aplica", () => {
    // `b` grows and is still shorter than `a`: without the guard, the one that falls off is `a`,
    // without warning.
    const grown = "y".repeat(40);
    expect(variableSearch([a, { ...b, value: grown }], "", max).omitted).toEqual(["a"]);
    expect(changeSearch([a, b], new Map([["b", grown]]), "", max)).toEqual({ ok: false });
  });

  it("tampoco aplica un cambio cuyo propio valor no cabe", () => {
    expect(changeSearch([a, b], new Map([["b", "z".repeat(200)]]), "", max)).toEqual({ ok: false });
  });

  it("una variable que ya no cabía antes no frena el cambio de otra", () => {
    const huge = { name: "c", value: "w".repeat(500), default: null };
    expect(variableSearch([a, b, huge], "", max).omitted).toEqual(["c"]);
    const out = changeSearch([a, b, huge], new Map([["b", "otro"]]), "", max);
    expect(out).toEqual({ ok: true, search: `?v.a=${long}&v.b=otro` });
  });
});

describe("passSearch", () => {
  it("escribe los valores por nombre, con las formas de la dirección", () => {
    const out = passSearch(
      new Map<string, PageVariableValue | readonly (string | number | null)[]>([
        ["zona", "Norte"],
        ["dias", { kind: "relative", preset: "last_days", days: 30, previous: false }],
        ["nada", null],
        ["lista", ["a", null, 2]],
      ]),
    );
    expect(out).toEqual({
      ok: true,
      search: "?v.dias=last_days.30&v.lista=a&v.lista=2&vn=nada&v.zona=Norte",
    });
  });

  it("si no cabe no arma una dirección a medias", () => {
    expect(passSearch(new Map([["zona", "x".repeat(50)]]), 20)).toEqual({ ok: false });
  });
});
