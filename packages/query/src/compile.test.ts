/**
 * Building the query for the source: placeholders, values, blocks, nulls and lists in each dialect.
 * The data is made up; the time zone is test data.
 */
import type { SqlDialect } from "@mixto/connectors";
import { memoryInlineLiteral } from "@mixto/connectors/testing";
import { AppError, type DatasetParameter, isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  COMPILED_MAX_PARAMS,
  checkTemplate,
  compileQuery,
  type LiteralWriter,
  maxParamsOf,
  prepareQuery,
  typedParameters,
} from "./compile";
import type { QueryContext } from "./context";
import { parseTemplate } from "./template";
import { declare } from "./testing/declarations";
import { INLINE, NAMED, NUMBERED, POSITIONAL, TYPED } from "./testing/dialects";

const CONTEXT: QueryContext = {
  user: { email: "ana@ejemplo.test", groups: ["zeta", "ventas", "zeta"] },
  workspace: { timezone: "Asia/Tokyo", weekStart: 1 },
  now: new Date("2031-06-04T20:00:00.750Z"),
};

const DECLARATIONS: readonly DatasetParameter[] = [
  declare.text("region"),
  declare.number("minimo", { validation: { min: null, max: null, integer: true } }),
  declare.list("ids", { itemType: "number" }),
  declare.range("periodo"),
  declare.choice("estado", ["abierto", "cerrado"]),
];

function prepare(text: string, input: unknown, dialect = NUMBERED, literal?: LiteralWriter) {
  return prepareQuery({
    text,
    declarations: DECLARATIONS,
    input,
    context: CONTEXT,
    dialect,
    literal,
  });
}

const templateProblems = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (isAppError(error) && error.details.reason === "invalid_template") {
      return (error.details.problems as { problem: string }[]).map((p) => p.problem);
    }
    throw error;
  }
  return [];
};

describe("marcas de cada dialecto", () => {
  const text = "select * from t where region = {{region}} and n > {{minimo}}";
  const input = { region: "norte", minimo: 5 };

  it("numeradas", () => {
    const query = prepare(text, input);
    expect(query.sql).toBe("select * from t where region = $1 and n > $2");
    expect(query.params).toEqual([
      { name: "p1", type: "text", value: "norte" },
      { name: "p2", type: "integer", value: 5 },
    ]);
  });

  it("posicionales", () => {
    expect(prepare(text, input, POSITIONAL).sql).toBe("select * from t where region = ? and n > ?");
  });

  it("con nombre", () => {
    expect(prepare(text, input, NAMED).sql).toBe("select * from t where region = @p1 and n > @p2");
  });

  it("escritas en el texto con la función del conector", () => {
    const query = prepare(text, { region: "O'Brien \\", minimo: -5 }, INLINE, memoryInlineLiteral);
    expect(query.sql).toBe("select * from t where region = 'O\\'Brien \\\\' and n > -5");
    expect(query.params).toEqual([]);
  });

  it("una fuente sin parámetros necesita su función de escape", () => {
    expect(() => prepare(text, input, INLINE)).toThrow(AppError);
  });

  it("lo que escribe el conector se revisa", () => {
    for (const bad of ["", "'a\u0000'", "'\ud800'"]) {
      expect(() => prepare(text, input, INLINE, () => bad)).toThrow(
        "The connector wrote a value that cannot go in the query",
      );
    }
  });
});

describe("bloques opcionales", () => {
  const text =
    "select * from t where 1 = 1 [[and region = {{region}}]] [[and estado = {{estado}}]]";

  it("entra solo si todos sus parámetros tienen valor", () => {
    expect(prepare(text, { region: "sur" }).sql).toBe(
      "select * from t where 1 = 1 and region = $1 ",
    );
    expect(prepare(text, { estado: "abierto" }).sql).toBe(
      "select * from t where 1 = 1  and estado = $1",
    );
    expect(prepare(text, {}).sql).toBe("select * from t where 1 = 1  ");
  });

  it("un bloque con dos parámetros necesita los dos", () => {
    const two = "select 1 [[ where a = {{region}} and b = {{estado}} ]]";
    expect(prepare(two, { region: "sur" }).sql).toBe("select 1 ");
    expect(prepare(two, { region: "sur", estado: "cerrado" }).params).toHaveLength(2);
  });

  it("un rango entra con sus dos fechas", () => {
    const range = "select 1 [[ where d between {{periodo.from}} and {{periodo.to}} ]]";
    const query = prepare(range, {
      periodo: { kind: "fixed", from: "2031-06-01", to: "2031-06-30" },
    });
    expect(query.sql).toBe("select 1  where d between $1 and $2 ");
    expect(query.params).toEqual([
      { name: "p1", type: "date", value: "2031-06-01" },
      { name: "p2", type: "date", value: "2031-06-30" },
    ]);
  });
});

