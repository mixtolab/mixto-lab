/**
 * The SQL of a formula (ADR 0228, point 9), without a database: what travels as a parameter, in what
 * order, and what is refused. That it gives the same as the server is tested by the conformance of
 * each connector.
 */
import { isAppError, zoneClock } from "@mixto/core";
import { checkFormula, type FormulaType, parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import { POSTGRES_FORMULAS } from "./formula-postgres";
import {
  type FormulaDatetime,
  type FormulaParameter,
  type FormulaSqlOptions,
  formulaSql,
  formulaSummarySql,
  type SqlFragment,
  writeFragment,
} from "./formula-sql";
import type { SqlDialect } from "./manifest";

const dialect: SqlDialect = {
  name: "inventado",
  identifierQuote: "double_quote",
  identifierEscape: "doubled",
  stringEscape: "doubled",
  statementSeparator: "semicolon",
  parameters: { style: "positional" },
  rowLimit: "limit",
  grouping: { exactText: "{x}" },
  formulas: POSTGRES_FORMULAS,
};
const TYPES: Readonly<Record<string, FormulaType>> = {
  nombre: "text",
  cantidad: "integer",
  precio: "decimal",
  peso: "float",
  alta: "date",
  instante: "datetime",
  reloj: "datetime",
  rara: "datetime",
  activa: "boolean",
};
const DATETIMES: Readonly<Record<string, FormulaDatetime>> = {
  instante: "instant",
  reloj: "clock",
};

function prepare(text: string, more: Partial<FormulaSqlOptions> = {}) {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problem));
  const checked = checkFormula(parsed.formula, {
    column: (name) => (TYPES[name] ? { type: TYPES[name], magnitude: null } : null),
    measure: () => null,
    table: () => false,
    variable: (name) => (name === "desde" ? { type: "datetime" } : null),
  });
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  const options: FormulaSqlOptions = {
    dialect,
    kinds: checked.kinds,
    column: ({ name }) => ({ sql: `f."${name}"`, datetime: DATETIMES[name] }),
    settings: { zone: zoneClock("UTC"), weekStart: 1, today: "2031-05-06" },
    timezone: "UTC",
    ...more,
  };
  return { formula: parsed.formula, options };
}
const fragmentOf = (text: string, more?: Partial<FormulaSqlOptions>): SqlFragment => {
  const { formula, options } = prepare(text, more);
  return formulaSql(formula, options);
};
function written(fragment: SqlFragment) {
  const values: FormulaParameter["value"][] = [];
  const text = writeFragment(fragment, ({ value }) => {
    values.push(value);
    return "?";
  });
  return { text, values };
}
function reasonOf(run: () => unknown): unknown {
  try {
    run();
    return "no falló";
  } catch (error) {
    if (!isAppError(error)) throw error;
    return error.details.operation ?? error.details.reason ?? error.code;
  }
}

describe("lo que viaja", () => {
  it("todo texto y todo decimal de la fórmula es un parámetro, en el orden del texto", () => {
    const { text, values } = written(
      fragmentOf(`IF([nombre] = "a'; --", [precio] * 1.5, 3) - [cantidad]`),
    );
    expect(values).toEqual(["a'; --", "1.5", "3"]);
    expect(text).not.toContain("--");
    expect(text).toBe(
      '(CASE WHEN (f."nombre" = (CAST(? AS text) COLLATE "C")) THEN (f."precio" * ?) ELSE ? END - CAST(f."cantidad" AS numeric))',
    );
  });

  it("con marcas sin número, un valor que se escribe dos veces va dos veces", () => {
    const { text, values } = written(fragmentOf(`STARTSWITH([nombre], "sur")`));
    expect(text.match(/\?/g)).toHaveLength(2);
    expect(values).toEqual(["sur", "sur"]);
  });

  it("lo que no depende de la fila lo calcula el servidor", () => {
    const { text, values } = written(fragmentOf(`[alta] >= DATEADD(TODAY(), -1, "month")`));
    expect(text).toBe('(f."alta" >= ?)');
    expect(values).toEqual(["2031-04-06"]);
  });
});

describe("el tamaño", () => {
  it("crece parejo con la fórmula, aunque una plantilla repita su argumento", () => {
    const nested = (depth: number) => {
      let text = "[alta]";
      for (let i = 0; i < depth; i += 1) text = `DATEADD(${text}, [cantidad], "month")`;
      return written(fragmentOf(text)).text.length;
    };
    const [ten, twenty, thirty] = [nested(10), nested(20), nested(30)];
    expect(thirty - twenty).toBeLessThan(1.1 * (twenty - ten));
  });

  it("una cadena de textos se arma de una vez", () => {
    const { text } = written(fragmentOf(Array(40).fill("[nombre]").join(" & ")));
    expect(text.match(/formula_text_too_long/g)).toHaveLength(1);
  });
});

