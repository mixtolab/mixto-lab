import { describe, expect, it } from "vitest";
import { zoneClock } from "../zone-clock";
import { checkFormula, type FormulaScope } from "./check";
import { emptyOperands } from "./empties";
import { compileFormula, readValue } from "./evaluate";
import { expandFormula } from "./expand";
import { namesIn } from "./names";
import { countNodes, type FormulaNode, fitsFormulaLimits } from "./nodes";
import { printFormula } from "./print";
import { randomRowFormula, seededRandom } from "./random-formulas";
import { parseFormula } from "./text";

function read(text: string, model = true): FormulaNode {
  const parsed = parseFormula(
    text,
    model ? { kind: "model" } : { kind: "dataset", isMeasure: () => false },
  );
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  return parsed.formula;
}

describe("desplegar una fórmula", () => {
  const expand = (text: string, measures: Readonly<Record<string, string>>) => {
    const result = expandFormula(read(text), (node) => {
      const inside = node.kind === "measure" ? measures[node.name] : undefined;
      return node.kind === "measure" && inside !== undefined
        ? { key: node.name, name: node.name, formula: read(inside) }
        : null;
    });
    return result.ok
      ? printFormula(result.formula)
      : [result.problem.path, result.problem.reason, result.problem.params];
  };

  it("pone cada medida en su lugar, con los paréntesis que necesita", () => {
    expect(
      expand("[margen] / [venta]", {
        margen: "[venta] - [costo]",
        venta: "SUM([ventas].[importe])",
      }),
    ).toBe("(SUM([ventas].[importe]) - [costo]) / SUM([ventas].[importe])");
  });

  it("un ciclo se rechaza diciendo por dónde y dónde empieza", () => {
    expect(expand("1 + [a]", { a: "[b] * 2", b: "[c]", c: "[b] + 1" })).toEqual([
      "/args/1",
      "cycle",
      { path: ["b", "c", "b"] },
    ]);
    expect(expand("[a]", { a: "[a]" })).toEqual(["", "cycle", { path: ["a", "a"] }]);
  });

  it("hasta diez medidas una dentro de otra, se llegue por donde se llegue", () => {
    const chain = (length: number) =>
      Object.fromEntries(
        Array.from({ length }, (_, i) => [`m${i}`, i === length - 1 ? "1" : `[m${i + 1}] + 1`]),
      );
    expect(typeof expand("[m0]", chain(10))).toBe("string");
    expect(expand("[m0]", chain(11))).toEqual(["", "too_large", { what: "measures", maximum: 10 }]);
    // Even if the innermost part had already been expanded before.
    expect(expand("[m5] + [m0]", chain(11))).toEqual([
      "/args/1",
      "too_large",
      { what: "measures", maximum: 10 },
    ]);
  });

  it("diez medidas que se nombran cuatro veces se rechazan sin armarlas", () => {
    const measures = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [
        `m${i}`,
        i === 9 ? "1" : Array.from({ length: 4 }, () => `[m${i + 1}]`).join(" + "),
      ]),
    );
    expect(expand("[m0]", measures)).toEqual(["", "too_large", { what: "nodes", maximum: 2_000 }]);
  });

  it("lo desplegado respeta el tope de niveles", () => {
    const sum = (name: string) => `[${name}]${" + 1".repeat(60)}`;
    expect(expand("[a]", { a: sum("b"), b: sum("c") })).toEqual([
      "",
      "too_large",
      { what: "depth", maximum: 100 },
    ]);
  });
});

describe("un corte por una columna calculada", () => {
  const COLUMNS: Readonly<Record<string, string>> = {
    doble: "[x] * 2",
    tramo: "IF([doble] > [tope], 1, 0)",
    vuelta: "[vuelta] + 1",
  };
  const row = { kind: "dataset", isMeasure: () => false } as const;
  const widget = { kind: "dataset", isMeasure: (name: string) => name === "venta" } as const;
  const parse = (text: string, naming: typeof row | typeof widget) => {
    const parsed = parseFormula(text, naming);
    if (!parsed.ok) throw new Error(text);
    return parsed.formula;
  };
  const expand = (text: string) =>
    expandFormula(parse(text, widget), (node) => {
      if (node.kind !== "column" && node.kind !== "measure") return null;
      const inside = node.kind === "measure" ? "SUM([doble])" : COLUMNS[node.name];
      return inside === undefined
        ? null
        : { key: `${node.kind} ${node.name}`, name: node.name, formula: parse(inside, row) };
    });

  it("se queda con su nombre, y la fórmula desplegada pasa la revisión", () => {
    const expanded = expand("SUM([doble]) / TOTAL([venta], [tramo], [región])");
    if (!expanded.ok) throw new Error(JSON.stringify(expanded.problem));
    expect(printFormula(expanded.formula)).toBe(
      "SUM([x] * 2) / TOTAL(SUM([x] * 2), [tramo], [región])",
    );
    const checked = checkFormula(expanded.formula, {
      column: () => ({ type: "decimal", magnitude: null }),
      measure: () => null,
      table: () => false,
      variable: () => null,
    });
    expect(checked.ok && checked.level).toBe("result");
  });

  it("para el acceso cuentan las columnas de su definición", () => {
    const expanded = expand("TOTAL(COUNTROWS(), [tramo], [región])");
    expect(expanded.ok && expanded.names.columns.map((column) => column.name)).toEqual([
      "región",
      "x",
      "tope",
    ]);
  });

  it("un ciclo se encuentra igual", () => {
    const expanded = expand("TOTAL([venta], [vuelta])");
    expect(expanded.ok ? null : [expanded.problem.path, expanded.problem.reason]).toEqual([
      "/args/1",
      "cycle",
    ]);
  });
});