describe("qué parámetros llegan a la fuente", () => {
  const june = { periodo: { kind: "fixed", from: "2031-06-01", to: "2031-06-30" } };
  const applied = (text: string, input: unknown) => [...prepare(text, input).applied].sort();

  it("el que se nombra fuera de un bloque entra, aunque no tenga valor", () => {
    expect(applied("select {{region}} where d >= {{periodo.from}}", june)).toEqual([
      "periodo",
      "region",
    ]);
  });

  it("uno declarado que la consulta no nombra no entra, ni nombrado en un comentario", () => {
    expect(
      applied("select 1 -- where d between {{periodo.from}} and {{periodo.to}}", june),
    ).toEqual([]);
  });

  it("un bloque que queda fuera por otro parámetro vacío deja fuera también al rango", () => {
    const text =
      "select 1 [[ where d between {{periodo.from}} and {{periodo.to}} and r = {{region}} ]]";
    expect(applied(text, june)).toEqual([]);
    expect(applied(text, { ...june, region: "sur" })).toEqual(["periodo", "region"]);
  });
});

describe("valores sin valor, listas y contexto", () => {
  it("fuera de un bloque, un parámetro sin valor va como nulo de su tipo", () => {
    const query = prepare(
      "select {{region}}, {{minimo}}, {{ids}}, {{periodo.from}}, {{estado}}",
      {},
    );
    expect(query.sql).toBe("select $1, $2, $3, $4, $5");
    expect(query.params).toEqual([
      { name: "p1", type: "text", value: null },
      { name: "p2", type: "integer", value: null },
      { name: "p3", type: "decimal", value: null },
      { name: "p4", type: "date", value: null },
      { name: "p5", type: "text", value: null },
    ]);
  });

  it("una lista va como varios valores separados por comas", () => {
    const query = prepare("select * from t where id in ({{ids}})", { ids: [3, "4.50", 3] });
    expect(query.sql).toBe("select * from t where id in ($1, $2, $3)");
    expect(query.params.map((param) => param.value)).toEqual(["3", "4.5", "3"]);
  });

  it("las variables de contexto las pone el servidor", () => {
    const query = prepare(
      "select {{user.email}}, {{workspace.timezone}}, {{now}} where g in ({{user.groups}})",
      {},
    );
    expect(query.sql).toBe("select $1, $2, $3 where g in ($4, $5)");
    expect(query.params).toEqual([
      { name: "p1", type: "text", value: "ana@ejemplo.test" },
      { name: "p2", type: "text", value: "Asia/Tokyo" },
      { name: "p3", type: "datetime", value: "2031-06-04T20:00:00Z" },
      { name: "p4", type: "text", value: "ventas" },
      { name: "p5", type: "text", value: "zeta" },
    ]);
    expect(query.context).toEqual({
      now: ["2031-06-04T20:00:00Z"],
      "user.email": ["ana@ejemplo.test"],
      "user.groups": ["ventas", "zeta"],
      "workspace.timezone": ["Asia/Tokyo"],
    });
  });

  it("sin grupos, la lista de grupos es un nulo de texto", () => {
    const query = prepareQuery({
      text: "select 1 where g in ({{user.groups}})",
      declarations: [],
      input: {},
      context: { ...CONTEXT, user: { ...CONTEXT.user, groups: [] } },
      dialect: NUMBERED,
    });
    expect(query.params).toEqual([{ name: "p1", type: "text", value: null }]);
  });

  it("las fechas relativas usan el día de hoy en la zona del espacio", () => {
    const query = prepare("select {{periodo.from}}, {{periodo.to}}", {
      periodo: { kind: "relative", preset: "today", days: null, previous: false },
    });
    // 20:00 UTC on the 4th is the 5th in the test zone.
    expect(query.params.map((param) => param.value)).toEqual(["2031-06-05", "2031-06-05"]);
  });

  it("tiene un tope de valores", () => {
    const declarations = [declare.list("ids")];
    const references = Array.from({ length: 101 }, () => "{{ids}}").join(", ");
    try {
      prepareQuery({
        text: `select ${references}`,
        declarations,
        input: { ids: Array.from({ length: 100 }, (_, index) => `v${index}`) },
        context: CONTEXT,
        dialect: NUMBERED,
      });
      expect.unreachable();
    } catch (error) {
      expect(isAppError(error) && error.details).toEqual({
        reason: "too_many_values",
        max: COMPILED_MAX_PARAMS,
      });
    }
  });
});

