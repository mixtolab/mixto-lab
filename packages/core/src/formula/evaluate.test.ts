import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import { zoneClock } from "../zone-clock";
import { FORMULA_FUNCTIONS, type FormulaSettings, type FormulaType } from "./catalog";
import { checkFormula } from "./check";
import { compileFormula, readValue, writeValue } from "./evaluate";
import type { FormulaNode } from "./nodes";
import { exactOfFloat } from "./numbers";
import { printFormula } from "./print";
import { randomRowFormula, seededRandom } from "./random-formulas";
import { parseFormula } from "./text";

/** A test row: the type of each column and its value as it travels. */
type TestRow = Readonly<Record<string, readonly [FormulaType, unknown]>>;
const ROW: TestRow = {
  cinco: ["integer", 5],
  tres: ["integer", 3],
  menos: ["decimal", "-2.50"],
  cero: ["integer", 0],
  grande: ["integer", "900719925474099312345"],
  precio: ["decimal", "19.90"],
  peso: ["float", 0.1],
  nada: ["decimal", null],
  texto: ["text", "  Ñandú 😀 "],
  sinTexto: ["text", null],
  sí: ["boolean", true],
  duda: ["boolean", null],
  día: ["date", "2026-01-31"],
  sinDía: ["date", null],
  instante: ["datetime", "2026-02-01T01:30:00Z"],
  reloj: ["datetime", "2026-02-01T01:30:00"],
  json: ["json", { a: 1 }],
};
const SETTINGS: FormulaSettings = {
  // Three hours behind UTC, without clock change: the instant falls on the previous day.
  zone: zoneClock("Etc/GMT+3"),
  weekStart: 1,
  today: "2026-12-26",
};

const typeOf = (name: string) => ROW[name]?.[0] ?? null;
function read(text: string): FormulaNode {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  return parsed.formula;
}
function calculated(
  formula: FormulaNode,
  division: "float" | "exact" = "float",
  settings = SETTINGS,
) {
  const checked = checkFormula(formula, {
    column: (name) => {
      const type = typeOf(name);
      return type ? { type, magnitude: null } : null;
    },
    measure: () => null,
    table: () => false,
    variable: () => null,
  });
  if (!checked.ok) throw new Error(`${printFormula(formula)}: ${JSON.stringify(checked.problems)}`);
  const run = compileFormula<TestRow>(formula, {
    leaf: (node) =>
      node.kind === "column"
        ? (row) => {
            const [type, value] = row[node.name] ?? ["text", null];
            return readValue(value, type);
          }
        : null,
    kinds: checked.kinds,
    settings,
    division,
  });
  return { value: writeValue(run(ROW), checked.type), type: checked.type };
}
const calculate = (...args: Parameters<typeof calculated>) => calculated(...args).value;
const byRow = (text: string) => calculate(read(text));
const total = (text: string) => calculate(read(text), "exact");

