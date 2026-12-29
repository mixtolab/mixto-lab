import { describe, expect, it } from "vitest";
import { zoneClock } from "../zone-clock";
import type { FormulaSettings, FormulaType, FormulaValue } from "./catalog";
import { checkFormula } from "./check";
import { emptyOperands } from "./empties";
import { compileFormula, readValue, writeValue } from "./evaluate";
import type { FormulaCallNode, FormulaColumnNode, FormulaNode } from "./nodes";
import { add, type Exact, exactOf } from "./numbers";
import { compileFinal, planFormulas } from "./plan";
import { printFormula } from "./print";
import { parseFormula } from "./text";

const TYPES: Readonly<Record<string, FormulaType>> = {
  tienda: "text",
  canal: "text",
  venta: "decimal",
  costo: "decimal",
};
const settings: FormulaSettings = { zone: zoneClock("UTC"), weekStart: 1, today: "2031-05-06" };
const CUTS: readonly FormulaColumnNode[] = [
  { kind: "column", name: "tienda" },
  { kind: "column", name: "canal" },
];

function read(text: string) {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  return parsed.formula;
}
function check(formula: FormulaNode) {
  const checked = checkFormula(formula, {
    column: (name) => (TYPES[name] ? { type: TYPES[name], magnitude: null } : null),
    measure: () => null,
    table: () => false,
    variable: () => null,
  });
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  return checked;
}
const planOf = (...texts: string[]) => {
  const result = planFormulas(texts.map(read), CUTS);
  if (!result.ok) return result;
  return result.plan.groupings.map(({ cuts, compared, summaries }) => [
    cuts.map((at) => CUTS[at]?.name).join("+") + (compared ? " antes" : ""),
    summaries.map((node) => printFormula(node)),
  ]);
};

describe("qué se le pide a la fuente", () => {
  it("cada resumen una vez, aunque esté en varias fórmulas", () => {
    expect(
      planOf(
        "(SUM([venta]) - SUM([costo])) / SUM([venta])",
        'SUM([venta], [canal] = "web")',
        "SUM([venta])",
      ),
    ).toEqual([
      ["tienda+canal", ["SUM([venta])", "SUM([costo])", 'SUM([venta], [canal] = "web")']],
    ]);
  });

  it("un `TOTAL` conserva los cortes que nombra, y uno que la pregunta no tiene no cuenta", () => {
    expect(planOf("SUM([venta]) / TOTAL(SUM([venta]), [canal])", "TOTAL(SUM([costo]))")).toEqual([
      ["tienda+canal", ["SUM([venta])"]],
      ["canal", ["SUM([venta])"]],
      ["", ["SUM([costo])"]],
    ]);
    expect(planOf("TOTAL(SUM([venta]), [costo])")).toEqual([["", ["SUM([venta])"]]]);
    // With all the cutoffs it is the same grouping.
    expect(planOf("SUM([venta]) - TOTAL(SUM([venta]), [canal], [tienda])")).toEqual([
      ["tienda+canal", ["SUM([venta])"]],
    ]);
  });

  it("`COMPARED` pide el otro período, y `CHANGE`, los dos", () => {
    expect(planOf("COMPARED(SUM([venta]))")).toEqual([["tienda+canal antes", ["SUM([venta])"]]]);
    expect(planOf("CHANGE(SUM([venta]))")).toEqual([
      ["tienda+canal", ["SUM([venta])"]],
      ["tienda+canal antes", ["SUM([venta])"]],
    ]);
  });

  it("tiene topes", () => {
    const over = Array.from({ length: 101 }, (_, i) => `SUM([venta] * ${i})`);
    expect(planOf(...over.slice(1))).toHaveLength(1);
    expect(planOf(...over)).toEqual({
      ok: false,
      reason: "too_large",
      what: "summaries",
      maximum: 100,
    });
  });
});