describe("un IF en el «si no» de otro", () => {
  it("no queda uno dentro de otro: son más casos del mismo", () => {
    let text = "0";
    for (let i = 0; i < 40; i += 1) text = `IF([precio] = ${i}, ${i}, ${text})`;
    const found = written(fragmentOf(text)).text;
    expect(found.match(/CASE/g)).toHaveLength(1);
    expect(found.match(/WHEN/g)).toHaveLength(40);
  });

  it("si las ramas son de otro número, cada una se escribe como el de afuera", () => {
    const text = written(
      fragmentOf("IF([activa], [peso], IF([activa], [cantidad], [precio]))"),
    ).text;
    expect(text.match(/CASE/g)).toHaveLength(1);
    expect(text).toMatch(
      /THEN f."peso" WHEN .* THEN .*cantidad.*double precision.* ELSE .*precio.*double precision/,
    );
  });
});

describe("lo que se niega", () => {
  it("una operación que el conector no declara", () => {
    const { upper: _, ...formulas } = POSTGRES_FORMULAS;
    const without = { dialect: { ...dialect, formulas } };
    expect(reasonOf(() => fragmentOf("UPPER([nombre])", without))).toBe("upper");
    expect(reasonOf(() => fragmentOf("LOWER([nombre])", without))).toBe("no falló");
  });

  it("una fecha con hora que no se sabe si es un instante, o que mezcla los dos", () => {
    expect(reasonOf(() => fragmentOf("HOUR([rara])"))).toBe("datetime");
    expect(reasonOf(() => fragmentOf("HOUR(IFEMPTY([instante], [reloj]))"))).toBe("datetime");
    expect(reasonOf(() => fragmentOf("[instante] < [reloj]"))).toBe("date_type_mismatch");
  });

  it("un valor de la página con hora dice por sí mismo qué es", () => {
    const from = (value: string | null) => ({ variable: () => value });
    const text = "[instante] >= @desde";
    expect(reasonOf(() => fragmentOf(text, from("2031-01-01T00:00:00Z")))).toBe("no falló");
    expect(reasonOf(() => fragmentOf(text, from("2031-01-01T00:00:00")))).toBe(
      "date_type_mismatch",
    );
    expect(reasonOf(() => fragmentOf(text, from(null)))).toBe("no falló");
  });

  it("una zona escrita como desfase, solo si hace falta la zona", () => {
    const zone = { timezone: "+05:30" };
    expect(reasonOf(() => fragmentOf("DAY([instante])", zone))).toBe("zone");
    expect(reasonOf(() => fragmentOf("DAY([reloj])", zone))).toBe("no falló");
  });
});