/** The cases of each function of the catalog. Adding a function asks to add its own. */
const CASES: Readonly<Record<string, readonly (readonly [string, unknown])[]>> = {
  add: [
    ["[cinco] + [tres]", 8],
    ["[precio] + 0.1", "20.00"],
    ["[grande] + 1", "900719925474099312346"],
    ["[peso] + 0.2", 0.1 + 0.2],
    ["[cinco] + [nada]", null],
  ],
  subtract: [
    ["[tres] - [cinco]", -2],
    ["[precio] - [precio]", "0.00"],
  ],
  multiply: [
    ["[precio] * [menos]", "-49.7500"],
    ["[grande] * [grande]", "811296384146067019340650106216001869399025"],
    ["[cero] * [menos]", "0.00"],
  ],
  divide: [
    ["[cinco] / 2", 2.5],
    ["1 / 3", 1 / 3],
    ["[cinco] / [cero]", null],
    ["[peso] / 0", null],
    ["0 / [menos]", 0],
  ],
  negate: [
    ["-[cinco]", -5],
    ["-[cero]", 0],
    ["-([peso] - [peso])", 0],
    ["-[nada]", null],
  ],
  equal: [
    ["[cinco] = 5.00", true],
    ['"web" = "Web"', false],
    ['"a" = "a "', false],
    ["[nada] = [nada]", null],
    ["[peso] + 0.2 = 0.3", true],
    ["[peso] + 0.2 = 3 / 10", true],
  ],
  not_equal: [
    ["[cinco] <> 5", false],
    ["[nada] <> 1", null],
  ],
  less: [
    ["[menos] < 0", true],
    ["[día] < DATE(2026, 2, 1)", true],
    ["[peso] + 0.2 < 0.3", false],
  ],
  less_or_equal: [["0.1 + 0.2 <= 0.3", true]],
  greater: [
    ["[grande] > 900719925474099312344", true],
    ["[nada] > 1", null],
  ],
  greater_or_equal: [["[día] >= [día]", true]],
  concat: [
    ['"a" & "b" & ""', "ab"],
    ['"a" & [sinTexto]', null],
  ],
  if: [
    ["IF([sí], 1, 2)", 1],
    ["IF([duda], 1, 2)", 2],
    ["IF(NOT([sí]), 1)", null],
    // A path that is approximate makes the whole formula approximate.
    ["IF([sí], [precio], [peso])", 19.9],
    ["IF([cero] = 0, 0, 1 / [cero])", 0],
  ],
  case: [
    ['CASE([duda], "a", [sí], "b", "c")', "b"],
    ['CASE([duda], "a", NOT([sí]), "b", "c")', "c"],
    ['CASE([duda], "a")', null],
  ],
  ifempty: [
    ["IFEMPTY([nada], 0)", "0"],
    ["IFEMPTY([cinco], 0)", 5],
    ["IFEMPTY([nada], [nada])", null],
  ],
  isempty: [
    ["ISEMPTY([nada])", true],
    ['ISEMPTY("")', false],
    ["ISEMPTY([json])", false],
    ["ISEMPTY(1 / [cero])", true],
  ],
  in: [
    ["IN([cinco], 1, 5)", true],
    ["IN([cinco], [nada], 5)", true],
    ["IN([cinco], [nada], 4)", null],
    ["IN([nada], 1)", null],
    ['IN("a", "A", "b")', false],
  ],
  and: [
    ["AND([sí], [duda])", null],
    ["AND([duda], NOT([sí]))", false],
    ["AND([sí], [sí], [sí])", true],
  ],
  or: [
    ["OR([duda], [sí])", true],
    ["OR([duda], NOT([sí]))", null],
    ["OR(1 = 2, 1 = 3)", false],
  ],
  not: [
    ["NOT([duda])", null],
    ["NOT([sí])", false],
  ],
  abs: [
    ["ABS([menos])", "2.50"],
    ["ABS(-[peso])", 0.1],
  ],
  round: [
    ["ROUND(2.5, 0)", "3"],
    ["ROUND(-2.5, 0)", "-3"],
    ["ROUND(1.005, 2)", "1.01"],
    ["ROUND(5.35 / 2, 2)", "2.68"],
    ["ROUND(1250, -2)", "1300"],
    ["ROUND(-0.4, 0)", "0"],
    ["ROUND([cinco], 2)", "5.00"],
  ],
  floor: [
    ["FLOOR([menos])", "-3"],
    ["FLOOR(0.3 / 0.1)", "3"],
    ["FLOOR(2.0)", "2"],
  ],
  ceiling: [
    ["CEILING([menos])", "-2"],
    ["CEILING(4.2 / 0.7)", "6"],
    ["CEILING(2.1)", "3"],
  ],
  len: [
    ['LEN("ñ😀")', 2],
    ['LEN("")', 0],
  ],
  left: [
    ['LEFT("😀ab", 2)', "😀a"],
    ['LEFT("ab", 9)', "ab"],
    ['LEFT("ab", -1)', ""],
    ['LEFT("abc", 1.9)', "a"],
  ],
  right: [
    ['RIGHT("ab😀", 2)', "b😀"],
    ['RIGHT("ab", 0)', ""],
    ['RIGHT("ab", 9)', "ab"],
  ],
  mid: [
    ['MID("abcd", 2, 2)', "bc"],
    ['MID("abcd", 0, 2)', "ab"],
    ['MID("abcd", 9, 2)', ""],
    ['MID("abcd", 2, -1)', ""],
  ],
  trim: [
    ["TRIM([texto])", "Ñandú 😀"],
    ['TRIM("\t a \n")', "\t a \n"],
    ['TRIM("   ")', ""],
  ],
  upper: [['UPPER("ñandú 1")', "ÑANDÚ 1"]],
  lower: [['LOWER("ÑANDÚ 1")', "ñandú 1"]],
  contains: [
    ['CONTAINS("Ventas", "nta")', true],
    ['CONTAINS("Ventas", "NTA")', false],
    ['CONTAINS("Ventas", "")', true],
  ],
  startswith: [
    ['STARTSWITH("Ventas", "Ven")', true],
    ['STARTSWITH("Ventas", "ven")', false],
    ['STARTSWITH("", "")', true],
  ],
  replace: [
    ['REPLACE("a-b-c", "-", "+")', "a+b+c"],
    ['REPLACE("abc", "", "x")', "abc"],
    ['REPLACE("$1", "1", "$&")', "$$&"],
  ],
  date: [
    ["DATE(2024, 2, 29)", "2024-02-29"],
    ["DATE(2026, 2, 29)", null],
    ["DATE(99, 1, 1)", "0099-01-01"],
    ["DATE(2026, 1.5, 1)", null],
    ["DATE(10000, 1, 1)", null],
  ],
  year: [
    ["YEAR([día])", 2026],
    ["YEAR([sinDía])", null],
  ],
  quarter: [
    ["QUARTER([día])", 1],
    ["QUARTER(DATE(2026, 12, 1))", 4],
  ],
  // The instant is January 31 in the zone; the clock says February 1 and does not move.
  month: [
    ["MONTH([instante])", 1],
    ["MONTH([reloj])", 2],
  ],
  day: [["DAY([instante])", 31]],
  // Saturday.
  weekday: [["WEEKDAY([día])", 6]],
  hour: [
    ["HOUR([instante])", 22],
    ["HOUR([reloj])", 1],
  ],
  periodstart: [
    ['PERIODSTART([día], "week")', "2026-01-26"],
    ['PERIODSTART([día], "month")', "2026-01-01"],
    ['PERIODSTART(DATE(2026, 8, 9), "quarter")', "2026-07-01"],
    ['PERIODSTART([día], "year")', "2026-01-01"],
    ['PERIODSTART([instante], "day")', "2026-01-31"],
  ],
  dateadd: [
    ['DATEADD([día], 1, "month")', "2026-02-28"],
    ['DATEADD([día], -1, "day")', "2026-01-30"],
    ['DATEADD([día], 1, "quarter")', "2026-04-30"],
    ['DATEADD(DATE(2024, 2, 29), 1, "year")', "2025-02-28"],
    ['DATEADD([día], 2, "week")', "2026-02-14"],
    ['DATEADD([día], 9000, "year")', null],
    ['DATEADD([día], [grande], "day")', null],
  ],
  datediff: [
    ['DATEDIFF([día], DATE(2026, 2, 1), "month")', 1],
    ['DATEDIFF(DATE(2026, 2, 1), [día], "month")', -1],
    ['DATEDIFF([día], DATE(2026, 2, 1), "week")', 0],
    ['DATEDIFF([día], DATE(2026, 2, 2), "week")', 1],
    ['DATEDIFF(DATE(2024, 1, 1), DATE(2025, 1, 1), "day")', 366],
    ['DATEDIFF(DATE(2025, 12, 31), [día], "year")', 1],
    ['DATEDIFF(DATE(2025, 12, 31), [día], "quarter")', 1],
  ],
  today: [["TODAY()", "2026-12-26"]],
};