describe("cuántos valores admite la fuente (ADR 0287)", () => {
  const withValues = (count: number, dialect: SqlDialect) =>
    prepareQuery({
      text: `select ${Array.from({ length: count }, () => "{{user.email}}").join(", ")}`,
      declarations: [],
      input: {},
      context: CONTEXT,
      dialect,
    });
  const detailsOf = (count: number, dialect: SqlDialect) => {
    try {
      withValues(count, dialect);
      return null;
    } catch (error) {
      return isAppError(error) ? error.details : error;
    }
  };

  it("vale el que declara, y se avisa con el primero que no cabe", () => {
    const small = { ...NUMBERED, maxParameters: 3 };
    expect(withValues(3, small).params).toHaveLength(3);
    expect(detailsOf(4, small)).toEqual({ reason: "too_many_values", max: 3 });
  });

  it("una fuente que admite más que el motor se queda con el tope del motor", () => {
    expect(maxParamsOf({ ...NUMBERED, maxParameters: 65_535 })).toBe(COMPILED_MAX_PARAMS);
    expect(maxParamsOf(NUMBERED)).toBe(COMPILED_MAX_PARAMS);
  });
});

describe("el texto contra lo declarado", () => {
  it("rechaza parámetros no declarados y rangos mal usados", () => {
    expect(templateProblems(() => prepare("select {{otro}}", {}))).toEqual(["unknown_parameter"]);
    expect(templateProblems(() => prepare("select {{periodo}}", {}))).toEqual(["range_needs_part"]);
    expect(templateProblems(() => prepare("select {{region.from}}", {}))).toEqual([
      "part_not_allowed",
    ]);
  });

  it("un parámetro declarado que no se usa no es un error", () => {
    const parsed = parseTemplate("select 1", NUMBERED);
    expect(() => checkTemplate(parsed, DECLARATIONS)).not.toThrow();
  });

  it("revisa el texto antes que los valores", () => {
    expect(templateProblems(() => prepare("select {{otro}}", { region: 1 }))).toEqual([
      "unknown_parameter",
    ]);
  });

  it("compileQuery revisa el texto aunque lo llamen solo", () => {
    const parsed = parseTemplate("select {{otro}}", NUMBERED);
    expect(
      templateProblems(() =>
        compileQuery({
          template: parsed,
          declarations: [],
          values: new Map(),
          context: CONTEXT,
          dialect: NUMBERED,
        }),
      ),
    ).toEqual(["unknown_parameter"]);
  });
});

describe("la forma estable", () => {
  it("los mismos valores dan la misma huella", () => {
    const text = "select {{region}} [[ and {{ids}} ]]";
    const first = prepare(text, { region: "x", ids: [1, 2] });
    const second = prepare(text, { ids: ["1.0", 2], region: "x" });
    expect(JSON.stringify(first.normalized)).toBe(JSON.stringify(second.normalized));
  });
});