describe("las medidas que calcula otro", () => {
  const formula = (text: string) => {
    const parsed = parseFormula(text, { kind: "model" });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problem));
    return parsed.formula;
  };
  const kindsOf = (one: FormulaNode) => {
    const checked = checkFormula(one, {
      column: () => ({ type: "text", magnitude: null }),
      measure: () => ({ type: "decimal", level: "total", magnitude: null }),
      table: () => false,
      variable: () => null,
    });
    if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
    return checked.kinds;
  };

  it("se piden una vez por agrupación, y la cuenta lee cada una en la suya", () => {
    const share = formula("([venta] - [costo]) / TOTAL([venta], [canal])");
    const planned = planFormulas([share, formula("[costo] / [venta]")], CUTS);
    if (!planned.ok) throw new Error(planned.what);
    const { plan } = planned;
    expect(plan.groupings.map(({ cuts, measures }) => [cuts, measures.map((m) => m.name)])).toEqual(
      [
        [
          [0, 1],
          ["venta", "costo"],
        ],
        [[1], ["venta"]],
      ],
    );
    const values: Record<string, string> = { "0 0": "30", "0 1": "10", "1 0": "80" };
    const result = compileFinal(share, { plan, cuts: CUTS, kinds: kindsOf(share), settings })(
      (grouping, summary) => readValue(values[`${grouping} ${summary}`] ?? null, "decimal"),
    );
    expect(writeValue(result, "decimal")).toBe("0.25");
  });

  it("junto a un resumen, van después de él", () => {
    const mixed = formula("[venta] / COUNTROWS([lineas])");
    const planned = planFormulas([mixed], CUTS);
    if (!planned.ok) throw new Error(planned.what);
    const [grouping] = planned.plan.groupings;
    expect(grouping?.summaries).toHaveLength(1);
    expect(grouping?.measures.map(({ name }) => name)).toEqual(["venta"]);
  });

  it("cuentan para el tope", () => {
    const many = Array.from({ length: 101 }, (_, i) => formula(`[medida ${i}] * 2`));
    expect(planFormulas(many.slice(1), CUTS).ok).toBe(true);
    expect(planFormulas(many, CUTS)).toMatchObject({ ok: false, what: "summaries", maximum: 100 });
  });
});

// ── Against the sum done by hand over the rows ─────────────────────────────────────────

type Fact = Readonly<Record<string, string | null>>;
const NOW: readonly Fact[] = [
  { tienda: "norte", canal: "web", venta: "100", costo: "60" },
  { tienda: "norte", canal: "web", venta: "50", costo: null },
  { tienda: "norte", canal: "local", venta: "30", costo: "10" },
  { tienda: "sur", canal: "web", venta: null, costo: "5" },
  { tienda: "sur", canal: "local", venta: "20", costo: "20" },
];
const BEFORE: readonly Fact[] = [
  { tienda: "norte", canal: "web", venta: "120", costo: "60" },
  { tienda: "norte", canal: "local", venta: "0", costo: "10" },
];

function summarize(node: FormulaCallNode, rows: readonly Fact[]): FormulaValue {
  const [what, when] = node.fn === "countrows" ? [undefined, node.args[0]] : node.args;
  const reader = (formula: FormulaNode) =>
    compileFormula<Fact>(formula, {
      kinds: check(formula).kinds,
      settings,
      division: "float",
      leaf: (leaf) =>
        leaf.kind === "column"
          ? (row) => readValue(row[leaf.name] ?? null, TYPES[leaf.name] ?? "text")
          : null,
    });
  const kept = when ? rows.filter((row) => reader(when)(row) === true) : rows;
  if (!what) return exactOf(kept.length);
  const values = kept.map(reader(what)).filter((value) => value !== null) as Exact[];
  const sum = values.reduce<Exact | null>((all, one) => (all ? add(all, one) : one), null);
  if (node.fn === "sum") return sum;
  if (node.fn === "count") return exactOf(values.length);
  if (node.fn === "average") return sum && { ...sum, d: sum.d * BigInt(values.length) };
  throw new Error(node.fn);
}