describe("cada función del catálogo", () => {
  it("tiene sus casos", () => {
    const scalars = [...FORMULA_FUNCTIONS.values()].filter((fn) => fn.use === "scalar");
    expect(Object.keys(CASES).sort()).toEqual(scalars.map((fn) => fn.id).sort());
  });
  it.each(Object.values(CASES).flat())("%s", (text, expected) => {
    expect(byRow(text)).toEqual(expected);
  });
});

describe("los números", () => {
  it("dividir por fila es aproximado y entre totales es exacto hasta el final", () => {
    expect(byRow("1 / 3 * 3 - 1")).toBe(0);
    expect(byRow("(0.1 / 3 + 0.2 / 3) * 3")).toBe((0.1 / 3 + 0.2 / 3) * 3);
    expect(total("(0.1 / 3 + 0.2 / 3) * 3")).toBe(0.3);
    expect(total("ROUND(2 / 3, 4)")).toBe("0.6667");
    expect(total("IF(1 / 3 + 1 / 3 + 1 / 3 = 1, 1, 0)")).toBe(1);
  });

  it.each([
    ['LEFT("abcdef", 0.3 / 0.1)', "abc"],
    ['RIGHT("abcdef", 0.3 / 0.1)', "def"],
    ['MID("abcdef", 0.3 / 0.1, 0.3 / 0.1)', "cde"],
    ['DATEADD([día], 0.3 / 0.1, "day")', "2026-02-03"],
    ["DATE(2026, 0.3 / 0.1, 1)", "2026-03-01"],
    // What really has decimals is cut, or is not a date.
    ['LEFT("abcdef", 2.9)', "ab"],
    ['DATEADD([día], -1.9, "day")', "2026-01-30"],
    ['LEFT("abcdef", 2.99999999999999999999)', "ab"],
    ["DATE(2026, 2.99999999999999999999, 1)", null],
    ['LEFT("abc", [grande])', "abc"],
    [
      `LEFT("abc", ${"9".repeat(80)} * ${"9".repeat(80)} * ${"9".repeat(80)} * ${"9".repeat(80)})`,
      "abc",
    ],
  ])("%s da lo mismo por fila y entre totales", (text, expected) => {
    expect(byRow(text)).toBe(expected);
    expect(total(text)).toBe(expected);
  });

  it("por fila, un paso aproximado lo es aunque el camino tomado sea exacto", () => {
    // Exact would give 0; a source, which fixes the type of each step, gives this same thing.
    const text = "IF([sí], 0.3, [peso]) - 3 * IF([sí], 0.1, [peso])";
    expect(byRow(text)).toBe(0.3 - 3 * 0.1);
    expect(byRow("0.3 / 0.1")).toBe(0.3 / 0.1);
    expect(total("0.3 / 0.1")).toBe(3);
  });

  it("un empate en la cifra 15 va a la cifra par", () => {
    const written = (value: number) => writeValue(exactOfFloat(value), "decimal");
    expect(written(12345678901234.25)).toBe("12345678901234.2");
    expect(written(-12345678901234.75)).toBe("-12345678901234.8");
    // It looks like a tie written short, but the number is a bit below.
    expect(written(2.000000000000005)).toBe("2.00000000000000");
    expect(written(1.000000000000015)).toBe("1.00000000000002");
  });

  it("el primer día de la semana es el de la configuración", () => {
    const sunday = { ...SETTINGS, weekStart: 7 };
    expect(calculate(read("WEEKDAY([día])"), "float", sunday)).toBe(7);
    expect(calculate(read('PERIODSTART([día], "week")'), "float", sunday)).toBe("2026-01-25");
  });

  it("un promedio se escribe con doce decimales más que el dato, sin ceros de sobra", () => {
    const formula = read("[suma] / [filas]");
    const checked = checkFormula(formula, {
      column: () => ({ type: "decimal", magnitude: null }),
      measure: () => null,
      table: () => false,
      variable: () => null,
    });
    if (!checked.ok) throw new Error("no pasa la revisión");
    const value = compileFormula<null>(formula, {
      kinds: checked.kinds,
      leaf: (node) =>
        node.kind === "column"
          ? () => readValue(node.name === "suma" ? "10.00" : 3, "decimal")
          : null,
      settings: SETTINGS,
      division: "exact",
    })(null);
    expect(writeValue(value, "decimal")).toBe("3.33333333333333");
    expect(writeValue(readValue("2.50", "decimal"), "decimal")).toBe("2.50");
  });

  it("lo que no cabe en un aproximado queda vacío", () => {
    expect(
      byRow(`${"9".repeat(80)} * ${"9".repeat(80)} * ${"9".repeat(80)} * ${"9".repeat(80)} / 3`),
    ).toBe(null);
  });
});

