import { describe, expect, it } from "vitest";
import { type DatasetColumn, plainColumn } from "../datasets";
import type { FormulaNode } from "./nodes";
import { calculateRows } from "./rows";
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
const settings = { timezone: "America/Santiago", weekStart: 1, today: "2026-03-10" };
const visitas = plainColumn("visitas", "integer");
const pasaron = plainColumn("pasaron", "integer");

describe("las columnas calculadas, fila a fila", () => {
  it("van después de las de la fuente, con su tipo y la misma cuenta que una fórmula", () => {
    const made = calculateRows([visitas, pasaron], {
      columns: [
        visitas,
        pasaron,
        calculated("no_entraron", "[pasaron] - [visitas]"),
        calculated("parte", "[no_entraron] / [pasaron]", "float"),
        calculated("frase", 'IF([visitas] > 100, "muchas", "pocas")', "text"),
        calculated("hoy", "TODAY()", "date"),
      ],
      settings,
    });
    expect(made?.columns.map(({ name, type }) => [name, type])).toEqual([
      ["visitas", "integer"],
      ["pasaron", "integer"],
      ["no_entraron", "decimal"],
      ["parte", "float"],
      ["frase", "text"],
      ["hoy", "date"],
    ]);
    expect(made?.complete([120, 480])).toEqual([120, 480, "360", 0.75, "muchas", "2026-03-10"]);
    // Sin una parte no hay resta, y una división por cero no es un error ni un cero.
    expect(made?.complete([null, 480])).toEqual([null, 480, null, null, "pocas", "2026-03-10"]);
    expect(made?.complete([5, 0])).toEqual([5, 0, "-5", null, "pocas", "2026-03-10"]);
  });

  it("no agrega nada si la tabla no tiene, o si las filas ya las traen", () => {
    expect(calculateRows([visitas], { columns: [visitas], settings })).toBeNull();
    const columns = [visitas, calculated("doble", "[visitas] * 2")];
    expect(calculateRows([visitas], { columns, settings }, new Set(["doble"]))).toBeNull();
  });

  it("manda la que declara la tabla si la fuente empieza a traer una con su nombre", () => {
    const columns = [visitas, calculated("doble", "[visitas] * 2")];
    const made = calculateRows([plainColumn("doble", "text"), visitas], { columns, settings });
    expect(made?.columns.map(({ name, type }) => [name, type])).toEqual([
      ["visitas", "integer"],
      ["doble", "decimal"],
    ]);
    expect(made?.complete(["otra cosa", 4])).toEqual([4, "8"]);
  });

  it("no entrega la que ya no se puede calcular, y deja las demás", () => {
    const columns = [
      visitas,
      pasaron,
      calculated("resta", "[pasaron] - [visitas]"),
      calculated("doble", "[visitas] * 2"),
    ];
    const names = (source: DatasetColumn[]) =>
      calculateRows(source, { columns, settings })?.columns.map(({ name }) => name);
    // Falta una, viene dos veces o ahora es texto.
    expect(names([visitas])).toEqual(["visitas", "doble"]);
    expect(names([visitas, pasaron, pasaron])).toEqual(["visitas", "pasaron", "pasaron", "doble"]);
    expect(names([visitas, plainColumn("pasaron", "text")])).toEqual([
      "visitas",
      "pasaron",
      "doble",
    ]);
  });

  it("encuentra por su lugar una columna que la consulta trae sin nombre", () => {
    const first = plainColumn("column_1", "integer");
    const made = calculateRows([{ name: "", type: "integer" as const }], {
      columns: [first, calculated("doble", "[column_1] * 2")],
      settings,
    });
    expect(made?.complete([3])).toEqual([3, "6"]);
  });
});
