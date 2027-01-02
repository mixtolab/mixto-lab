import { describe, expect, it } from "vitest";
import { type DataAccessPolicy, decideAccess } from "../data-access";
import { type DatasetColumn, plainColumn } from "../datasets";
import {
  accessOverCalculated,
  calculatedColumns,
  calculatesWithToday,
  checkCalculatedColumns,
  checkColumnFormula,
  dividingColumns,
  hasCalculated,
  measuredWithCalculated,
  queriedColumns,
  withCalculatedFrom,
} from "./columns";
import type { FormulaNode } from "./nodes";
import { printFormula } from "./print";
import { parseFormula } from "./text";

const formulaOf = (text: string): FormulaNode => {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(parsed.problem.reason);
  return parsed.formula;
};
const calculated = (
  name: string,
  text: string,
  type: DatasetColumn["type"] = "decimal",
): DatasetColumn => ({ ...plainColumn(name, type), formula: formulaOf(text) });

const visitas = plainColumn("visitas", "integer");
const pasaron = plainColumn("pasaron", "integer");
const tienda = plainColumn("tienda", "text");

describe("las columnas calculadas de una tabla", () => {
  it("una que nombra a otra calculada queda escrita con las columnas de la consulta", () => {
    const columns = [
      visitas,
      pasaron,
      calculated("no_entraron", "[pasaron] - [visitas]"),
      calculated("parte", "[no_entraron] / [pasaron]", "float"),
    ];
    const [first, second] = calculatedColumns(columns);
    expect(first?.uses).toEqual(["pasaron", "visitas"]);
    expect(printFormula(second?.formula as FormulaNode)).toBe(
      "([pasaron] - [visitas]) / [pasaron]",
    );
    expect(second?.uses).toEqual(["pasaron", "visitas"]);
    expect(queriedColumns(columns)).toEqual([visitas, pasaron]);
    expect(checkCalculatedColumns(columns)).toEqual([]);
  });

  it("no se calcula una que termina nombrándose, y al guardar se dice", () => {
    const columns = [visitas, calculated("a", "[b] + 1"), calculated("b", "[a] + [visitas]")];
    expect(calculatedColumns(columns)).toEqual([]);
    expect(checkCalculatedColumns(columns)).toEqual([
      { path: "columns[1].formula", problem: "cycle" },
      { path: "columns[2].formula", problem: "cycle" },
    ]);
    const self = checkColumnFormula(
      [visitas],
      { name: "a", formula: formulaOf("[a] + [visitas]") },
      null,
    );
    expect(self).toMatchObject({ ok: false, problems: [{ reason: "cycle" }] });
  });

  it("rechaza un resumen, una columna que no está y un tipo que la fórmula no da", () => {
    const problems = (text: string, type?: DatasetColumn["type"]) =>
      checkCalculatedColumns([visitas, tienda, calculated("x", text, type)]);
    expect(problems("SUM([visitas])")).toEqual([
      { path: "columns[2].formula", problem: "mixed_levels" },
    ]);
    expect(problems("[visita] + 1")).toEqual([
      { path: "columns[2].formula", problem: "unknown_name" },
    ]);
    expect(problems("[visitas] / 2", "decimal")).toEqual([
      { path: "columns[2].type", problem: "calculated_type" },
    ]);
    expect(problems("[visitas] + [tienda]")).toEqual([
      { path: "columns[2].formula", problem: "wrong_type" },
    ]);
    expect(problems("UPPER([tienda])", "text")).toEqual([]);
  });

  it("no acepta un nombre repetido ni una columna de la consulta después de una calculada", () => {
    expect(checkCalculatedColumns([visitas, calculated("visitas", "1 + 1")])).toEqual([
      { path: "columns[1].name", problem: "duplicate" },
    ]);
    expect(
      checkCalculatedColumns([visitas, calculated("doble", "[visitas] * 2"), pasaron]),
    ).toEqual([{ path: "columns[2]", problem: "calculated_not_last" }]);
    // Dos de la consulta con el mismo nombre: la fórmula no sabe cuál.
    expect(
      checkCalculatedColumns([visitas, visitas, calculated("doble", "[visitas] * 2")]),
    ).toEqual([{ path: "columns[2].formula", problem: "ambiguous_field" }]);
  });

  it("no suma dos monedas, si se sabe la del espacio", () => {
    const pesos = { ...plainColumn("venta", "decimal"), format: "currency" as const };
    const dollars = { ...pesos, name: "costo", currency: "USD" };
    const formula = formulaOf("[venta] - [costo]");
    expect(checkColumnFormula([pesos, dollars], { name: "x", formula }, "CLP")).toMatchObject({
      ok: false,
      problems: [{ reason: "mixed_units" }],
    });
    expect(checkColumnFormula([pesos, dollars], { name: "x", formula }, "USD").ok).toBe(true);
  });
});

