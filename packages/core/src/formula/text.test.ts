import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { FORMULA_FUNCTIONS } from "./catalog";
import {
  FORMULA_MAX_DEPTH,
  FORMULA_MAX_NODES,
  FORMULA_MAX_TEXT,
  type FormulaNode,
  fitsFormulaLimits,
} from "./nodes";
import { printFormula } from "./print";
import { randomRowFormula, seededRandom } from "./random-formulas";
import { formulaSchema } from "./schema";
import { type FormulaNaming, parseFormula } from "./text";

const DATASET: FormulaNaming = { kind: "dataset", isMeasure: (name) => name === "venta" };
const ROW: FormulaNaming = { kind: "dataset", isMeasure: () => false };
const MODEL: FormulaNaming = { kind: "model" };

function read(text: string, naming: FormulaNaming = ROW): FormulaNode {
  const parsed = parseFormula(text, naming);
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  return parsed.formula;
}
/** The text with all its parentheses: it shows how it was read. */
function shape(node: FormulaNode): string {
  if (node.kind !== "call") return printFormula(node);
  return `${node.fn}(${node.args.map(shape).join(" ")})`;
}
function problem(text: string, naming: FormulaNaming = ROW) {
  const parsed = parseFormula(text, naming);
  return parsed.ok ? "se leyó" : [parsed.at, parsed.problem.reason, parsed.problem.params.expected];
}

describe("leer una fórmula", () => {
  it.each([
    ["1 + 2 * 3", "add(1 multiply(2 3))"],
    ["(1 + 2) * 3", "multiply(add(1 2) 3)"],
    ["1 - 2 - 3", "subtract(subtract(1 2) 3)"],
    ["1 - (2 - 3)", "subtract(1 subtract(2 3))"],
    ["-[a] * 2", "multiply(negate([a]) 2)"],
    ["2 - -3", "subtract(2 negate(3))"],
    ['[a] & [b] = "x"', 'equal(concat([a] [b]) "x")'],
    ["1 + 1 > 2 - 5", "greater(add(1 1) subtract(2 5))"],
    ["if([a]>=1,true,FALSE)", "if(greater_or_equal([a] 1) TRUE FALSE)"],
    ["TODAY()", "today()"],
    ["007 + 0.50", "add(7 0.50)"],
    ["[a]\n  +\t@meta", "add([a] @meta)"],
  ])("%s", (text, expected) => {
    expect(shape(read(text))).toBe(expected);
  });

  it("un nombre lleva corchetes y un texto lleva comillas, los dos escritos dos veces", () => {
    expect(read('[precio [x]] "neto"]')).toEqual({ kind: "column", name: 'precio [x] "neto"' });
    expect(read('"dijo ""hola"" ]"')).toEqual({
      kind: "value",
      type: "text",
      value: 'dijo "hola" ]',
    });
  });

  it("en un modelo un nombre solo es una medida, y una columna va con su tabla", () => {
    expect(read("[venta]", MODEL)).toEqual({ kind: "measure", name: "venta" });
    expect(read("[ventas].[importe]", MODEL)).toEqual({
      kind: "column",
      table: "ventas",
      name: "importe",
    });
    expect(read("COUNTROWS([ventas])", MODEL)).toEqual({
      kind: "call",
      fn: "countrows",
      args: [{ kind: "table", name: "ventas" }],
    });
  });

  it("en un modelo, un corte es una dimensión: se guarda sin tabla, y se vuelve a escribir igual", () => {
    const text = "TOTAL([venta], [zona])";
    const formula = read(text, MODEL);
    expect(formula).toEqual({
      kind: "call",
      fn: "total",
      args: [
        { kind: "measure", name: "venta" },
        { kind: "column", name: "zona" },
      ],
    });
    expect(printFormula(formula)).toBe(text);
    expect(read(`${text} + [zona]`, MODEL)).toMatchObject({ args: [{}, { kind: "measure" }] });
  });

  it("en un widget, dentro de un resumen o en un corte es una columna; fuera, la medida", () => {
    const formula = read("SUM([venta]) / [venta] + TOTAL([venta], [venta]) + [venta]", DATASET);
    const kinds: string[] = [];
    const visit = (node: FormulaNode): void => {
      if (node.kind === "call") node.args.forEach(visit);
      else kinds.push(node.kind);
    };
    visit(formula);
    expect(kinds).toEqual(["column", "measure", "measure", "column", "measure"]);
    expect(read(printFormula(formula), DATASET)).toEqual(formula);
  });

  it("dice dónde está cada parte", () => {
    const text = "1 + ROUND([a], 2)";
    const parsed = parseFormula(text, ROW);
    if (!parsed.ok) throw new Error("no se leyó");
    const at = (path: string) => text.slice(...(parsed.spans.get(path) ?? [0, 0]));
    expect(at("")).toBe(text);
    expect(at("/args/1")).toBe("ROUND([a], 2)");
    expect(at("/args/1/args/0")).toBe("[a]");
  });

  it.each([
    ["", 0, "syntax", "value"],
    ["1 +", 3, "syntax", "value"],
    ["(1", 2, "syntax", ")"],
    ["1 2", 2, "syntax", "operator"],
    ["1 < 2 < 3", 6, "syntax", "AND"],
    ["1,5 + 2", 1, "syntax", "operator"],
    ["[a", 0, "syntax", "formula"],
    ['"a', 0, "syntax", "formula"],
    ["[a] ; [b]", 4, "syntax", "formula"],
    ["ROUND [a]", 6, "syntax", "("],
    ["SUMA([a])", 0, "unknown_function", undefined],
    ["constructor([a])", 0, "unknown_function", undefined],
  ])("%s se rechaza y dice dónde", (text, at, reason, expected) => {
    expect(problem(text)).toEqual([at, reason, expected]);
  });
});