describe("los topes del cálculo", () => {
  const reason = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return error instanceof AppError ? error.details?.reason : error;
    }
    return "no lanzó";
  };

  it("un número exacto con demasiadas cifras se rechaza", () => {
    const factor = "9".repeat(100);
    expect(typeof byRow(Array.from({ length: 10 }, () => factor).join(" * "))).toBe("string");
    expect(reason(() => byRow(Array.from({ length: 11 }, () => factor).join(" * ")))).toBe(
      "number_too_large",
    );
  });

  it("un texto que crecería sin fin se rechaza antes de armarlo", () => {
    const long = "a".repeat(1_000);
    expect(reason(() => byRow(`REPLACE(REPLACE("${long}", "a", "${long}"), "a", "${long}")`))).toBe(
      "text_too_long",
    );
  });

  it("el tope de un texto cuenta letras, no unidades de JavaScript", () => {
    // 1,000 emojis by 60 are 60,000 letters and 120,000 units.
    const emojis = "😀".repeat(1_000);
    const times = (count: number) => `REPLACE("${"a".repeat(count)}", "a", "${emojis}")`;
    expect(byRow(`LEN(${times(60)})`)).toBe(60_000);
    expect(byRow(`LEN(${times(50)} & ${times(50)})`)).toBe(100_000);
    expect(reason(() => byRow(`LEN(${times(50)} & ${times(50)} & "a")`))).toBe("text_too_long");
    expect(reason(() => byRow(times(101)))).toBe("text_too_long");
  });

  it.each(["<", "<=", ">", ">=", "=", "<>"])(
    "un instante %s una hora de reloj se rechaza",
    (sign) => {
      expect(reason(() => byRow(`[instante] ${sign} [reloj]`))).toBe("date_type_mismatch");
      expect(reason(() => byRow(`[reloj] ${sign} [instante]`))).toBe("date_type_mismatch");
    },
  );
  it("tampoco se buscan en una lista, y entre iguales sí", () => {
    expect(reason(() => byRow("IN([instante], [reloj])"))).toBe("date_type_mismatch");
    expect(byRow("IN([instante], [instante])")).toBe(true);
    expect(byRow("[reloj] = [reloj]")).toBe(true);
    expect(byRow("[reloj] <> [reloj]")).toBe(false);
  });
  it("un texto que parece una fecha con hora sigue siendo texto", () => {
    expect(byRow('"2026-02-01T01:30:00Z" = "2026-02-01T01:30:00"')).toBe(false);
    expect(byRow('IN("2026-02-01T01:30:00Z", "2026-02-01T01:30:00")')).toBe(false);
  });

  it("una parte que se repite se calcula una vez por fila, y de nuevo en la siguiente", () => {
    const column: FormulaNode = { kind: "column", name: "cinco" };
    const double: FormulaNode = { kind: "call", fn: "add", args: [column, column] };
    const formula: FormulaNode = { kind: "call", fn: "multiply", args: [double, double] };
    const checked = checkFormula(formula, {
      column: () => ({ type: "integer", magnitude: null }),
      measure: () => null,
      table: () => false,
      variable: () => null,
    });
    if (!checked.ok) throw new Error("no pasa la revisión");
    let reads = 0;
    const run = compileFormula<number>(formula, {
      kinds: checked.kinds,
      leaf: (node) =>
        node.kind === "column"
          ? (value) => {
              reads += 1;
              return readValue(value, "integer");
            }
          : null,
      settings: SETTINGS,
      division: "float",
    });
    expect([1, 2, 2].map((value) => writeValue(run(value), "integer"))).toEqual([4, 16, 16]);
    expect(reads).toBe(3);
  });

  it("no se calcula una fórmula sin revisar", () => {
    const formula = read("1 + 1");
    const calculation = { leaf: () => null, settings: SETTINGS, division: "float" } as const;
    expect(() => compileFormula(formula, { ...calculation, kinds: new Map() })).toThrow(
      "not checked",
    );
  });
});