describe("lo que se pregunta de las columnas de una tabla", () => {
  const columns = [
    visitas,
    pasaron,
    calculated("no_entraron", "[pasaron] - [visitas]"),
    calculated("parte", "[no_entraron] / [pasaron]", "float"),
    calculated("hoy", "TODAY()", "date"),
    calculated("fijo", "1 + 1"),
  ];

  it("si tiene calculadas, y si alguna depende del día", () => {
    expect(hasCalculated([visitas])).toBe(false);
    expect(hasCalculated(columns)).toBe(true);
    expect(calculatesWithToday(columns)).toBe(true);
    expect(calculatesWithToday(columns, new Set(["parte", "visitas"]))).toBe(false);
    expect(calculatesWithToday(columns, new Set(["hoy"]))).toBe(true);
  });

  it("las que salen de una división, también a través de otra y si nada la redondea", () => {
    const shares = [
      ...columns,
      calculated("doble", "[parte] * 2", "float"),
      calculated("redonda", "ROUND([parte], 1)", "float"),
    ];
    expect([...dividingColumns(shares)]).toEqual(["parte", "doble"]);
  });

  it("una columna y las que salen de ella, también a través de otra", () => {
    expect([...withCalculatedFrom(["visitas"], columns)]).toEqual([
      "visitas",
      "no_entraron",
      "parte",
    ]);
    expect([...withCalculatedFrom([], columns)]).toEqual([]);
    expect([...withCalculatedFrom(["tienda"], columns)]).toEqual(["tienda"]);
  });

  it("también dice cuáles salen de una que ya es calculada, y una vuelta no la deja dando vueltas", () => {
    const columns = [
      pasaron,
      calculated("cuatro", "[doble] * 2"),
      calculated("doble", "[pasaron] * 2"),
      calculated("ocho", "[cuatro] * 2"),
      calculated("ida", "[vuelta] + 1"),
      calculated("vuelta", "[ida] + 1"),
    ];
    expect(withCalculatedFrom(["doble"], columns)).toEqual(new Set(["doble", "cuatro", "ocho"]));
    expect(withCalculatedFrom(["ida"], columns)).toEqual(new Set(["ida", "vuelta"]));
  });
});

describe("volver a correr la consulta de una tabla con calculadas", () => {
  const visible = { ...calculated("no_entraron", "[pasaron] - [visitas]"), label: "No entraron" };
  const columns = [{ ...visitas, label: "Visitas" }, pasaron, visible];

  it("conserva las calculadas al final, con sus ajustes, vengan o no en lo medido", () => {
    const bare = [visitas, pasaron, tienda];
    const expected = [{ ...visitas, label: "Visitas" }, pasaron, tienda, visible];
    expect(measuredWithCalculated(columns, bare)).toEqual(expected);
    expect(
      measuredWithCalculated(columns, [...bare, plainColumn("no_entraron", "decimal")]),
    ).toEqual(expected);
  });

  it("si cambia el tipo de una, cambia el de la calculada y el de la que sale de ella", () => {
    const chained = [
      pasaron,
      calculated("doble", "[pasaron] * 2"),
      calculated("cuatro", "[doble] * 2"),
    ];
    const types = measuredWithCalculated(chained, [plainColumn("pasaron", "float")]).map(
      ({ type }) => type,
    );
    expect(types).toEqual(["float", "float", "float"]);
  });

  it("si falta la columna que usa, la calculada queda como estaba y al guardar se dice", () => {
    const left = measuredWithCalculated(columns, [visitas]);
    expect(left).toEqual([{ ...visitas, label: "Visitas" }, visible]);
    expect(checkCalculatedColumns(left)).toEqual([
      { path: "columns[1].formula", problem: "unknown_name" },
    ]);
  });
});

describe("quién recibe una columna calculada", () => {
  const columns = [
    plainColumn("venta", "decimal"),
    plainColumn("costo", "decimal"),
    plainColumn("sueldo", "decimal"),
    calculated("margen", "[venta] - [costo]"),
    calculated("parte", "[margen] / [venta]", "float"),
    calculated("gasto", "[costo] + [sueldo]"),
    calculated("doble", "[venta] * 2"),
  ];
  const policy: DataAccessPolicy = {
    rows: [],
    columns: [
      { column: "costo", class: "sensitive" },
      { column: "sueldo", class: "hidden" },
    ],
  };
  const decide = (seesSensitive: boolean) =>
    accessOverCalculated(decideAccess(policy, { grants: new Map(), seesSensitive }), columns);

  it("es tan cerrada como la más cerrada de las que usa, también a través de otra", () => {
    expect(decide(false)).toMatchObject({
      masked: ["costo", "margen", "parte"],
      hidden: ["gasto", "sueldo"],
      derived: ["gasto", "margen", "parte"],
      required: ["costo", "sueldo"],
    });
  });

  it("cerrar una calculada cierra las que salen de ella, aunque lo que ella usa esté a la vista", () => {
    const own = [
      pasaron,
      calculated("secreta", "[pasaron] * 3"),
      calculated("copia", "[secreta] + 0"),
    ];
    const closed = { ...policy, columns: [{ column: "secreta", class: "hidden" as const }] };
    const decision = decideAccess(closed, { grants: new Map(), seesSensitive: true });
    expect(accessOverCalculated(decision, own)).toMatchObject({
      masked: [],
      hidden: ["copia", "secreta"],
      derived: ["copia"],
    });
  });

  it("quien ve lo sensible la recibe; lo oculto sigue oculto para todos", () => {
    expect(decide(true)).toMatchObject({ masked: [], hidden: ["gasto", "sueldo"] });
  });

  it("sin nada cerrado la decisión queda como estaba", () => {
    expect(accessOverCalculated(null, columns)).toBeNull();
    const open = decideAccess(policy, { grants: new Map(), seesSensitive: true });
    const plain = columns.slice(0, 3);
    expect(accessOverCalculated(open, plain)).toBe(open);
  });
});