const ONE: FormulaNode = { kind: "value", type: "integer", value: "1" };

describe("los topes de una fórmula", () => {
  const sum = (parts: number) => Array.from({ length: parts }, () => "1").join("+");

  it("de letras, de partes y de niveles", () => {
    expect(problem(" ".repeat(FORMULA_MAX_TEXT))).toEqual([FORMULA_MAX_TEXT, "syntax", "value"]);
    expect(problem(" ".repeat(FORMULA_MAX_TEXT + 1))[1]).toBe("too_large");
    expect(problem(sum(FORMULA_MAX_DEPTH))).toBe("se leyó");
    expect(problem(sum(FORMULA_MAX_DEPTH + 1))[1]).toBe("too_large");
    expect(problem(`IN(1${",1".repeat(FORMULA_MAX_NODES - 2)})`)).toBe("se leyó");
    expect(problem(`IN(1${",1".repeat(FORMULA_MAX_NODES - 1)})`)[1]).toBe("too_large");
  });

  it("cien niveles entran armados de cualquier forma, y ciento uno no", () => {
    const call = (fn: string, ...args: FormulaNode[]): FormulaNode => ({ kind: "call", fn, args });
    const shapes: readonly ((inside: FormulaNode, i: number) => FormulaNode)[] = [
      (inside) => call("subtract", ONE, inside),
      (inside) => call("subtract", inside, ONE),
      (inside) => call("negate", inside),
      (inside) => call("abs", inside),
      (inside, i) => (i % 2 ? call("negate", inside) : call("add", inside, ONE)),
      (inside, i) => (i % 2 ? call("divide", ONE, inside) : call("abs", inside)),
      (inside, i) => (i % 2 ? call("multiply", inside, ONE) : call("add", ONE, inside)),
      (inside) => call("equal", inside, ONE),
    ];
    for (const shape of shapes) {
      let formula: FormulaNode = ONE;
      for (let i = 1; i < FORMULA_MAX_DEPTH; i += 1) formula = shape(formula, i);
      expect(formulaSchema.safeParse(formula).success).toBe(true);
      expect(read(printFormula(formula))).toEqual(formula);
      const deeper = shape(formula, FORMULA_MAX_DEPTH);
      expect(formulaSchema.safeParse(deeper).success).toBe(false);
      expect(problem(printFormula(deeper))[1]).toBe("too_large");
    }
  });

  it("el largo es el de la fórmula escrita, llegue como texto o como estructura", () => {
    const many = (count: number) =>
      `OR(${Array.from({ length: count }, () => "[abcdefg]").join()})`;
    // 3,903 letters without spaces, which are written with 4,292.
    expect(many(390).length).toBeLessThan(FORMULA_MAX_TEXT);
    expect(problem(many(390))).toEqual([0, "too_large", undefined]);
    const column: FormulaNode = { kind: "column", name: "abcdefg" };
    const or = (count: number) => ({ kind: "call", fn: "or", args: Array(count).fill(column) });
    expect(formulaSchema.safeParse(or(390)).success).toBe(false);
    expect(formulaSchema.safeParse(or(363)).success).toBe(true);
    expect(problem(many(363))).toBe("se leyó");
    // Letters are counted: an emoji is one.
    const emojis = (count: number) => `"${"😀".repeat(count)}"`;
    expect(problem(emojis(FORMULA_MAX_TEXT - 2))).toBe("se leyó");
    expect(problem(emojis(FORMULA_MAX_TEXT - 1))[1]).toBe("too_large");
  });

  it("abrir miles de paréntesis o signos no agota la pila", () => {
    expect(problem(`${"(".repeat(1_900)}1${")".repeat(1_900)}`)[1]).toBe("too_large");
    expect(problem(`${"-".repeat(3_000)}1`)[1]).toBe("too_large");
  });

  it("una estructura guardada se mira igual, sin recorrerla con la pila", () => {
    let deep: unknown = { kind: "value", type: "integer", value: "1" };
    for (let i = 0; i < 200_000; i += 1) deep = { kind: "call", fn: "negate", args: [deep] };
    expect(formulaSchema.safeParse(deep).success).toBe(false);
    expect(formulaSchema.safeParse(read("ROUND([a] / 3, 2)")).success).toBe(true);
  });

  it.each([
    { kind: "value", type: "integer", value: "-1" },
    { kind: "value", type: "integer", value: "01" },
    { kind: "value", type: "decimal", value: "1" },
    { kind: "value", type: "decimal", value: "1e5" },
    { kind: "value", type: "float", value: "1.5" },
    { kind: "column", name: "" },
    { kind: "column", name: "a", extra: true },
    { kind: "sql", text: "select 1" },
    { kind: "call", fn: "SUM", args: [] },
    { kind: "call", fn: "abs" },
    // A sign has nowhere to write one side too many or one too few.
    { kind: "call", fn: "add", args: [ONE, ONE, ONE] },
    { kind: "call", fn: "divide", args: [ONE] },
    { kind: "call", fn: "negate", args: [] },
    { kind: "call", fn: "negate", args: [ONE, ONE] },
    { kind: "call", fn: "abs", args: [{ kind: "call", fn: "concat", args: [ONE] }] },
    null,
  ])("no se guarda %j", (node) => {
    expect(formulaSchema.safeParse(node).success).toBe(false);
  });
});