describe("una fuente con tope de cifras (ADR 0266)", () => {
  const limited: SqlDialect = {
    ...dialect,
    exactNumbers: { whole: 35, decimals: 30 },
    formulas: {
      ...POSTGRES_FORMULAS,
      exact: "E({0})",
      float: "F({0})",
      fifteen: "D({0})",
      fits: "CABE({0})",
      multiply: "POR({0}, {1})",
      short_float: "CORTO({0})",
    },
  };
  const textOf = (text: string) => written(fragmentOf(text, { dialect: limited })).text;

  it("mira cada número exacto que lee o calcula, y ninguno aproximado", () => {
    expect(textOf("[precio] + [cantidad]")).toBe('CABE((CABE(f."precio") + E(f."cantidad")))');
    expect(textOf("[precio] * 2")).toBe('CABE(POR(CABE(f."precio"), ?))');
    expect(textOf("ROUND([precio], 1)")).toBe('CABE(ROUND(CABE(f."precio"), 1))');
    expect(textOf("[peso] * 2 - [peso]")).toBe('((f."peso" * F(?)) - f."peso")');
  });

  it("una suma larga se mira una vez, al final", () => {
    expect(textOf("[cantidad] + 1 - -([cantidad] + 2) + [cantidad] * 3")).toBe(
      'CABE((((E(f."cantidad") + ?) - (- (E(f."cantidad") + ?))) + CABE(POR(E(f."cantidad"), ?))))',
    );
    // What is not a sum receives it already looked at.
    expect(textOf("ABS([cantidad] + 1) + 2")).toBe('CABE((ABS(CABE((E(f."cantidad") + ?))) + ?))');
  });

  it("no escribe más `SELECT` uno dentro de otro que los que admite la fuente", () => {
    const nested = (times: number) =>
      Array.from({ length: times }).reduce<string>((one) => `ROUND(${one}, 1)`, "[precio]");
    const free: SqlDialect = {
      ...limited,
      formulas: {
        ...POSTGRES_FORMULAS,
        // The gap stays under two, and a text between quotes does not count.
        round: "(SELECT ROUND(x.v, {1}) FROM (select {0} AS v, '(SELECT (' AS t) AS x)",
      },
    };
    const dialect = { ...free, nestedSelects: 7 };
    expect(() => fragmentOf(nested(3), { dialect })).not.toThrow();
    expect(() => fragmentOf(nested(4), { dialect })).toThrow(
      expect.objectContaining({
        details: { reason: "formula_not_in_source", operation: "size" },
      }),
    );
    expect(() => fragmentOf(nested(4), { dialect: free })).not.toThrow();
  });

  it("compara un aproximado por sus 15 cifras, sin pasarlo a exacto si no hace falta", () => {
    expect(textOf("[peso] = [peso] / 3")).toContain('(CORTO(f."peso") = CORTO(');
    expect(textOf("[peso] < 0.1")).toContain("CASE WHEN ");
    // One by one: `IN` does not know how to break ties.
    expect(textOf("IN([peso], 1, 2)")).not.toContain(" IN (");
    expect(textOf("[precio] < 0.1")).toBe('(CABE(f."precio") < ?)');
  });

  it("un número escrito que no cabe no se manda", () => {
    const nines = (count: number) => "9".repeat(count);
    expect(reasonOf(() => textOf(`[precio] + ${nines(35)}`))).toBe("no falló");
    expect(reasonOf(() => textOf(`[precio] + ${nines(36)}`))).toBe("digits");
    expect(reasonOf(() => textOf(`[precio] - 0.${nines(30)}`))).toBe("no falló");
    expect(reasonOf(() => textOf(`[precio] - 0.${nines(31)}`))).toBe("digits");
  });
});

describe("una fuente que nombra un valor diciendo su tipo (ADR 0270)", () => {
  const typed: SqlDialect = {
    ...dialect,
    formulas: { ...POSTGRES_FORMULAS, once: "(SELECT {1} FROM T({0}, {3}) AS {2})" },
    valueTypes: {
      integer: "ENTERO",
      decimal: "EXACTO",
      float: "APROX",
      boolean: "LOGICO",
      text: "TEXTO",
      date: "FECHA",
      datetime: "MOMENTO",
    },
  };
  const typesIn = (text: string) =>
    [...written(fragmentOf(text, { dialect: typed })).text.matchAll(/, ([A-Z]+)\) AS (q\d+)/g)]
      .sort(([, , a = ""], [, , b = ""]) => a.localeCompare(b))
      .map(([, type]) => type);

  it("cada valor va con el suyo", () => {
    expect(typesIn('TRIM([nombre]) & "-"')).toEqual(["TEXTO"]);
    expect(typesIn("LEFT([nombre], [precio] * 2)")).toEqual(["EXACTO"]);
    expect(typesIn('PERIODSTART(DATEADD([alta], 1, "day"), "week")')).toContain("FECHA");
    expect(typesIn("[peso] / 2 / ([peso] + 1)")).not.toContain("TEXTO");
  });

  it("un aproximado se nombra ya en precisión doble", () => {
    const twice = {
      ...typed,
      formulas: { ...typed.formulas, fifteen: "F({0}, {0})" },
    } as SqlDialect;
    const { text } = written(fragmentOf("ROUND(IFEMPTY([peso], 1), 2)", { dialect: twice }));
    expect(text).toMatch(/FROM T\(CAST\(COALESCE\(.*\) AS double precision\), APROX\) AS q1/);
  });
});

