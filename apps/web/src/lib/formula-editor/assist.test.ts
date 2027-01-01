import { FORMULA_FUNCTIONS, isSignFunction, parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import {
  asksAt,
  callAt,
  type FormulaName,
  piecesOf,
  placementOf,
  problemOf,
  suggestionsAt,
} from "./assist";

const NAMES: readonly FormulaName[] = [
  { insert: "[venta]", label: "Venta neta", kind: "measure" },
  { insert: "[ventas].[monto]", label: "Ventas · Monto", kind: "column" },
  { insert: "[ventas].[canal]", label: "Ventas · Canal", kind: "column" },
  { insert: "[comuna]", label: "Comuna", kind: "column" },
  { insert: "@meta", label: "Meta del mes", kind: "variable" },
];
const dataset = { kind: "dataset", isMeasure: () => false } as const;

describe("las piezas del texto", () => {
  it("cubren el texto entero, también lo que no se cerró", () => {
    for (const text of ["SUM([monto", 'IF([a] > 1, "si', "  @me", "1.5 + [x]] * ("]) {
      const pieces = piecesOf(text);
      expect(pieces.map(({ from, to }) => text.slice(from, to)).join("")).toBe(text);
    }
    expect(piecesOf("SUM([monto").at(-1)).toMatchObject({ kind: "name", open: true });
  });
});

describe("lo que se sugiere", () => {
  it("una palabra ofrece las funciones que empiezan así y los nombres que la contienen", () => {
    const found = suggestionsAt("1 + su", 6, NAMES);
    expect(found?.functions.map((fn) => fn.text)).toEqual(["SUM"]);
    expect(found).toMatchObject({ from: 4, to: 6 });
    const named = suggestionsAt("com", 3, NAMES);
    expect(named?.names.map((one) => one.insert)).toEqual(["[comuna]"]);
  });

  it("sin tildes ni mayúsculas: «vént» encuentra «Venta neta» y la reemplaza entera", () => {
    for (const typed of ["VÉNT", "vént", "Vent"]) {
      const found = suggestionsAt(typed, 4, NAMES);
      expect(
        found?.names.map((one) => one.insert),
        typed,
      ).toContain("[venta]");
      expect(found, typed).toMatchObject({ from: 0, to: 4 });
    }
    // With the accent at the end of what was written it also suggests, and replaces from the start.
    const placed = [{ insert: "[región]", label: "Región", kind: "column" as const }];
    for (const typed of ["regió", "REGIO", "regi"]) {
      const found = suggestionsAt(`1 + ${typed}`, 4 + typed.length, placed);
      expect(
        found?.names.map((one) => one.insert),
        typed,
      ).toEqual(["[región]"]);
      expect(found, typed).toMatchObject({ from: 4, to: 4 + typed.length });
    }
    const first = suggestionsAt("1 + ñan", 7, [
      { insert: "[ñandú]", label: "Ñandú", kind: "column" },
    ]);
    expect(first).toMatchObject({ from: 4, to: 7, names: [{ insert: "[ñandú]" }] });
    expect(piecesOf("vé[venta]").map((one) => one.kind)).toEqual(["word", "name"]);
  });

  it("dentro de un corchete, los nombres, y se reemplaza el nombre entero", () => {
    const found = suggestionsAt("SUM([mon", 8, NAMES);
    expect(found?.functions).toEqual([]);
    expect(found?.names.map((one) => one.insert)).toEqual(["[ventas].[monto]"]);
    expect(found).toMatchObject({ from: 4, to: 8 });
  });

  it("tras la tabla, la columna reemplaza también la tabla escrita", () => {
    const text = "SUM([ventas].[ca])";
    const found = suggestionsAt(text, 16, NAMES);
    expect(found?.names.map((one) => one.insert)).toEqual(["[ventas].[canal]"]);
    expect(found).toMatchObject({ from: 4, to: 17 });
  });

  it("tras una @, solo las variables", () => {
    expect(suggestionsAt("[venta] / @m", 12, NAMES)?.names.map((one) => one.insert)).toEqual([
      "@meta",
    ]);
  });

  it("dentro de un texto entre comillas no se sugiere nada", () => {
    expect(suggestionsAt('IF([a], "su', 11, NAMES)).toBeNull();
    expect(suggestionsAt('IF([a], "su", 1)', 10, NAMES)).toBeNull();
  });

  it("sin nada escrito, solo si se pide", () => {
    expect(suggestionsAt("1 + ", 4, NAMES)).toBeNull();
    const all = suggestionsAt("1 + ", 4, NAMES, true);
    expect(all?.names).toHaveLength(NAMES.length);
    expect(all?.functions.length).toBeGreaterThan(30);
  });
});

describe("la función donde está el cursor", () => {
  it("dice la función y en qué parte se escribe", () => {
    const text = 'IF([unidades] > 10, "Grande", ';
    expect(callAt(text, text.length)).toMatchObject({ fn: { id: "if" }, argument: 2 });
    expect(callAt("SUM(", 4)).toMatchObject({ fn: { id: "sum" }, argument: 0 });
  });

  it("la de más adentro, y al cerrarla, la de afuera", () => {
    const text = "ROUND(SUM([monto], [activo]) / 3, ";
    expect(callAt(text, 15)).toMatchObject({ fn: { id: "sum" }, argument: 0 });
    expect(callAt(text, 20)).toMatchObject({ fn: { id: "sum" }, argument: 1 });
    expect(callAt(text, text.length)).toMatchObject({ fn: { id: "round" }, argument: 1 });
  });

  it("sobre el nombre de una función, esa función", () => {
    expect(callAt("1 + AVERAGE([nota])", 6)).toMatchObject({ fn: { id: "average" } });
  });

  it("una coma dentro de un texto o un nombre no cuenta", () => {
    const text = 'IN([canal], "a, b", [x, y]';
    expect(callAt(text, text.length)).toMatchObject({ fn: { id: "in" }, argument: 2 });
  });

  it("fuera de toda función, ninguna; un paréntesis solo no es función", () => {
    expect(callAt("[a] + (1 + 2", 10)).toBeNull();
    expect(callAt("[a] + 1", 7)).toBeNull();
  });
});

describe("lo que se pide en cada lugar", () => {
  it("una cifra, salvo donde se resume una columna, va una tabla o se separa", () => {
    const at = (text: string) => asksAt(text, text.length);
    expect(at("")).toBe("figure");
    expect(at("1 + ")).toBe("figure");
    expect(at("SUM(")).toBe("row");
    expect(at("SUM(IF([a] > 1, ")).toBe("row");
    expect(at("SUM([a]) / ")).toBe("figure");
    expect(at("ROUND(")).toBe("figure");
    expect(at("COUNTROWS(")).toBe("table");
    expect(at("COUNTROWS([t], ")).toBe("row");
    expect(at("TOTAL(")).toBe("figure");
    expect(at("TOTAL([m], ")).toBe("cut");
  });

  it("tocar otro nombre seguido cambia el que se acaba de tocar", () => {
    const name: FormulaName = {
      insert: "[Lluvia]",
      label: "Lluvia",
      kind: "column",
      as: { figure: "SUM([Lluvia])" },
    };
    expect(placementOf("", [0, 0], name, null)).toEqual({
      from: 0,
      to: 0,
      insert: "SUM([Lluvia])",
    });
    expect(placementOf("[Venta]", [7, 7], name, [0, 7])).toMatchObject({ from: 0, to: 7 });
    expect(placementOf("[Venta] / ", [10, 10], name, null)).toMatchObject({ from: 10, to: 10 });
    expect(placementOf("SUM([Viento])", [4, 12], name, null)).toEqual({
      from: 4,
      to: 12,
      insert: "[Lluvia]",
    });
  });
});

describe("dónde está el problema", () => {
  it("lo que no se entiende, en su lugar", () => {
    const problem = problemOf("SUM([monto]) +* 2", dataset);
    expect(problem).toMatchObject({ reason: "syntax", from: 14, to: 15 });
  });

  it("lo que dice la revisión, en el lugar de su ruta", () => {
    const text = "SUM([monto]) / [nada]";
    const problem = problemOf(text, dataset, () => [
      { path: "/args/1", reason: "unknown_name", params: { name: "nada" } },
    ]);
    expect(problem).toMatchObject({ reason: "unknown_name" });
    expect(text.slice(problem?.from, problem?.to)).toBe("[nada]");
  });

  it("una ruta que no está en el texto marca la fórmula entera", () => {
    const text = "[margen] * 2";
    const problem = problemOf(text, dataset, () => [
      { path: "/args/0/args/3", reason: "wrong_type", params: {} },
    ]);
    expect(problem).toMatchObject({ from: 0, to: text.length });
  });

  it("un texto vacío todavía no tiene problema", () => {
    expect(problemOf("  ", dataset, () => [{ path: "", reason: "x", params: {} }])).toBeNull();
  });
});

describe("la ayuda de cada función", () => {
  const help = (messages: typeof es) => messages.formulaEditor.fn as Record<string, unknown>;

  it("cada función que se escribe con su nombre tiene ayuda en es y en, y nada sobra", () => {
    const written = [...FORMULA_FUNCTIONS.values()].filter((fn) => !isSignFunction(fn));
    const ids = written.map((fn) => fn.id).sort();
    expect(Object.keys(help(es)).sort()).toEqual(ids);
    expect(Object.keys(help(en)).sort()).toEqual(ids);
  });

  it("cada ejemplo se lee como fórmula, con la función que explica", () => {
    for (const messages of [es, en]) {
      for (const [id, entry] of Object.entries(help(messages))) {
        const { example, signature } = entry as { example: string; signature: string };
        const fn = FORMULA_FUNCTIONS.get(id);
        const parsed = parseFormula(example, dataset);
        expect(parsed.ok, `${id}: ${example}`).toBe(true);
        expect(example).toContain(`${fn?.text}(`);
        // It is written with its name and its parts between parentheses; without parts, it says
        // none.
        expect(signature, id).toMatch(new RegExp(`^${fn?.text}\\((.+)?\\)$`));
        const inside = signature.slice(signature.indexOf("(") + 1, -1);
        const parts = inside === "" ? 0 : inside.split(", ").length;
        expect(parts, id).toBeGreaterThanOrEqual(fn?.minimum ?? 0);
        if (fn?.args.length === 0) expect(parts, id).toBe(0);
      }
    }
  });
});