/** With the machine busy they take longer than the common deadline; they do not measure speed. */
const SLOW = { timeout: 60_000 };

describe("escribir una fórmula", () => {
  it("con los paréntesis que hacen falta y ninguno más", () => {
    for (const text of [
      "([a] - [b]) / [a]",
      "[a] - ([b] - [c])",
      "[a] / [b] / [c]",
      "-([a] + [b])",
      "([a] = [b]) = ([c] = [d])",
      "--[a]",
      'IF([a] > 1, "s]í", "")',
    ]) {
      expect(printFormula(read(text))).toBe(text);
    }
  });

  it(
    "toda estructura que acepta el esquema se escribe y se lee igual, tenga o no sentido",
    SLOW,
    () => {
      const random = seededRandom(817);
      const below = (maximum: number) => Math.floor(random() * maximum);
      const functions = [...FORMULA_FUNCTIONS.values()].filter((fn) => fn.id !== "countrows");
      const build = (height: number): FormulaNode => {
        const fn = functions[below(functions.length)];
        if (height <= 1 || !fn) {
          const leaves: readonly FormulaNode[] = [
            { kind: "column", name: "a]b" },
            { kind: "variable", name: "meta" },
            { kind: "value", type: "text", value: 'x"y' },
            { kind: "value", type: "decimal", value: "0.50" },
            ONE,
          ];
          return leaves[below(leaves.length)] ?? ONE;
        }
        // Almost always the arguments it takes; sometimes others. One alone keeps growing.
        const count = random() < 0.98 ? fn.args.length : below(4);
        const deep = below(count);
        const args = Array.from({ length: count }, (_, i) => build(i === deep ? height - 1 : 1));
        return { kind: "call", fn: fn.id, args };
      };
      let accepted = 0;
      const wrong: string[] = [];
      for (let i = 0; i < 600; i += 1) {
        const formula = build(1 + below(FORMULA_MAX_DEPTH + 5));
        if (!fitsFormulaLimits(formula) || !formulaSchema.safeParse(formula).success) continue;
        accepted += 1;
        const text = printFormula(formula);
        const parsed = parseFormula(text, ROW);
        if (!parsed.ok || !isDeepStrictEqual(parsed.formula, formula)) wrong.push(text);
      }
      expect(wrong).toEqual([]);
      expect(accepted).toBeGreaterThan(200);
    },
  );

  it("lo que se escribe se lee igual, en 3.000 fórmulas al azar", SLOW, () => {
    const random = seededRandom(23);
    const columns = [
      { name: "entero", type: "integer" },
      { name: "monto [neto]", type: "decimal" },
      { name: "peso", type: "float" },
      { name: "canal", type: "text" },
      { name: "activo", type: "boolean" },
      { name: "día", type: "date" },
      { name: "hora", type: "datetime" },
    ] as const;
    // The failing ones are gathered: one `expect` per formula takes longer than reading them all.
    const wrong: string[] = [];
    for (let i = 0; i < 3_000; i += 1) {
      const formula = randomRowFormula(
        [(["integer", "decimal", "float", "text", "boolean", "date"] as const)[i % 6] ?? "text"],
        { random, columns, depth: 5 },
      );
      const text = printFormula(formula);
      if (text.length > FORMULA_MAX_TEXT) continue;
      const parsed = parseFormula(text, ROW);
      if (!parsed.ok || !isDeepStrictEqual(parsed.formula, formula)) wrong.push(text);
    }
    expect(wrong).toEqual([]);
  });
});