describe("una fuente donde una condición no es un valor (ADR 0291)", () => {
  const flags: SqlDialect = {
    ...dialect,
    grouping: { exactText: "{x}", distinctText: "same({x})" },
    formulas: {
      ...POSTGRES_FORMULAS,
      text: "{0}",
      condition: "({0} is 1)",
      flag: "flag({0})",
      trim: "strip({0})",
    },
  };
  const sqlOf = (text: string) => written(fragmentOf(text, { dialect: flags })).text;

  it.each([
    // A column is a value; a comparison, a condition.
    ["[activa]", 'f."activa"'],
    ["ISEMPTY([alta])", 'flag((f."alta" IS NULL))'],
    ["NOT([activa])", 'flag((NOT (f."activa" is 1)))'],
    ["AND([activa], ISEMPTY([alta]))", 'flag(((f."activa" is 1) AND (f."alta" IS NULL)))'],
    ["IF([activa], [alta], [alta])", 'CASE WHEN (f."activa" is 1) THEN f."alta" ELSE f."alta" END'],
    [
      "IF([alta] = [alta], [activa], TRUE)",
      'CASE WHEN (f."alta" = f."alta") THEN f."activa" ELSE ? END',
    ],
    // Two booleans are compared as values, and an `IF` that gives one, too.
    ["[activa] = ISEMPTY([alta])", 'flag((f."activa" = flag((f."alta" IS NULL))))'],
    [
      "NOT(IF([activa], [activa], FALSE))",
      'flag((NOT (CASE WHEN (f."activa" is 1) THEN f."activa" ELSE ? END is 1)))',
    ],
    ["TRIM([nombre])", 'strip(f."nombre")'],
  ])("%s", (text, expected) => {
    expect(sqlOf(text)).toBe(expected);
  });

  it("los textos se comparan con lo que los distingue, y salen sin eso", () => {
    expect(sqlOf('[nombre] = "a"')).toBe('flag((same(f."nombre") = same(?)))');
    expect(sqlOf('IN([nombre], "a", "b")')).toBe('flag((same(f."nombre") IN (same(?), same(?))))');
    expect(sqlOf("IFEMPTY([nombre], [nombre])")).not.toContain("same");
  });

  it("una condición de la fuente que nombra sus partes no sale de un SELECT", () => {
    const text = sqlOf('CONTAINS([nombre] & "a", [nombre] & "b")');
    expect(text).toMatch(/^\(SELECT /);
    expect(text).toContain("SELECT flag((POSITION(");
    // Where a condition goes, the value is asked again.
    expect(sqlOf('IF(CONTAINS([nombre] & "a", "b"), 1, 0)')).toMatch(
      /^CASE WHEN \(\(SELECT flag\(.* is 1\) THEN/s,
    );
  });

  it("si repetir una condición hace crecer la consulta sin fin, no se manda", () => {
    const doubled = {
      ...flags,
      formulas: { ...POSTGRES_FORMULAS, ...flags.formulas, flag: "f({0}, {0})" },
    };
    const nested = (depth: number) => {
      let text = "[activa]";
      for (let i = 0; i < depth; i += 1) text = `([activa] = ${text})`;
      return reasonOf(() => fragmentOf(text, { dialect: doubled }));
    };
    expect(nested(5)).toBe("no falló");
    expect(nested(30)).toBe("size");
  });

  it("la condición de un resumen va como condición", () => {
    const { formula, options } = prepare("SUM([precio], [activa])", { dialect: flags });
    expect(formula.kind).toBe("call");
    if (formula.kind !== "call") return;
    const { value } = formulaSummarySql(formula, options);
    expect(written(value ?? []).text).toContain('CASE WHEN (f."activa" is 1) THEN');
  });
});

describe("los resúmenes", () => {
  const summary = (text: string) => {
    const { formula, options } = prepare(text);
    if (formula.kind !== "call") throw new Error("no es un resumen");
    const { value, ...rest } = formulaSummarySql(formula, options);
    return { ...rest, value: value && written(value).text };
  };

  it("la condición deja vacías las filas que no cuentan", () => {
    expect(summary("SUM([precio], [cantidad] > 2)")).toEqual({
      aggregate: "sum",
      type: "decimal",
      value: 'CASE WHEN (CAST(f."cantidad" AS numeric) > ?) THEN f."precio" END',
    });
    expect(summary("COUNTROWS()")).toEqual({
      aggregate: "count_rows",
      type: "integer",
      value: null,
    });
    expect(summary("COUNTROWS([precio] > 0)")).toEqual({
      aggregate: "count",
      type: "decimal",
      value: 'CASE WHEN (f."precio" > ?) THEN 1 END',
    });
  });

  it("los distintos de un aproximado se cuentan por sus 15 cifras", () => {
    expect(summary("COUNTUNIQUE([peso])")).toEqual({
      aggregate: "count_distinct",
      type: "decimal",
      value: 'CAST(f."peso" AS numeric)',
    });
  });
});