function answer(formula: FormulaNode, group: readonly [string, string]) {
  const { kinds, type } = check(formula);
  const planned = planFormulas([formula], CUTS);
  if (!planned.ok) throw new Error(planned.what);
  const { plan } = planned;
  const final = compileFinal(formula, { plan, cuts: CUTS, kinds, settings });
  return writeValue(
    final((grouping, summary) => {
      const { cuts, compared, summaries } = plan.groupings[grouping] ?? {};
      const node = summaries?.[summary];
      if (!node || !cuts) throw new Error("fuera del plan");
      const rows = (compared ? BEFORE : NOW).filter((row) =>
        cuts.every((at) => row[CUTS[at]?.name ?? ""] === group[at]),
      );
      return summarize(node, rows);
    }),
    type,
  );
}

describe("la cuenta final", () => {
  it.each([
    ["(SUM([venta]) - SUM([costo])) / SUM([venta])", ["norte", "web"], 0.6],
    ["SUM([venta] - [costo])", ["norte", "web"], "40"],
    ["SUM([venta]) / TOTAL(SUM([venta]))", ["norte", "web"], 0.75],
    ["SUM([venta]) / TOTAL(SUM([venta]), [canal])", ["norte", "local"], 0.6],
    ["AVERAGE([venta])", ["norte", "web"], "75"],
    ["COUNTROWS([costo] > 5) + TOTAL(COUNTROWS())", ["sur", "local"], 6],
    // The third is not rounded along the way.
    ["ROUND(SUM([venta]) / 3 * 3, 2)", ["sur", "local"], "20.00"],
    ["CHANGE(SUM([venta]))", ["norte", "web"], 0.25],
    // With a zero base, or without comparison, there is no variation.
    ["CHANGE(SUM([venta]))", ["norte", "local"], null],
    ["CHANGE(SUM([venta]))", ["sur", "local"], null],
    ["SUM([venta]) - COMPARED(SUM([venta]))", ["norte", "local"], "30"],
    ["CHANGE(-SUM([costo]))", ["norte", "web"], 0],
  ] as const)("%s en %j", (text, group, expected) => {
    expect(answer(read(text), group)).toEqual(expected);
  });

  it("`CHANGE` da lo mismo, y avisa en lo mismo, que su cuenta escrita entera", () => {
    const [short, long] = [
      "CHANGE(SUM([venta]) - SUM([costo]))",
      "(SUM([venta]) - SUM([costo]) - COMPARED(SUM([venta]) - SUM([costo]))) / ABS(COMPARED(SUM([venta]) - SUM([costo])))",
    ].map(read);
    if (!short || !long) throw new Error("no se leyó");
    const flagOf = (formula: FormulaNode) => {
      const { kinds } = check(formula);
      const flag = emptyOperands(formula, (node) => kinds.get(node)?.level === "value");
      if (!flag) throw new Error("se esperaba un aviso");
      return flag;
    };
    const groups = ["norte", "sur"].flatMap((a) =>
      ["web", "local"].map((b): readonly [string, string] => [a, b]),
    );
    for (const group of groups) {
      expect(answer(short, group)).toEqual(answer(long, group));
      expect(answer(flagOf(short), group)).toEqual(answer(flagOf(long), group));
    }
    // In south there was no previous period: the warning looks at the comparison group, and not
    // only at its own.
    expect(answer(flagOf(short), ["sur", "local"])).toBe(true);
    expect(answer(flagOf(short), ["norte", "web"])).toBe(false);
  });

  it("un acumulado lo lleva quien tiene las filas", () => {
    const formula = read("RUNNING(SUM([venta])) * 2");
    const { kinds } = check(formula);
    const planned = planFormulas([formula], CUTS);
    if (!planned.ok) throw new Error(planned.what);
    const options = { plan: planned.plan, cuts: CUTS, kinds, settings };
    const final = compileFinal(formula, { ...options, running: () => () => exactOf(7) });
    expect(
      writeValue(
        final(() => null),
        "decimal",
      ),
    ).toBe("14");
    expect(() => compileFinal(formula, options)).toThrow("has no value here");
  });
});
