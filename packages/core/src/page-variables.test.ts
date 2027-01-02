import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type Page, type PageVariable, validatePage } from "./page-document";
import { pageStateDocument } from "./page-state";
import {
  defaultVariableValue,
  parseVariableValue,
  variableValuesFrom,
  widgetDataVariables,
} from "./page-variables";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));

function allParts(): Page {
  const result = validatePage(fixture("page/v1-all-parts.json"));
  if (!result.ok) throw new Error("the fixture has to be valid");
  return result.page;
}

const DECLARED: Readonly<Record<PageVariable["type"], PageVariable>> = {
  date_range: { type: "date_range", default: null },
  date: { type: "date", default: null },
  text: { type: "text", default: null },
  number: { type: "number", default: null },
  boolean: { type: "boolean", default: null },
  choice: { type: "choice", default: null },
  list: { type: "list", itemType: "text", default: null },
  comparison: { type: "comparison", default: null },
  granularity: { type: "granularity", default: null },
  field: { type: "field", choices: [{ field: "venta" }, { field: "clientes" }], default: "venta" },
};

const RULES = new Set(["semana_comparable"]);

const GOOD: readonly [PageVariable["type"], unknown][] = [
  ["date_range", { kind: "fixed", from: "2026-01-01", to: "2026-01-01" }],
  ["date_range", { kind: "relative", preset: "last_days", days: 3660, previous: true }],
  ["date", { kind: "fixed", value: "2028-02-29" }],
  ["date", { kind: "relative", preset: "yesterday" }],
  ["text", ""],
  ["text", "t".repeat(1000)],
  ["number", -1e15],
  ["boolean", false],
  ["choice", "c".repeat(200)],
  ["list", []],
  ["list", Array.from({ length: 100 }, () => "x".repeat(200))],
  ["date_range", { kind: "relative", preset: "month_to_date", days: null, previous: false }],
  ["comparison", { kind: "previous_year" }],
  ["comparison", { kind: "shift", amount: 1000, unit: "week" }],
  ["comparison", { kind: "rule", name: "semana_comparable" }],
  ["granularity", "quarter"],
  ["field", "clientes"],
];

const BAD: readonly [PageVariable["type"], unknown][] = [
  ["date_range", { kind: "fixed", from: "2026-02-02", to: "2026-02-01" }],
  ["date_range", { kind: "fixed", from: "2026-02-30", to: "2026-03-01" }],
  ["date_range", { kind: "relative", preset: "this_month", days: 3, previous: false }],
  ["date_range", { kind: "relative", preset: "last_days", days: null, previous: false }],
  ["date_range", { kind: "fixed", from: "2026-01-01", to: "2026-01-02", sql: "x" }],
  ["date", { kind: "fixed", value: "2026-02-29" }],
  ["date", "2026-01-01"],
  ["text", 5],
  ["text", "t".repeat(1001)],
  ["text", "a\u0000b"],
  ["text", "a\ud800b"],
  ["number", "5"],
  ["number", Number.NaN],
  ["number", Number.POSITIVE_INFINITY],
  ["number", 1e16],
  ["boolean", "true"],
  ["choice", ""],
  ["choice", "c".repeat(201)],
  ["list", ["a", 1]],
  ["list", ["a\u0000"]],
  ["list", Array.from({ length: 101 }, () => "a")],
  ["list", "a"],
  ["comparison", { kind: "shift", amount: 0, unit: "week" }],
  ["granularity", "decade"],
  ["field", "costo"],
  ["field", null],
  ["text", undefined],
];