it("los nombres de una fórmula salen una vez, también los de las condiciones", () => {
  const names = namesIn(
    read("SUM([v].[a], [v].[b] > @meta) / [m] + COUNTROWS([v], [w].[a] = [v].[a]) - [m]"),
  );
  expect(names.columns.map((column) => `${column.table}.${column.name}`)).toEqual([
    "v.a",
    "v.b",
    "w.a",
  ]);
  expect(names.measures.map((measure) => measure.name)).toEqual(["m"]);
  expect(names.tables.map((table) => table.name)).toEqual(["v"]);
  expect(names.variables.map((variable) => variable.name)).toEqual(["meta"]);
});

describe("el aviso de los vacíos", () => {
  const TYPES = { a: "decimal", b: "decimal", c: "decimal", s: "boolean" } as const;
  type Name = keyof typeof TYPES;
  type Row = Readonly<Partial<Record<Name, string | boolean>>>;
  const isName = (name: string): name is Name => Object.hasOwn(TYPES, name);
  const settings = { zone: zoneClock("Etc/UTC"), weekStart: 1, today: "2026-12-26" };

  const scope: FormulaScope = {
    column: (name) => (isName(name) ? { type: TYPES[name], magnitude: null } : null),
    measure: (name) => (name === "m" ? { type: "decimal", level: "total", magnitude: null } : null),
    table: () => false,
    variable: () => null,
  };
  function check(formula: FormulaNode) {
    const checked = checkFormula(formula, scope);
    if (!checked.ok) {
      throw new Error(`${printFormula(formula)}: ${JSON.stringify(checked.problems)}`);
    }
    return checked;
  }
  function calculator(formula: FormulaNode) {
    return compileFormula<Row>(formula, {
      kinds: check(formula).kinds,
      leaf: (node) =>
        node.kind === "column" && isName(node.name)
          ? (input) =>
              isName(node.name) ? readValue(input[node.name] ?? null, TYPES[node.name]) : null
          : null,
      settings,
      division: "float",
    });
  }
  const calculate = (formula: FormulaNode, row: Row) => calculator(formula)(row);
  function flagOf(formula: FormulaNode): FormulaNode | null {
    const { kinds } = check(formula);
    const flag = emptyOperands(formula, (node) => kinds.get(node)?.level === "value");
    if (flag) expect(check(flag).type).toBe("boolean");
    return flag;
  }
  const warns = (text: string, row: Row) => {
    const flag = flagOf(read(text, false));
    return flag === null ? false : calculate(flag, row);
  };

  it.each<[string, Row, boolean]>([
    ["[a] - [b]", { a: "1" }, true],
    ["[a] - [b]", { a: "1", b: "2" }, false],
    // Both are missing: there is nothing being lost.
    ["[a] - [b]", {}, false],
    ["[a] * 1.19", {}, false],
    ["[a]", {}, false],
    ["([a] - [b]) * 2", { a: "1" }, true],
    ["[a] - IFEMPTY([b], 0)", { a: "1" }, false],
    ["IFEMPTY([a] - [b], 0)", { a: "1" }, false],
    ["ISEMPTY([a] - [b])", { a: "1" }, false],
    // The condition was left unknown: the other path was taken.
    ["IF([a] - [b] > 0, 1, 2)", { a: "1" }, true],
    ["IF([b] > 0, 1, 2)", { a: "1" }, true],
    ["IF([b] > 0, 1, 2)", { b: "1" }, false],
    ["CASE([a] > 0, 1, [b] > 0, 2)", { a: "1" }, false],
    ["CASE([a] > 0, 1, [b] > 0, 2)", { a: "-1" }, true],
    // The path not taken does not count.
    ["IF([a] > 0, 1, [a] - [b])", { a: "1" }, false],
    ["IF([a] > 0, 1, [a] - [b])", { a: "-1" }, true],
    // They decided even if a part was missing.
    ["IF(OR([a] > 0, [b] > 0), 1, 2)", { a: "1" }, false],
    ["IF(OR([a] > 0, [b] > 0), 1, 2)", { a: "-1" }, true],
    ["SUM([a] - [b])", { a: "1" }, true],
    ["SUM([a])", {}, false],
    ["SUM([a], [b] > 0)", { a: "1" }, true],
    ["SUM([a] - [c], [b] > 0)", { a: "1", b: "-1" }, false],
    ["SUM([a] - [c], [b] > 0)", { a: "1", b: "1" }, true],
    ["COUNTROWS([s])", {}, true],
    ["COUNTROWS([s])", { s: false }, false],
    ["COUNTROWS()", {}, false],
    ["[a] + [b] + [c]", { a: "1", b: "2" }, true],
    ["[a] + [b] + [c]", { a: "1", b: "2", c: "3" }, false],
    ["[a] + [b] + [c]", {}, false],
    // Divide by zero: alone it does not warn, inside another sum it does.
    ["[a] / [b]", { a: "1", b: "0" }, false],
    ["ROUND([a] / [b], 2)", { a: "1", b: "0" }, false],
    ["[a] / [b] + [c]", { a: "1", b: "0", c: "1" }, true],
    ["[a] / [b] + [c]", { a: "1", b: "2", c: "1" }, false],
    ["[a] / [b] + [c]", { a: "1", b: "0" }, true],
    ["[a] / ([b] - 2) + [c]", { a: "1", b: "2", c: "1" }, true],
    ["[a] / -([b] * [c] / 3) + [c]", { a: "1", b: "0", c: "1" }, true],
    ["[a] / 0 + [b]", { a: "1", b: "1" }, true],
    ["[a] / 0 + [b]", {}, false],
    // What is written in the formula is not a missing value.
    ["DATE(2026, 2, 30) > DATE([a], 1, 1)", { a: "1" }, false],
  ])("%s con %j: %s", (text, row, expected) => {
    expect(warns(text, row)).toBe(expected);
  });

  it("nunca queda vacío, avisa de todo resultado vacío a medias y calla con la fila completa", {
    timeout: 60_000,
  }, () => {
    const random = seededRandom(5);
    const columns = Object.entries(TYPES).map(([name, type]) => ({ name, type }));
    let warned = 0;
    for (let i = 0; i < 2_000; i += 1) {
      const formula = randomRowFormula([i % 2 === 0 ? "decimal" : "boolean"], {
        random,
        columns,
        depth: 4,
        // They empty out with all their parts in place (dividing by zero, a date that does not
        // exist).
        allows: (fn) => !["divide", "date", "dateadd", "if", "case", "ifempty"].includes(fn.id),
      });
      // A written date may not exist, and then it is missing with the full row.
      if (printFormula(formula).includes("DATE(")) continue;
      const flag = flagOf(formula);
      if (flag === null) continue;
      const full: Row = { a: "1.5", b: "0", c: "-2", s: true };
      expect([printFormula(formula), calculate(flag, full)]).toEqual([
        printFormula(formula),
        false,
      ]);
      const row = Object.fromEntries(Object.entries(full).filter(() => random() < 0.6));
      const value = calculate(flag, row);
      expect(typeof value).toBe("boolean");
      if (value === true) {
        warned += 1;
        // Without conditions in between, warning is that the result was left empty.
        expect([printFormula(formula), row, calculate(formula, row)]).toEqual([
          printFormula(formula),
          row,
          null,
        ]);
      }
    }
    expect(warned).toBeGreaterThan(100);
  });

  it("no pierde ningún aviso frente a mirar cada signo por separado, y suma solo los de dividir por cero", {
    timeout: 60_000,
  }, () => {
    // The same rule, written without minding the size and calculated row by row.
    const slow = (formula: FormulaNode, row: Row): boolean => {
      const { kinds } = check(formula);
      const isFixed = (node: FormulaNode) => kinds.get(node)?.level === "value";
      const empty = (node: FormulaNode) => calculate(node, row) === null;
      const visit = (node: FormulaNode): { value: boolean; condition: boolean } => {
        if (node.kind !== "call" || isFixed(node)) return { value: false, condition: false };
        const [first, second, third] = node.args;
        if (node.fn === "isempty" && first) {
          return { value: false, condition: visit(first).condition };
        }
        if (node.fn === "ifempty" && first && second) {
          const [a, b] = [visit(first), visit(second)];
          return {
            value: empty(first) && b.value,
            condition: a.condition || (empty(first) && b.condition),
          };
        }
        if (node.fn === "if" && first && second) {
          const taken = calculate(first, row) === true ? second : third;
          const inside = taken ? visit(taken) : { value: false, condition: false };
          const unknown = visit(first).condition || (!isFixed(first) && empty(first));
          return { value: inside.value, condition: unknown || inside.condition };
        }
        const own = node.args.map(visit);
        const moving = node.args.filter((arg) => !isFixed(arg));
        const missing =
          own.some((flags) => flags.value) || (moving.some(empty) && !moving.every(empty));
        const decides = ["and", "or", "in"].includes(node.fn);
        return {
          value: missing && (!decides || empty(node)),
          condition: own.some((flags) => flags.condition),
        };
      };
      const flags = visit(formula);
      return flags.value || flags.condition;
    };
    const fixedAndEmpty = (formula: FormulaNode): boolean => {
      const { kinds } = check(formula);
      const some = (node: FormulaNode): boolean =>
        kinds.get(node)?.level === "value"
          ? calculate(node, {}) === null
          : node.kind === "call" && node.args.some(some);
      return some(formula);
    };
    const random = seededRandom(17);
    const columns = Object.entries(TYPES).map(([name, type]) => ({ name, type }));
    const wrong: string[] = [];
    const seen = { warned: 0, extra: 0 };
    for (let i = 0; i < 1_500; i += 1) {
      const formula = randomRowFormula([i % 2 === 0 ? "decimal" : "boolean"], {
        random,
        columns,
        depth: 5,
        allows: (fn) => fn.id !== "case",
      });
      // A written date that does not exist leaves the whole sum empty without any value missing: it
      // does not warn.
      if (fixedAndEmpty(formula)) continue;
      const flag = flagOf(formula);
      const full: Row = { a: "1.5", b: random() < 0.5 ? "0" : "2", c: "-2", s: random() < 0.5 };
      const row = Object.fromEntries(Object.entries(full).filter(() => random() < 0.7));
      const [fast, wanted] = [flag !== null && calculate(flag, row), slow(formula, row)];
      if (typeof fast !== "boolean") wrong.push(`${printFormula(formula)} quedó sin saber`);
      if (wanted) seen.warned += 1;
      if (fast === wanted) continue;
      if (fast === true && printFormula(formula).includes(" / ")) seen.extra += 1;
      else wrong.push(`${printFormula(formula)} con ${JSON.stringify(row)}`);
    }
    expect(wrong).toEqual([]);
    expect(seen.warned).toBeGreaterThan(100);
    expect(seen.extra).toBeLessThan(30);
  });

  it("una suma larga no lo hace crecer con el cuadrado", () => {
    const parts = (count: number, sign: string) =>
      Array.from({ length: count }, (_, i) => `[${["a", "b", "c"][i % 3]}]`).join(sign);
    for (const sign of [" + ", " * ", " / "]) {
      const size = (count: number) => {
        const flag = flagOf(read(parts(count, sign), false));
        return flag === null ? 0 : countNodes(flag);
      };
      expect(size(99)).toBeLessThan(countNodes(read(parts(99, sign), false)) * 6);
      expect(size(80) / size(40)).toBeLessThan(2.1);
    }
  });

  it("de `TOTAL` avisa por lo que resume, con sus mismos cortes y nunca por ellos", () => {
    const text = (formula: string) => {
      const parsed = parseFormula(formula, {
        kind: "dataset",
        isMeasure: (name) => name === "m",
      });
      if (!parsed.ok) throw new Error(formula);
      const flag = flagOf(parsed.formula);
      return flag && printFormula(flag);
    };
    expect(text("TOTAL([m], [a])")).toBe(null);
    expect(text("TOTAL([m] - SUM([b]), [a])")).toBe(
      "TOTAL(AND(OR(ISEMPTY([m]), ISEMPTY(SUM([b]))), OR(NOT(ISEMPTY([m])), NOT(ISEMPTY(SUM([b]))))), [a])",
    );
  });

  it("crece con la fórmula y no más que eso", () => {
    const text = Array.from({ length: 40 }, (_, i) => `IF([a] > ${i}, [b] + [c], `).join("");
    const formula = read(`${text}1${")".repeat(40)}`, false);
    expect(fitsFormulaLimits(formula)).toBe(true);
    const flag = flagOf(formula);
    expect(flag === null ? 0 : countNodes(flag)).toBeLessThan(countNodes(formula) * 20);
  });
});
