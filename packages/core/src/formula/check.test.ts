import { describe, expect, it } from "vitest";
import type { Magnitude } from "../format";
import { FORMULA_FUNCTIONS, type FormulaType } from "./catalog";
import { checkFormula, type FormulaScope } from "./check";
import { magnitudeOfCall, shownMagnitude } from "./magnitudes";
import { printFormula } from "./print";
import { randomRowFormula, seededRandom } from "./random-formulas";
import { type FormulaNaming, parseFormula } from "./text";

const COLUMNS: Readonly<Record<string, FormulaType>> = {
  entero: "integer",
  monto: "decimal",
  peso: "float",
  canal: "text",
  activo: "boolean",
  día: "date",
  hora: "datetime",
  turno: "time",
  extra: "json",
  venta: "decimal",
};
const SCOPE: FormulaScope = {
  column: (name) => {
    if (name === "doble") return "ambiguous";
    const type = COLUMNS[name];
    return type ? { type, magnitude: null } : null;
  },
  measure: (name) =>
    name === "venta" || name === "margen"
      ? { type: "decimal", level: "total", magnitude: null }
      : name === "corrida"
        ? { type: "decimal", level: "result", magnitude: null }
        : null,
  table: () => false,
  variable: (name) => (name === "meta" ? { type: "decimal" } : null),
};
const NAMING: FormulaNaming = {
  kind: "dataset",
  isMeasure: (name) => SCOPE.measure(name) !== null,
};

function check(text: string, scope = SCOPE, naming = NAMING) {
  const parsed = parseFormula(text, naming);
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  return checkFormula(parsed.formula, scope);
}
function kind(text: string): string {
  const checked = check(text);
  return checked.ok ? `${checked.type} ${checked.level}` : JSON.stringify(checked.problems);
}
function problems(text: string): string[] {
  const checked = check(text);
  return checked.ok ? [] : checked.problems.map((problem) => `${problem.path} ${problem.reason}`);
}

describe("el tipo y el nivel de una fórmula", () => {
  it.each([
    ["1", "integer value"],
    ["1 + 0.5", "decimal value"],
    ["[entero] * [entero]", "integer row"],
    ["[entero] * 1.5", "decimal row"],
    ["[peso] + [monto]", "float row"],
    ["[entero] / 2", "float row"],
    ["ROUND([entero] / 2, 0)", "decimal row"],
    ["SUM([monto])", "decimal total"],
    ['SUM([entero], [canal] = "web")', "integer total"],
    ["AVERAGE([entero])", "decimal total"],
    ["AVERAGE([peso])", "float total"],
    ["COUNTROWS()", "integer total"],
    ["COUNTROWS([activo])", "integer total"],
    ["COUNTUNIQUE([canal])", "integer total"],
    ["MAX([día])", "date total"],
    ["SUM([monto]) / COUNTROWS()", "float total"],
    ["[margen] / @meta", "float total"],
    ["[venta] / TOTAL([venta])", "float result"],
    ["TOTAL([venta], [canal])", "decimal result"],
    ["RUNNING(SUM([entero]))", "integer result"],
    ["CHANGE([venta])", "float result"],
    // The accumulated of a share and that of an accumulated: today they can be saved on a page.
    ["RUNNING([venta] / TOTAL([venta]))", "float result"],
    ["RUNNING(RUNNING([venta]))", "decimal result"],
    ["[corrida] + [venta]", "decimal result"],
    ["IF([activo], [entero], 1.5)", "decimal row"],
    ['CASE([activo], [canal], [entero] > 1, "b", "c")', "text row"],
    ["IFEMPTY([día], TODAY())", "date row"],
    ['DATEDIFF([hora], TODAY(), "month")', "integer row"],
    ["ISEMPTY([extra])", "boolean row"],
    ["COUNT([extra])", "integer total"],
  ])("%s es %s", (text, expected) => {
    expect(kind(text)).toBe(expected);
  });
});