describe("la marca con su tipo", () => {
  const typed = (text: string, input: unknown, declarations = DECLARATIONS) =>
    prepareQuery({ text, declarations, input, context: CONTEXT, dialect: TYPED });

  it("cada parámetro que no es texto va con el nombre de su tipo en la fuente", () => {
    const query = typed("select * from t where region = {{region}} and n > {{minimo}}", {
      region: "norte",
      minimo: 5,
    });
    // Text goes with the bare placeholder: that way it can still be compared with a column of
    // another type.
    expect(query.sql).toBe("select * from t where region = $1 and n > CAST($2 AS bigint)");
    expect(query.params).toEqual([
      { name: "p1", type: "text", value: "norte" },
      { name: "p2", type: "integer", value: 5 },
    ]);
  });

  it("dos parámetros sin columna al lado se comparan con su tipo", () => {
    const declarations = [declare.number("a"), declare.number("b")];
    const query = typed("select * from t where {{a}} < {{b}}", { a: 9, b: 10 }, declarations);
    // A number that was not declared integer travels as decimal.
    expect(query.sql).toBe("select * from t where CAST($1 AS numeric) < CAST($2 AS numeric)");
    expect(query.params.map((param) => [param.type, param.value])).toEqual([
      ["decimal", "9"],
      ["decimal", "10"],
    ]);
  });

  it("cada tipo declarado lleva el suyo", () => {
    const declarations = [
      declare.number("entero", { validation: { min: null, max: null, integer: true } }),
      declare.number("decimal"),
      declare.boolean("activo"),
      declare.date("dia"),
      declare.range("periodo"),
      declare.choice("estado", ["abierto", "cerrado"]),
    ];
    const query = typed(
      "select {{entero}}, {{decimal}}, {{activo}}, {{dia}}, {{periodo.from}}, {{periodo.to}}, {{estado}}",
      {
        entero: 7,
        decimal: 7.5,
        activo: true,
        dia: "2031-03-04",
        periodo: { kind: "fixed", from: "2031-01-01", to: "2031-01-31" },
        estado: "abierto",
      },
      declarations,
    );
    expect(query.sql).toBe(
      "select CAST($1 AS bigint), CAST($2 AS numeric), CAST($3 AS boolean), CAST($4 AS date), CAST($5 AS date), CAST($6 AS date), $7",
    );
  });

  it("un parámetro sin valor va como nulo de su tipo, con su tipo", () => {
    const query = typed("select {{region}}, {{minimo}}, {{ids}}, {{periodo.from}}, {{estado}}", {});
    // The null of a list goes without type, like the list.
    expect(query.sql).toBe("select $1, CAST($2 AS bigint), $3, CAST($4 AS date), $5");
    expect(query.params.every((param) => param.value === null)).toBe(true);
  });

  it("una lista va sin tipo: la columna que tiene al lado se lo da", () => {
    // Decision of the team (2026-11-20). With a type, a list of numbers would travel as decimal:
    // the declaration of a list has no "integer". Against an integer column the database would not
    // use its index, and against a text one it would fail.
    const numbers = typed("select * from t where id in ({{ids}})", { ids: [3, "4.50"] });
    expect(numbers.sql).toBe("select * from t where id in ($1, $2)");
    // The values keep travelling apart, with their common type: what changes is the placeholder.
    expect(numbers.params).toEqual([
      { name: "p1", type: "decimal", value: "3" },
      { name: "p2", type: "decimal", value: "4.5" },
    ]);
    const texts = prepareQuery({
      text: "select * from t where region in ({{regiones}}) and n > {{minimo}}",
      declarations: [...DECLARATIONS, declare.list("regiones")],
      input: { regiones: ["norte", "sur"], minimo: 5 },
      context: CONTEXT,
      dialect: TYPED,
    });
    // The lone number does carry its type, and is numbered after the list.
    expect(texts.sql).toBe("select * from t where region in ($1, $2) and n > CAST($3 AS bigint)");
  });

  it("una lista dentro de un bloque opcional tampoco lleva tipo", () => {
    const text = "select * from t where 1 = 1 [[and id in ({{ids}})]] [[and n > {{minimo}}]]";
    expect(typed(text, { ids: [1, 2], minimo: 5 }).sql).toBe(
      "select * from t where 1 = 1 and id in ($1, $2) and n > CAST($3 AS bigint)",
    );
  });

  it("`{{now}}` es un instante, y los textos del contexto van sin tipo", () => {
    const query = typed("select {{user.email}}, {{now}} where g in ({{user.groups}})", {});
    expect(query.sql).toBe("select $1, CAST($2 AS timestamptz) where g in ($3, $4)");
  });

  it("los valores siguen viajando aparte: el texto no trae ninguno", () => {
    const query = typed("select * from t where n > {{minimo}} and region = {{region}}", {
      region: "x'; drop table t; --",
      minimo: 5,
    });
    expect(query.sql).not.toContain("drop");
    expect(query.sql).not.toContain("5");
    expect(query.skeleton).toBe(query.sql);
  });

  it("un bloque que no entra no deja su marca", () => {
    const text = "select * from t where 1 = 1 [[and n > {{minimo}}]]";
    expect(typed(text, {}).sql).toBe("select * from t where 1 = 1 ");
    expect(typed(text, { minimo: 5 }).sql).toBe(
      "select * from t where 1 = 1 and n > CAST($1 AS bigint)",
    );
  });

  it("dice qué parámetros viajan con su tipo, para avisarlo si la fuente rechaza la consulta", () => {
    const text =
      "select * from t where region = {{region}} and n > {{minimo}} and id in ({{ids}}) and d >= {{periodo.from}} and d <= {{periodo.to}}";
    const input = {
      region: "norte",
      minimo: 5,
      ids: [1, 2],
      periodo: { kind: "fixed", from: "2031-01-01", to: "2031-01-31" },
    };
    // The list is not there: it goes without type.
    expect(typedParameters(typed(text, input), DECLARATIONS, TYPED)).toEqual([
      { parameter: "minimo", type: "integer" },
      { parameter: "periodo", type: "date" },
    ]);
    // Where the source does not declare the name of its types, none travels with a type.
    expect(typedParameters(prepare(text, input), DECLARATIONS, NUMBERED)).toEqual([]);
    // Only those the query uses: one declared and unused does not count.
    const short = typed("select * from t where region = {{region}}", input);
    expect(typedParameters(short, DECLARATIONS, TYPED)).toEqual([]);
    // Without a value outside a block it travels just the same, as a null of its type.
    const empty = typed("select * from t where n > {{minimo}}", {});
    expect(typedParameters(empty, DECLARATIONS, TYPED)).toEqual([
      { parameter: "minimo", type: "integer" },
    ]);
  });

  it("el parámetro de un bloque que no entró no viajó: no se nombra", () => {
    const text = "select * from t where 1 = 1 [[and n > {{minimo}}]] [[and d >= {{periodo.from}}]]";
    const periodo = { kind: "fixed", from: "2031-01-01", to: "2031-01-31" };
    expect(typedParameters(typed(text, {}), DECLARATIONS, TYPED)).toEqual([]);
    expect(typedParameters(typed(text, { periodo }), DECLARATIONS, TYPED)).toEqual([
      { parameter: "periodo", type: "date" },
    ]);
    // A block with two parameters needs both: with only one none gets in.
    const both = "select * from t [[where n > {{minimo}} and d >= {{periodo.from}}]]";
    expect(typedParameters(typed(both, { minimo: 5 }), DECLARATIONS, TYPED)).toEqual([]);
    expect(typedParameters(typed(both, { minimo: 5, periodo }), DECLARATIONS, TYPED)).toEqual([
      { parameter: "minimo", type: "integer" },
      { parameter: "periodo", type: "date" },
    ]);
    // Used twice, it is named once.
    const twice = "select * from t where n > {{minimo}} or m > {{minimo}}";
    expect(typedParameters(typed(twice, { minimo: 5 }), DECLARATIONS, TYPED)).toEqual([
      { parameter: "minimo", type: "integer" },
    ]);
  });

  it("sin la declaración, o en una fuente sin parámetros, nada cambia", () => {
    const text = "select * from t where n > {{minimo}}";
    expect(prepare(text, { minimo: 5 }).sql).toBe("select * from t where n > $1");
    expect(prepare(text, { minimo: 5 }, POSITIONAL).sql).toBe("select * from t where n > ?");
    expect(prepare(text, { minimo: 5 }, INLINE, memoryInlineLiteral).sql).toBe(
      "select * from t where n > 5",
    );
  });
});
