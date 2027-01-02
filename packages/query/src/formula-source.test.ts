/**
 * The query with the formulas inside (ADR 0228), without database: what is read, what is never
 * written and in what order the values go. What it gives against a real source is tested in the app
 * (`formula-source.test.ts`).
 */
import { POSTGRES_FORMULAS, type SqlDialect } from "@mixto/connectors";
import type { FormulaDatetime } from "@mixto/connectors/formula";
import { type AccessDecision, isAppError, plainColumn, zoneClock } from "@mixto/core";
import {
  checkFormula,
  type FormulaCallNode,
  type FormulaKind,
  type FormulaNode,
  parseFormula,
} from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import { withCalculatedColumns } from "./calculated-columns";
import { type FormulaSourceRequest, sourceWithFormulas } from "./formula-source";
import { compilePushdown, type PushdownQuery, rowsThatMeet } from "./pushdown";
import { NUMBERED, POSITIONAL } from "./testing/dialects";

const COLUMNS = [
  { name: "zona", type: "text" },
  { name: "monto", type: "decimal" },
  { name: "sueldo", type: "decimal" },
  { name: "momento", type: "datetime" },
  { name: "s0", type: "text" },
] as const;
const withFormulas = (dialect: SqlDialect): SqlDialect => ({
  ...dialect,
  grouping: { exactText: "exact({x})" },
  formulas: { ...POSTGRES_FORMULAS, barrier: "{0}\nBARRERA" },
});
const DIALECT = withFormulas(NUMBERED);
const SOURCE = { sql: "select * from t where a = $1 order by b;", params: [text("p1", "uno")] };
function text(name: string, value: string) {
  return { name, type: "text", value } as const;
}

const ACCESS: AccessDecision = {
  rows: { kind: "all" },
  masked: [],
  hidden: [],
  required: [],
  compared: [],
};
const ONLY_NORTH: AccessDecision["rows"] = {
  kind: "filtered",
  filters: [{ column: "zona", type: "text", values: ["norte"] }],
};

function build(
  calculated: Readonly<Record<string, string>>,
  summaries: readonly string[],
  {
    access = null,
    dialect = DIALECT,
    source = SOURCE,
    ...more
  }: {
    access?: AccessDecision | null;
    dialect?: SqlDialect;
    source?: typeof SOURCE;
    keep?: readonly string[];
    datetimes?: Readonly<Record<string, FormulaDatetime>>;
    keepOrder?: boolean;
  } = {},
) {
  const kinds: [FormulaNode, FormulaKind][] = [];
  const read = (formula: string): FormulaNode => {
    const parsed = parseFormula(formula, { kind: "dataset", isMeasure: () => false });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problem));
    const checked = checkFormula(parsed.formula, {
      column: (name) => {
        const found = COLUMNS.find((column) => column.name === name);
        return found ? { type: found.type, magnitude: null } : null;
      },
      measure: () => null,
      table: () => false,
      variable: () => null,
    });
    if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
    kinds.push(...checked.kinds);
    return parsed.formula;
  };
  const request: Omit<FormulaSourceRequest, "kinds"> = {
    columns: COLUMNS,
    keep: [],
    calculated: Object.entries(calculated).map(([name, formula]) => ({
      name,
      formula: read(formula),
    })),
    summaries: summaries.map((one) => read(one) as FormulaCallNode),
    datetimes: {},
    settings: { zone: zoneClock("UTC"), weekStart: 1, today: "2031-05-06" },
    timezone: "UTC",
    keepOrder: false,
    ...more,
  };
  return sourceWithFormulas(source, { ...request, kinds: new Map(kinds) }, dialect, access);
}
const formulaOf = (text: string) => {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problem));
  return parsed.formula;
};
function reasonOf(run: () => unknown): unknown {
  try {
    run();
    return "no falló";
  } catch (error) {
    if (!isAppError(error)) throw error;
    if (error.code === "internal") return "internal";
    return error.details.operation ?? error.details.reason;
  }
}