describe("el valor de una variable se revisa contra su tipo", () => {
  it.each(GOOD)("%s acepta %j", (type, raw) => {
    expect(parseVariableValue(DECLARED[type], raw, RULES)).toEqual({ ok: true, value: raw });
  });

  it.each(BAD)("%s rechaza %j", (type, raw) => {
    expect(parseVariableValue(DECLARED[type], raw, RULES)).toEqual({ ok: false });
  });

  it("dos valores iguales se escriben igual aunque lleguen con las claves en otro orden", () => {
    // Postgres reorders the keys of a `jsonb`: the saved default value does not bring them in order.
    const shuffled = { previous: false, days: null, preset: "this_month", kind: "relative" };
    const ordered = { kind: "relative", preset: "this_month", days: null, previous: false };
    const value = defaultVariableValue({ type: "date_range", default: shuffled as never });
    expect(JSON.stringify(value)).toBe(JSON.stringify(ordered));
  });

  it("de afuera no entra una regla que la página no nombra; la del valor por defecto sí", () => {
    const page = {
      variables: {
        propia: { type: "comparison" as const, default: { kind: "rule" as const, name: "una" } },
      },
      widgets: [],
    };
    const given = (name: string) =>
      variableValuesFrom(page, { propia: { kind: "rule", name } }).propia;
    expect(given("una")).toEqual({ kind: "rule", name: "una" });
    expect(given("otra")).toEqual({ kind: "rule", name: "una" });
    expect(parseVariableValue(DECLARED.comparison, { kind: "rule", name: "otra" }, RULES)).toEqual({
      ok: false,
    });
  });

  it("a choice the page says what it offers takes only that, or nothing (ADR 0432)", () => {
    const declared = {
      type: "choice" as const,
      choices: [{ value: "comparables", label: "Comparables" }, { value: "nuevas" }],
      default: "comparables",
    };
    const parsed = (raw: unknown) => parseVariableValue(declared, raw, RULES);
    expect(parsed("nuevas")).toEqual({ ok: true, value: "nuevas" });
    expect(parsed(null)).toEqual({ ok: true, value: null });
    expect(parsed("otra")).toEqual({ ok: false });
    expect(
      variableValuesFrom({ variables: { ver: declared }, widgets: [] }, { ver: "otra" }),
    ).toEqual({ ver: "comparables" });
  });

  it("toda forma de valor que se acepta se puede recordar", () => {
    // The shapes are in two schemas (the variable and what is remembered): they are compared here.
    for (const [, value] of GOOD) {
      const saved = pageStateDocument.serialize({ variables: { x: value as never } });
      expect(pageStateDocument.parse(saved).value.variables.x).toEqual(value);
    }
  });

  it("de lo que llega solo salen las variables declaradas, y lo que no calza vale su defecto", () => {
    const declared = { texto: DECLARED.text, campo: DECLARED.field, numero: DECLARED.number };
    expect(
      variableValuesFrom(
        { variables: declared, widgets: [] },
        { texto: "norte", campo: "costo", otra: "x" },
      ),
    ).toEqual({
      texto: "norte",
      campo: "venta",
      numero: null,
    });
    for (const given of [null, undefined, "texto", 5, ["texto"]]) {
      expect(variableValuesFrom({ variables: declared, widgets: [] }, given)).toEqual({
        texto: null,
        campo: "venta",
        numero: null,
      });
    }
  });
});

describe("de qué variables dependen los datos de un widget", () => {
  it("son las mismas que `checkPage` dice que su enlace nombra", () => {
    const page = allParts();
    // With none declared, the page check names each use with its path.
    const result = validatePage({
      ...(fixture("page/v1-all-parts.json") as object),
      variables: {},
    });
    if (result.ok) throw new Error("without variables it cannot be valid");
    const named = page.widgets.map((_, i) =>
      [
        ...new Set(
          result.problems
            .filter((p) => p.reason === "unknown_variable")
            .filter((p) => p.path.startsWith(`/widgets/${i}/data/`))
            .map((p) => String(p.params.name)),
        ),
      ].sort(),
    );
    expect(page.widgets.map(widgetDataVariables)).toEqual(named);
    expect(named.flat().length).toBeGreaterThan(3);
  });

  it("una variable que solo decide si se ve, o que solo escribe una interacción, no cuenta", () => {
    const widget = {
      visibleWhen: [{ kind: "variable_set", name: "modo" }],
      interactions: [{ on: "click", action: "set_variable", variable: "region" }],
      options: { scope: { kind: "variable", name: "zona" } },
      data: { dataset: "ventas", params: { r: { kind: "variable", name: "periodo" } }, slots: {} },
    } as unknown as Page["widgets"][number];
    expect(widgetDataVariables(widget)).toEqual(["periodo"]);
  });
});