describe("lo que se rechaza, con su lugar", () => {
  it.each([
    ["[nada] + 1", ["/args/0 unknown_name"]],
    ["@otra + 1", ["/args/0 unknown_name"]],
    ["[doble] + 1", ["/args/0 ambiguous_field"]],
    ["[entero] / SUM([monto])", ["/args/1 mixed_levels"]],
    ["[entero] + [margen]", ["/args/1 mixed_levels"]],
    ["SUM(SUM([monto]))", ["/args/0 nested_summary"]],
    ["SUM([margen])", ["/args/0 nested_summary"]],
    ["SUM(1)", [" wrong_level"]],
    ["TOTAL([entero])", [" wrong_level"]],
    ["TOTAL(RUNNING([venta]))", [" wrong_level"]],
    ["CHANGE(RUNNING([venta]))", [" wrong_level"]],
    ["RUNNING([entero])", [" wrong_level"]],
    ["[canal] + 1", ["/args/0 wrong_type"]],
    ["[canal] = 1", ["/args/1 wrong_type"]],
    ["[día] = [hora]", ["/args/1 wrong_type"]],
    // The order of a text depends on the language: there is not just one.
    ['[canal] < "m"', ["/args/0 wrong_type", "/args/1 wrong_type"]],
    ["MAX([canal])", ["/args/0 wrong_type"]],
    ["SUM([canal])", ["/args/0 wrong_type"]],
    ["HOUR([día])", ["/args/0 wrong_type"]],
    ["[extra] = [extra]", ["/args/0 wrong_type", "/args/1 wrong_type"]],
    ["IF([entero], 1, 2)", ["/args/0 wrong_type"]],
    ['IF([activo], 1, "a")', ["/args/2 wrong_type"]],
    ["ROUND([monto], [entero])", ["/args/1 not_constant"]],
    ["ROUND([monto], 13)", ["/args/1 not_allowed"]],
    ['PERIODSTART([día], "siglo")', ["/args/1 not_allowed"]],
    ["PERIODSTART([día], [canal])", ["/args/1 not_constant"]],
    ["TOTAL([venta], 1)", ["/args/1 wrong_type"]],
    ["ABS()", [" wrong_arguments"]],
    ["ABS(1, 2)", [" wrong_arguments"]],
    ["COUNTROWS([activo], [activo])", [" wrong_arguments"]],
    // All the problems at once, and none as a knock-on.
    ["ABS([nada]) + LEN([entero])", ["/args/0/args/0 unknown_name", "/args/1/args/0 wrong_type"]],
  ])("%s", (text, expected) => {
    expect(problems(text)).toEqual(expected);
  });

  it("los decimales negativos de ROUND se escriben con signo", () => {
    expect(kind("ROUND([monto], -3)")).toBe("decimal row");
  });

  it("una columna suelta que se escribiría como una medida se rechaza", () => {
    const loose = checkFormula({ kind: "column", name: "venta" }, SCOPE);
    expect(loose.ok ? [] : loose.problems.map((problem) => problem.reason)).toEqual([
      "ambiguous_field",
    ]);
    // Per row there are no measures: there it is the column.
    const byRow: FormulaScope = { ...SCOPE, measure: () => null };
    expect(checkFormula({ kind: "column", name: "venta" }, byRow).ok).toBe(true);
  });

  it("en un modelo, COUNTROWS pide una tabla que exista", () => {
    const model: FormulaScope = {
      ...SCOPE,
      column: (name, table) => (table === "ventas" ? SCOPE.column(name, undefined) : null),
      table: (name) => name === "ventas",
    };
    const run = (text: string) => {
      const checked = check(text, model, { kind: "model" });
      return checked.ok ? checked.level : checked.problems.map((problem) => problem.reason);
    };
    expect(run("COUNTROWS([ventas])")).toBe("total");
    expect(run("COUNTROWS([ventas], [ventas].[monto] > 0)")).toBe("total");
    expect(run("COUNTROWS([otra])")).toEqual(["unknown_name"]);
  });

  it("lo guardado con una función que ya no está dice cuál", () => {
    const checked = checkFormula({ kind: "call", fn: "to_string", args: [] }, SCOPE);
    expect(checked.ok ? null : checked.problems[0]?.reason).toBe("unknown_function");
  });
});