describe("la consulta", () => {
  it("cada resumen junta su columna, y una que la pregunta usa pasa tal cual", () => {
    const { source, measures } = build({}, ["SUM([monto] * 2)", "COUNTROWS()"], { keep: ["zona"] });
    // There is already an `s0` column: the own names dodge it.
    expect(measures).toEqual([
      { agg: "sum", column: { name: "_s0", type: "decimal" } },
      { agg: "count_rows", column: null },
    ]);
    expect(source.sql).toBe(
      'SELECT f.p0 AS "zona", (f.c1 * $2) AS "_s0"\nFROM (\n' +
        'SELECT d."zona" AS p0, CASE WHEN d."monto" - d."monto" = 0 THEN d."monto" END AS c1\n' +
        "FROM (\nselect * from t where a = $1 \n) AS d\n) AS f",
    );
    expect(source.params.map(({ name, value }) => [name, value])).toEqual([
      ["p1", "uno"],
      ["p2", "2"],
    ]);
  });

  it("con marcas `?` los valores van en el orden del texto, también con política", () => {
    const { source } = build({ doble: "[monto] * 2" }, [], {
      dialect: withFormulas(POSITIONAL),
      source: { ...SOURCE, sql: "select * from t where a = ?" },
      access: { ...ACCESS, rows: ONLY_NORTH },
    });
    expect(source.params.map(({ value }) => value)).toEqual(["2", "uno", "norte"]);
    expect(source.sql.match(/\?/g)).toHaveLength(3);
  });

  it("agrupa por el camino de siempre", () => {
    const { source, access, measures } = build({ alto: "[monto] > 5" }, ["SUM([monto])"], {
      access: { ...ACCESS, rows: ONLY_NORTH },
    });
    const { sql } = compilePushdown(
      {
        filters: [],
        select: { kind: "groups", keys: [{ name: "alto", type: "boolean" }], measures },
        keepOrder: false,
      },
      source,
      DIALECT,
      access,
    );
    // The policy is applied only once, inside.
    expect(sql.match(/IN \(\$/g)).toHaveLength(1);
    expect(sql).toContain("GROUP BY k0");
  });
});

describe("lo que da una fórmula se lee tal cual (ADR 0520)", () => {
  /** How many values are looked at before using them. */
  const looks = (sql: string) =>
    sql.split(" = 0 THEN ").length - 1 + sql.split("exact(").length - 1;
  const written = (query: Omit<PushdownQuery, "keepOrder">, made: ReturnType<typeof build>) =>
    compilePushdown({ ...query, keepOrder: false }, made.source, DIALECT, made.access).sql;

  it("al sumarla, al agrupar por ella y al filtrar: solo se mira lo que trae la consulta", () => {
    const made = build({ doble: "[monto] * 2", lugar: '[zona] & "!"' }, ["SUM([monto] * 3)"]);
    expect(looks(made.source.sql)).toBe(2);
    const [doble, lugar] = made.calculated;
    if (doble === undefined || lugar === undefined) throw new Error("Faltan las calculadas");
    const sql = written(
      {
        filters: [{ kind: "compare", column: doble, op: ">", to: { type: "decimal", value: "1" } }],
        select: {
          kind: "groups",
          keys: [lugar],
          measures: [...made.measures, { agg: "avg", column: doble }],
        },
      },
      made,
    );
    expect(looks(sql)).toBe(2);
  });

  it("una columna que solo pasa se sigue mirando", () => {
    const made = build({ doble: "[monto] * 2" }, [], { keep: ["zona"] });
    const sql = written(
      {
        filters: [],
        select: { kind: "groups", keys: [{ name: "zona", type: "text" }], measures: [] },
      },
      made,
    );
    expect(looks(sql)).toBe(2);
  });

  it("lo sigue siendo a través de un filtro y de otra fórmula encima", () => {
    const columns = [
      { ...plainColumn("monto", "decimal") },
      { ...plainColumn("doble", "decimal"), formula: formulaOf("[monto] * 2") },
    ];
    const settings = { timezone: "UTC", weekStart: 1, today: "2031-05-06" };
    const own = withCalculatedColumns(
      SOURCE,
      { columns, settings, datetimes: {} },
      new Set(["monto", "doble"]),
      DIALECT,
      { keepOrder: false },
    );
    // The one that only passes is still of the source.
    expect([...(own.clean ?? [])]).toEqual(["doble"]);
    const few = rowsThatMeet(own, DIALECT, null, [
      { kind: "null", column: { name: "doble", type: "decimal" }, negated: true },
    ]);
    const over = withCalculatedColumns(
      few,
      {
        columns: [
          ...columns,
          { ...plainColumn("cuatro", "decimal"), formula: formulaOf("[doble] * 2") },
        ],
        settings,
        datetimes: {},
        ready: new Set(["doble"]),
      },
      new Set(["doble", "cuatro"]),
      DIALECT,
      { keepOrder: false },
    );
    // The source one, in each formula that reads it; the calculated one, never.
    expect(looks(over.sql)).toBe(2);
    expect([...(over.clean ?? [])].sort()).toEqual(["cuatro", "doble"]);
  });
});

describe("los permisos", () => {
  it("la política de fila va adentro y detrás de la barrera; sin política no hay barrera", () => {
    expect(build({}, ["SUM([monto])"]).source.sql).not.toContain("BARRERA");
    const limited = build({}, ["SUM([monto])"], { access: { ...ACCESS, rows: ONLY_NORTH } });
    expect(limited.source.sql).toMatch(/WHERE [^\n]*IN \(\$2\)[^\n]*\nBARRERA\n\) AS d\n\) AS f$/);
    expect(limited.access?.rows).toEqual({ kind: "all" });
  });

  it("lo que nombra una columna sensible llega vacío y no se escribe, tampoco en una condición", () => {
    const access = { ...ACCESS, masked: ["sueldo"] };
    const built = build(
      { a: "ISEMPTY([sueldo])", b: "[monto] + 1" },
      ["COUNTROWS([sueldo] > 100)", "SUM([monto], [sueldo] > 100)", "SUM([monto])"],
      { access, keep: ["sueldo"] },
    );
    expect(built.source.sql).not.toContain("sueldo");
    expect(built.access?.masked).toEqual(["_s0", "_s1", "a", "sueldo"]);
    const grouped = compilePushdown(
      {
        filters: [],
        select: { kind: "groups", keys: [], measures: built.measures },
        keepOrder: false,
      },
      built.source,
      DIALECT,
      built.access,
    );
    expect(grouped.sql).toContain("NULL AS m0, NULL AS m1, SUM(v2) AS m2");
  });

  it("una columna oculta no existe: da el mismo error que una que no está", () => {
    const access = { ...ACCESS, hidden: ["sueldo"] };
    expect(reasonOf(() => build({}, ["COUNTROWS([sueldo] > 100)"], { access }))).toBe(
      "unknown_name",
    );
    expect(reasonOf(() => build({}, [], { access, keep: ["sueldo"] }))).toBe("unknown_name");
    expect(reasonOf(() => build({}, [], { keep: ["nada"] }))).toBe("unknown_name");
  });

  it("una calculada con el nombre de una oculta no lo delata: se arma como con cualquier nombre", () => {
    const access = { ...ACCESS, hidden: ["s0", "sueldo"], masked: ["s0", "sueldo"] };
    const ask = (name: string) => {
      const built = build({ [name]: "[monto] + 1" }, ["SUM([monto])"], { access });
      const grouped = compilePushdown(
        {
          filters: [],
          select: { kind: "groups", keys: built.calculated, measures: built.measures },
          keepOrder: false,
        },
        built.source,
        DIALECT,
        built.access,
      );
      return grouped.sql.replaceAll(`"${name}"`, '"X"');
    };
    expect(ask("sueldo")).toBe(ask("sobra"));
    expect(ask("sueldo")).not.toContain("NULL AS");
    // Nor do the summaries' own names give it away: one is named like the hidden `s0`.
    expect(ask("otra")).toContain('AS "s0"');
    expect(ask("otra")).not.toMatch(/_s0|NULL AS/);
    // A formula still cannot read it, even if a calculated one is named the same.
    expect(reasonOf(() => build({ sueldo: "[monto]", b: "[sueldo]" }, [], { access }))).toBe(
      "unknown_name",
    );
  });

  it("una calculada con el nombre de una visible, o de otra calculada, es un error de quien arma", () => {
    expect(reasonOf(() => build({ zona: "[monto]" }, []))).toBe("internal");
    const access = { ...ACCESS, masked: ["sueldo"] };
    expect(reasonOf(() => build({ sueldo: "[monto]" }, [], { access }))).toBe("internal");
  });

  it("una política que no se puede aplicar a estas columnas no arma nada, para nadie", () => {
    const on = (column: string, type: "text" | "number", values: string[]): AccessDecision => ({
      ...ACCESS,
      rows: { kind: "filtered", filters: [{ column, type, values }] },
    });
    const refused = "access_policy_not_applicable";
    const cases: readonly AccessDecision[] = [
      // Number against text would make the query fail showing the value; text against number, let rows
      // through.
      on("zona", "number", ["1"]),
      on("monto", "text", ["1"]),
      on("nada", "text", ["1"]),
      // To whoever receives all the rows, or none, too: the policy is wrong just the same.
      { ...ACCESS, compared: [{ column: "zona", type: "number" }] },
      { ...ACCESS, required: ["nada"] },
      { ...ACCESS, rows: { kind: "none" }, compared: [{ column: "monto", type: "text" }] },
      { ...ACCESS, masked: ["nada"] },
      { ...ACCESS, hidden: ["nada"] },
    ];
    for (const access of cases) {
      expect(reasonOf(() => build({}, ["COUNTROWS()"], { access }))).toBe(refused);
    }
    expect(
      reasonOf(() => build({}, ["COUNTROWS()"], { access: on("zona", "text", ["norte"]) })),
    ).toBe("no falló");
  });

  it("una fuente que no declara fórmulas no las calcula", () => {
    const { formulas: _, ...dialect } = DIALECT;
    expect(reasonOf(() => build({}, ["SUM([monto])"], { dialect }))).toBe("barrier");
  });
});