describe("leer y escribir valores", () => {
  it.each([
    ["integer", "1.5"],
    ["integer", 1.5],
    ["decimal", "abc"],
    ["float", "1"],
    ["boolean", 1],
    ["text", 1],
  ] as const)("un %s que llega como %j es una falla, sin decir el valor", (type, value) => {
    expect(() => readValue(value, type)).toThrow(`does not match its type (${type})`);
  });
});

it("ninguna fórmula al azar falla, y su resultado calza con su tipo", { timeout: 60_000 }, () => {
  const random = seededRandom(11);
  const columns = Object.entries(ROW).flatMap(([name, [type]]) =>
    type === "json" || name === "reloj" ? [] : [{ name, type }],
  );
  const wanted = ["integer", "decimal", "float", "text", "boolean", "date"] as const;
  const seen = { empty: 0, full: 0 };
  const wrong: string[] = [];
  for (let i = 0; i < 6_000; i += 1) {
    const asked = wanted[i % wanted.length] ?? "text";
    const formula = randomRowFormula([asked], { random, columns, depth: 5 });
    const { value, type } = calculated(formula);
    seen[value === null ? "empty" : "full"] += 1;
    const text = String(value);
    const fits: Partial<Record<FormulaType, boolean>> = {
      integer: /^-?\d+$/.test(text),
      decimal: typeof value === "string" && /^-?\d+(\.\d+)?$/.test(text),
      float: Number.isFinite(value) && !Object.is(value, -0),
      date: /^\d{4}-\d{2}-\d{2}$/.test(text),
      boolean: typeof value === "boolean",
      text: typeof value === "string",
    };
    if (value !== null && !fits[type]) wrong.push(`${printFormula(formula)} dio ${text}`);
  }
  expect(wrong).toEqual([]);
  // That it does not pass for being all empty.
  expect(seen.full).toBeGreaterThan(2_000);
  expect(seen.empty).toBeGreaterThan(300);
});