it("toda fórmula al azar pasa la revisión con el tipo pedido", { timeout: 60_000 }, () => {
  const random = seededRandom(7);
  const columns = Object.entries(COLUMNS)
    .filter(([, type]) => type !== "json" && type !== "time")
    .map(([name, type]) => ({ name, type }));
  const byRow: FormulaScope = { ...SCOPE, measure: () => null };
  const wrong: string[] = [];
  for (let i = 0; i < 2_000; i += 1) {
    const type = (["integer", "text", "boolean", "date"] as const)[i % 4] ?? "text";
    const formula = randomRowFormula([type], { random, columns, depth: 5 });
    const checked = checkFormula(formula, byRow);
    if (!checked.ok || checked.type !== type) wrong.push(printFormula(formula));
  }
  expect(wrong).toEqual([]);
});

describe("monedas y unidades (ADR 0223 y 0228, punto 7.4)", () => {
  const euros: Magnitude = { kind: "currency", name: "EUR" };
  const measured: Readonly<Record<string, Magnitude>> = {
    dólares: { kind: "currency", name: "USD" },
    costo: { kind: "currency", name: "USD" },
    euros,
    kilos: { kind: "unit", name: "kg" },
    cajas: { kind: "unit", name: "cajas" },
  };
  const scope: FormulaScope = {
    ...SCOPE,
    column: (name, table) => {
      const magnitude = measured[name];
      return magnitude ? { type: "decimal", magnitude } : SCOPE.column(name, table);
    },
    measure: (name) =>
      name === "ingreso"
        ? { type: "decimal", level: "total", magnitude: { of: euros, per: null } }
        : name === "clientes por euro"
          ? { type: "decimal", level: "total", magnitude: { of: null, per: euros } }
          : null,
  };
  const naming: FormulaNaming = {
    kind: "dataset",
    isMeasure: (name) => scope.measure(name) !== null,
  };
  const magnitude = (text: string) => {
    const checked = check(text, scope, naming);
    if (!checked.ok) return JSON.stringify(checked.problems);
    return shownMagnitude(checked.magnitude)?.name ?? null;
  };
  const mixed = (text: string) => {
    const checked = check(text, scope, naming);
    return checked.ok
      ? []
      : checked.problems.map(({ path, reason, params }) => [path, reason, params]);
  };

  it.each([
    ["[dólares] + [euros]", "/args/1", "+", "USD", "EUR"],
    ["[monto] + [dólares] - [euros]", "/args/1", "-", "USD", "EUR"],
    ["SUM([dólares]) - SUM([euros])", "/args/1", "-", "USD", "EUR"],
    ["SUM([dólares]) + [ingreso]", "/args/1", "+", "USD", "EUR"],
    ["SUM([dólares] + [euros])", "/args/0/args/1", "+", "USD", "EUR"],
    ["SUM([dólares], [dólares] > [euros])", "/args/1/args/1", ">", "USD", "EUR"],
    ["[kilos] + [cajas]", "/args/1", "+", "kg", "cajas"],
    ["[kilos] + [dólares]", "/args/1", "+", "kg", "USD"],
    ['IF([canal] = "web", [dólares], [euros])', "/args/2", "IF", "USD", "EUR"],
    ["CASE([activo], [dólares], NOT([activo]), 0, [euros])", "/args/4", "CASE", "USD", "EUR"],
    ["IFEMPTY([dólares], [euros])", "/args/1", "IFEMPTY", "USD", "EUR"],
    ["IN([dólares], 1, [euros])", "/args/2", "IN", "USD", "EUR"],
    ["[dólares] = [euros]", "/args/1", "=", "USD", "EUR"],
    ["[dólares] / [euros]", "/args/1", "/", "USD", "EUR"],
    ["[dólares] * [euros]", "/args/1", "*", "USD", "EUR"],
    ["[dólares] * [costo]", "/args/1", "*", "USD", "USD"],
    ["ROUND(ABS(-[dólares]), 2) + [euros]", "/args/1", "+", "USD", "EUR"],
    ["TOTAL(SUM([dólares])) - AVERAGE([euros])", "/args/1", "-", "USD", "EUR"],
    ["RUNNING(MAX([dólares])) - COMPARED(MIN([euros]))", "/args/1", "-", "USD", "EUR"],
  ])("%s se rechaza", (text, path, name, expected, actual) => {
    const params = { name, expected, expectedPer: null, actual, actualPer: null };
    expect(mixed(text)).toEqual([[path, "mixed_units", params]]);
  });

  // `USD/cajas` is dollars per box; `/USD`, something per dollar without saying what.
  it.each([
    // A price stays in its currency.
    ["[dólares] / [cajas] + [euros]", "/args/1", "USD/cajas", "EUR"],
    // What goes below counts just the same, even if nobody says what the top is in.
    ["[monto] / [dólares] + [monto] / [euros]", "/args/1", "/USD", "/EUR"],
    ["1 / [dólares] + 1 / [euros]", "/args/1", "/USD", "/EUR"],
    ["[monto] / [dólares] > [monto] / [euros]", "/args/1", "/USD", "/EUR"],
    ["([monto] / [dólares]) / ([monto] / [euros])", "/args/1", "/USD", "/EUR"],
    ["[monto] / [dólares] * [euros]", "/args/1", "/USD", "EUR"],
    ["1 / [dólares] / [costo]", "/args/1", "/USD", "USD"],
    ["COUNTROWS() / SUM([dólares]) + COUNTROWS() / SUM([euros])", "/args/1", "/USD", "/EUR"],
    ["COUNTROWS() / SUM([dólares]) - [clientes por euro]", "/args/1", "/USD", "/EUR"],
    ["IF([activo], [monto] / [dólares], [monto] / [euros])", "/args/2", "/USD", "/EUR"],
    ["IFEMPTY(ROUND([monto] / [dólares], 2), 1 / [euros])", "/args/1", "/USD", "/EUR"],
    ["[cajas] / [dólares] + [euros]", "/args/1", "cajas/USD", "EUR"],
    ["[monto] / [dólares] + [costo]", "/args/1", "/USD", "USD"],
    ["[cajas] / [dólares] + [cajas]", "/args/1", "cajas/USD", "cajas"],
    ["[dólares] / [kilos] - [costo] / [cajas]", "/args/1", "USD/kg", "USD/cajas"],
    ["[monto] / [kilos] - [monto] / [cajas]", "/args/1", "/kg", "/cajas"],
    // What one in the middle keeps quiet does not erase what the first said.
    ["[monto] / [dólares] + [monto] + 1 / [euros]", "/args/1", "/USD", "/EUR"],
    ["[dólares] + [monto] / [kilos] - [monto] / [cajas]", "/args/1", "USD/kg", "/cajas"],
  ])("%s se rechaza por lo de abajo", (text, path, expected, actual) => {
    const written = mixed(text).map(([at, reason, params]) => {
      const { expected, expectedPer, actual, actualPer } = params as Record<string, string | null>;
      const side = (of?: string | null, per?: string | null) =>
        `${of ?? ""}${per ? `/${per}` : ""}`;
      return [at, reason, side(expected, expectedPer), side(actual, actualPer)];
    });
    expect(written).toEqual([[path, "mixed_units", expected, actual]]);
  });

  it.each([
    ["[dólares] - [costo]", "USD"],
    ["[dólares] * 1.19", "USD"],
    ["2 * [kilos]", "kg"],
    ["[dólares] - @meta", "USD"],
    // What does not say what it is in contradicts nobody.
    ["[dólares] + [monto]", "USD"],
    ["IFEMPTY([dólares], 0)", "USD"],
    ["SUM([dólares] * [cajas])", "USD"],
    ["[cajas] * [dólares]", "USD"],
    ["SUM([dólares]) / COUNTROWS()", "USD"],
    ["AVERAGE([kilos])", "kg"],
    ["SUM([dólares]) / TOTAL(SUM([costo]))", null],
    ["[kilos] / [cajas]", null],
    ["[kilos] * [cajas]", null],
    ["1 / [kilos]", null],
    ["[cajas] / [dólares]", null],
    ["COUNT([dólares])", null],
    ["COUNT([dólares]) + COUNTUNIQUE([euros])", null],
    ["CHANGE(SUM([dólares]))", null],
    ["[dólares] > 1000", null],
    ["IF([dólares] > 0, [euros], 0)", "EUR"],
    ["[dólares] / [costo] - [euros] / [euros]", null],
    ["[monto] + 1", null],
    // What is on both sides goes away.
    ["[monto] / [dólares] * [costo]", null],
    ["([monto] / [dólares]) / ([monto] / [costo])", null],
    ["[monto] / [dólares] * [costo] + [euros]", "EUR"],
    ["[dólares] / [kilos] * [kilos]", "USD"],
    ["[kilos] / [cajas] * [cajas] + [kilos]", "kg"],
    ["[dólares] / (1 / [cajas])", "USD"],
    ["1 / (1 / [dólares])", "USD"],
    // What is below is not shown as the figure, and does not clash with what keeps quiet.
    ["[monto] / [dólares] + 1 / [costo]", null],
    ["[monto] / [dólares] + [monto] + 1", null],
    ["[kilos] / [cajas] + 1", null],
    // A price declared only in its currency is compared with a calculated one, and a quantity is
    // subtracted.
    ["[dólares] / [cajas] - [costo]", "USD"],
    ["SUM([dólares] * [cajas]) / SUM([cajas]) - AVERAGE([costo])", "USD"],
    ["SUM([dólares] * [cajas]) - SUM([costo])", "USD"],
  ])("%s queda en %s", (text, expected) => {
    expect(magnitude(text)).toBe(expected);
  });

  it("al azar: rechaza justo lo que juntaría dos monedas, contando arriba y abajo", () => {
    // Another way of keeping count: to what power each currency is raised. `null`, not possible.
    type Powers = readonly [usd: number, eur: number];
    const leaves: readonly (readonly [string, Powers])[] = [
      ["dólares", [1, 0]],
      ["costo", [1, 0]],
      ["euros", [0, 1]],
      ["monto", [0, 0]],
    ];
    const silent = ([usd, eur]: Powers) => usd === 0 && eur === 0;
    const random = seededRandom(20_310_507);
    const pick = <T>(from: readonly [T, ...T[]]): T =>
      from[Math.floor(random() * from.length)] ?? from[0];
    const build = (depth: number): readonly [string, Powers | null] => {
      if (depth === 0 || random() < 0.2) {
        const [name, powers] = leaves[Math.floor(random() * leaves.length)] ?? ["monto", [0, 0]];
        return [`[${name}]`, powers];
      }
      const [left, a] = build(depth - 1);
      const [right, b] = build(depth - 1);
      const fn = pick(["+", "-", "*", "/", "IFEMPTY"]);
      const text = fn === "IFEMPTY" ? `IFEMPTY(${left}, ${right})` : `(${left} ${fn} ${right})`;
      if (a === null || b === null) return [text, null];
      if (fn === "*" || fn === "/") {
        const sign = fn === "*" ? 1 : -1;
        const made: Powers = [a[0] + sign * b[0], a[1] + sign * b[1]];
        return [text, Math.abs(made[0]) + Math.abs(made[1]) > 1 ? null : made];
      }
      if (silent(a) || silent(b)) return [text, silent(a) ? b : a];
      return [text, a[0] === b[0] && a[1] === b[1] ? a : null];
    };
    const wrong: string[] = [];
    let accepted = 0;
    for (let i = 0; i < 5_000; i += 1) {
      const [text, powers] = build(3);
      const checked = check(text, scope, naming);
      if (checked.ok) accepted += 1;
      const currency = powers?.[0] === 1 ? "USD" : powers?.[1] === 1 ? "EUR" : null;
      const right = checked.ok
        ? powers !== null && (shownMagnitude(checked.magnitude)?.name ?? null) === currency
        : powers === null;
      if (!right) wrong.push(text);
    }
    expect(wrong).toEqual([]);
    // That it has not accepted everything or nothing.
    expect(accepted).toBeGreaterThan(500);
    expect(accepted).toBeLessThan(4_500);
  });

  it("toda función que entrega una cifra dice qué hace con la moneda", () => {
    // Those that count, give a part of a date or a variation carry none.
    const without = ["change", "count", "countrows", "countunique", "datediff", "day", "hour"];
    const parts = ["len", "month", "quarter", "weekday", "year"];
    const numeric = [...FORMULA_FUNCTIONS.values()].filter(({ result }) =>
      ["integer", "decimal", "float", "same", "sum", "average"].includes(result),
    );
    const money: Magnitude = { kind: "currency", name: "USD" };
    const silent = numeric
      .filter(({ id }) => {
        const result = magnitudeOfCall(id, [{ of: money, per: null }]);
        return result.ok && result.magnitude === null;
      })
      .map(({ id }) => id);
    expect(silent.sort()).toEqual([...without, ...parts].sort());
  });
});
