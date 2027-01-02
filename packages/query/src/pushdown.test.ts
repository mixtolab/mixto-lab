/**
 * The query that wraps a dataset's (ADR 0226). What it gives against a real source is tested in the
 * app (`query-pushdown.test.ts`); here, what is removed from the author's query and what is never
 * written in the text.
 */
import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  asksForOrder,
  asSubquery,
  compilePushdown,
  nestedSelectsIn,
  type PushdownQuery,
  rowPrefilter,
  withoutOrder,
  withoutSeparator,
} from "./pushdown";
import { NUMBERED, POSITIONAL } from "./testing/dialects";

const GROUPING = { exactText: "exact({x})" };
const DIALECT = { ...NUMBERED, grouping: GROUPING };

const byZone = (extra: Partial<PushdownQuery> = {}): PushdownQuery => ({
  filters: [],
  select: {
    kind: "groups",
    keys: [{ name: "zona", type: "text" }],
    measures: [{ agg: "sum", column: { name: "monto", type: "decimal" } }],
  },
  keepOrder: false,
  ...extra,
});

describe("cuántas consultas van una dentro de otra", () => {
  it.each([
    ["select 1", 0],
    ["select * from (select 1) a, (select 2) b", 1],
    ["select (select max(x) from ((select 1 as x)) t) from t", 2],
    ["select * from (values (1), (2)) v", 1],
    ["with a as (select * from (select 1) b) select * from a", 2],
    ["select '(select (select', concat('a', (b)) -- (select\nfrom t", 0],
  ])("%s", (sql, depth) => {
    expect(nestedSelectsIn(sql, DIALECT)).toBe(depth);
  });

  it("si la consulta entera pasa lo que admite la fuente, no se manda", () => {
    const deep = { sql: "select * from (select * from t) x", params: [] };
    const { sql } = compilePushdown(byZone(), deep, DIALECT, null);
    const depth = nestedSelectsIn(sql, DIALECT);
    const write = (nestedSelects: number) => () =>
      compilePushdown(byZone(), deep, { ...DIALECT, nestedSelects }, null);
    expect(write(depth)).not.toThrow();
    expect(write(depth - 1)).toThrow(
      expect.objectContaining({ details: expect.objectContaining({ cause: "too_nested" }) }),
    );
  });
});

describe("si la consulta pide un orden para sus filas", () => {
  it.each([
    "select * from t order by a",
    "select * from t ORDER\n  BY a desc",
    "select * from t order by a limit 3",
    "with x as (select * from t order by a) select * from x",
    "select * from (select * from t order by a) as d",
    "(select * from t order by a)",
    "((select * from t order by a))",
    "select * from t where a in (select a from u order by b limit 3)",
    "select lower(a) from t order by 1",
    "select * from t /*! order by a */",
  ])("lo pide: %s", (sql) => {
    expect(asksForOrder(sql, NUMBERED)).toBe(true);
  });

  it.each([
    "select * from t",
    "select 'order by' as texto from t",
    'select "order" from t',
    "select * from t -- order by a",
    "select row_number() over (order by a) from t",
    "select row_number() over (partition by b order by a) from t",
    "select sum(a) over w from t window w as (order by a)",
    "select group_concat(distinct a order by b) from t",
    "select * from t group by a",
  ])("no lo pide: %s", (sql) => {
    expect(asksForOrder(sql, NUMBERED)).toBe(false);
  });

  it("una fuente que no lo sigue no entrega lo que depende de él", () => {
    const losing = { ...DIALECT, grouping: { ...GROUPING, losesQueryOrder: true } };
    const ordered = { sql: "select * from t order by fecha", params: [] };
    const plain = { sql: "select * from t", params: [] };
    const cause = (source: typeof plain, keepOrder: boolean, dialect = losing) => {
      try {
        compilePushdown(byZone({ keepOrder }), source, dialect, null);
        return null;
      } catch (error) {
        return isAppError(error) ? error.details.cause : error;
      }
    };
    expect(cause(ordered, true)).toBe("query_order_not_kept");
    expect(cause(ordered, false)).toBeNull();
    expect(cause(plain, true)).toBeNull();
    expect(
      cause(ordered, true, { ...DIALECT, grouping: GROUPING as typeof losing.grouping }),
    ).toBeNull();
  });
});

describe("el orden de la consulta del autor", () => {
  it.each([
    ["select * from t order by a", "select * from t "],
    ["select * from t ORDER\n  BY a desc, b -- al final", "select * from t "],
    [
      "with x as (select * from t order by a limit 3) select * from x order by b",
      "with x as (select * from t order by a limit 3) select * from x ",
    ],
    ["select a from t union select a from u order by 1", "select a from t union select a from u "],
  ])("se quita cuando no decide qué filas salen: %s", (sql, expected) => {
    expect(withoutOrder(sql, NUMBERED)).toBe(expected);
  });

  it.each([
    "select * from t",
    "select * from t order by a limit 10",
    "select * from t order by a offset 5",
    "select * from t order by a fetch first 3 rows only",
    "select top 3 * from t order by a",
    "select distinct on (a) * from t order by a, b",
    "select * from (select * from t order by a) as d",
    "select 'order by' as texto from t",
    'select "order" from t',
    "select row_number() over (order by a) from t",
    "select * from t -- order by a",
    "select * from t order by a = $1",
    // A function in the order can multiply the rows.
    "select * from t order by unnest(array[1, 2]), a",
    "select * from t order by lower(a)",
  ])("se deja: %s", (sql) => {
    expect(withoutOrder(sql, NUMBERED)).toBe(sql);
  });

  it("con marcas de signo de pregunta, un parámetro en el orden tampoco se quita", () => {
    const sql = "select * from t order by a = ?";
    expect(withoutOrder(sql, POSITIONAL)).toBe(sql);
  });

  it("solo se quita cuando la respuesta no depende del orden de llegada", () => {
    const source = { sql: "select * from t order by fecha", params: [] };
    expect(compilePushdown(byZone(), source, DIALECT, null).sql).not.toContain("order by fecha");
    expect(compilePushdown(byZone({ keepOrder: true }), source, DIALECT, null).sql).toContain(
      "order by fecha",
    );
  });
});

describe("el punto y coma final", () => {
  it.each([
    ["select 1;", "select 1"],
    ["select 1 ; -- listo\n", "select 1"],
    ["select 1;;  /* dos */ ", "select 1"],
    ["select ';' as a", "select ';' as a"],
    ["select 1 -- sin punto y coma", "select 1 -- sin punto y coma"],
  ])("sale de %j", (sql, expected) => {
    expect(withoutSeparator(sql, NUMBERED).trimEnd()).toBe(expected);
  });
});

describe("lo que se escribe", () => {
  const cause = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      if (isAppError(error)) return error.details.cause ?? error.details.problem;
      throw error;
    }
    return "ok";
  };
  const source = { sql: "select * from t", params: [] };

  it("un dialecto que no declara cómo agrupar no agrupa", () => {
    expect(cause(() => compilePushdown(byZone(), source, NUMBERED, null))).toBe(
      "source_cannot_group",
    );
  });

  it("los nombres van citados y los valores van aparte", () => {
    const odd = 'a" from x; --';
    const value = "'; drop table t; --";
    const out = compilePushdown(
      byZone({
        filters: [
          {
            kind: "compare",
            column: { name: odd, type: "text" },
            op: "=",
            to: { type: "text", value },
          },
        ],
      }),
      source,
      DIALECT,
      null,
    );
    expect(out.sql).toContain('d."a"" from x; --"');
    expect(out.sql).not.toContain("drop table");
    expect(out.params.map((param) => param.value)).toEqual([value]);
  });

  describe("las comparaciones van tal cual, para que la fuente use su índice", () => {
    const day = { type: "date" as const, value: "2026-01-05" };
    const where = (...filters: PushdownQuery["filters"]) => {
      const { sql } = compilePushdown(byZone({ filters }), source, DIALECT, null);
      return sql.slice(sql.indexOf("WHERE "), sql.indexOf("\n) AS p"));
    };
    const dia = { name: "dia", type: "date" as const };
    const first = "CAST('0001-01-01' AS date)";
    const last = "CAST('9999-12-31' AS date)";

    it("una fecha se compara sin envolverla, y fuera de sus límites no pasa", () => {
      const compare = (op: "=" | "<" | ">=") =>
        where({ kind: "compare", column: dia, op, to: day });
      expect(compare(">=")).toBe(`WHERE (d."dia" >= $1 AND d."dia" <= ${last})`);
      expect(compare("<")).toBe(`WHERE (d."dia" < $1 AND d."dia" >= ${first})`);
      expect(compare("=")).toBe('WHERE (d."dia" = $1)');
      expect(where({ kind: "in", column: dia, values: [day, day] })).toBe(
        'WHERE (d."dia" IN ($1, $2))',
      );
    });

    it("dentro de un `not`, un nulo es falso y no nulo", () => {
      const of = { kind: "compare" as const, column: dia, op: "=" as const, to: day };
      expect(where({ kind: "not", of: { kind: "any", of: [of] } })).toBe(
        'WHERE NOT (CASE WHEN d."dia" = $1 THEN 1 ELSE 0 END = 1)',
      );
    });

    it("una columna que ya viene como la entrega el conector se nombra y nada más", () => {
      const clean = { ...dia, clean: true as const };
      expect(where({ kind: "compare", column: clean, op: "<", to: day })).toBe(
        'WHERE ((d."dia") < $1)',
      );
    });
  });

  it("los permisos van en el `where` de adentro, antes de agrupar", () => {
    const out = compilePushdown(byZone(), source, DIALECT, {
      rows: {
        kind: "filtered",
        filters: [{ column: "zona", type: "text", values: ["norte"] }],
      },
      masked: ["monto"],
      hidden: ["secreto"],
    } as never);
    expect(out.sql.indexOf("WHERE")).toBeLessThan(out.sql.indexOf("GROUP BY"));
    expect(out.sql).not.toContain('"monto"');
    expect(out.params.map((param) => param.value)).toEqual(["norte"]);
  });

  it("el resto con varias claves excluye por cada combinación de vacías, con un solo join", () => {
    const column = { name: "zona", type: "text" as const };
    const other = { name: "canal", type: "text" as const };
    const text = (v: string | null) => ({ type: "text" as const, value: v });
    const out = compilePushdown(
      byZone({
        exclude: {
          keys: [column, other],
          values: [
            [text("a"), text("b")],
            [text("c"), text(null)],
            [text(null), text(null)],
            [text("d"), text("e")],
          ],
        },
      }),
      source,
      DIALECT,
      null,
    );
    expect(out.sql.match(/LEFT JOIN/g)).toHaveLength(2);
    expect(out.sql).toContain("q0.c0 IS NULL AND q1.c0 IS NULL");
    // A subquery that looks at the outer row gives bad figures in MariaDB (ADR 0267).
    expect(out.sql).not.toContain("EXISTS");
    expect(out.sql).not.toContain(" OR ");
    expect(out.params.map((param) => param.value)).toEqual(["a", "b", "d", "e", "c"]);
  });

  it("el resto de una clave que no se compara tal cual va con un join, y lee la columna una vez", () => {
    const zona = { name: "zona", type: "text" as const };
    const out = compilePushdown(
      byZone({
        exclude: {
          keys: [zona],
          values: ["a", "b", null].map((value) => [{ type: "text" as const, value }]),
        },
      }),
      source,
      { ...DIALECT, grouping: { ...GROUPING, distinctText: "same({x})" } },
      null,
    );
    const joins = out.sql.split("\n").filter((line) => line.startsWith("LEFT JOIN"));
    expect(joins).toHaveLength(1);
    expect(joins[0]?.match(/"zona"/g)).toHaveLength(1);
    expect(out.sql).toContain("q0.c0 IS NULL AND NOT (");
    expect(out.params.map((param) => param.value)).toEqual(["a", "b"]);
  });

  it.each([1, 2])("con marcas `?`, los valores van en el orden del texto (%i claves)", (count) => {
    const text = (value: string) => ({ type: "text" as const, value });
    const names = ["zona", "canal"].slice(0, count);
    const out = compilePushdown(
      byZone({
        filters: [
          { kind: "compare", column: { name: "pais", type: "text" }, op: "=", to: text("pais") },
        ],
        exclude: {
          keys: names.map((name) => ({ name, type: "text" as const })),
          values: [names.map(text)],
        },
      }),
      { sql: "select * from ventas where a = ?", params: [{ name: "a", ...text("a") }] },
      { ...DIALECT, parameters: { style: "positional" } },
      {
        rows: {
          kind: "filtered",
          filters: [{ column: "politica", type: "text", values: ["politica"] }],
        },
        masked: [],
        hidden: [],
      } as never,
    );
    expect(out.sql.match(/\?/g)).toHaveLength(out.params.length);
    const expected =
      count === 1 ? ["a", "politica", "pais", "zona"] : ["a", "zona", "canal", "politica", "pais"];
    expect(out.params.map((param) => param.value)).toEqual(expected);
    const outer = out.sql.slice(out.sql.indexOf(") AS d"));
    const places = expected.slice(1).map((name) => outer.indexOf(`"${name}"`));
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it("sin ningún permiso de fila no queda ninguna", () => {
    const out = compilePushdown(byZone(), source, DIALECT, {
      rows: { kind: "none" },
      masked: [],
      hidden: [],
    } as never);
    expect(out.sql).toContain("1 = 0");
  });

  it("una columna oculta no se puede nombrar", () => {
    expect(
      cause(() =>
        compilePushdown(byZone(), source, DIALECT, {
          rows: { kind: "all" },
          masked: [],
          hidden: ["zona"],
        } as never),
      ),
    ).toBe("unknown_field");
  });
});

describe("cuántos valores admite la fuente (ADR 0287)", () => {
  it("cuenta los de la consulta del autor y los que pone el motor", () => {
    const asked = {
      sql: "select * from t where a = $1",
      params: [{ name: "p1", type: "integer" as const, value: 1 }],
    };
    const zones = (count: number) =>
      byZone({
        filters: [
          {
            kind: "in",
            column: { name: "zona", type: "text" },
            values: Array.from({ length: count }, (_, at) => ({ type: "text", value: `z${at}` })),
          },
        ],
      });
    const small = { ...DIALECT, maxParameters: 3 };
    expect(compilePushdown(zones(2), asked, small, null).params).toHaveLength(3);
    try {
      compilePushdown(zones(3), asked, small, null);
      expect.unreachable();
    } catch (error) {
      expect(isAppError(error) && error.details).toEqual({ reason: "too_many_values", max: 3 });
    }
  });
});

describe("las políticas de fila en la primera lectura", () => {
  const source = { sql: "select * from t order by a; -- fin", params: [] };
  const access = (filters: unknown) => ({
    rows: { kind: "filtered", filters },
    masked: [],
    hidden: [],
  });
  const zona = { column: "zona", type: "text", values: ["norte"] };
  const columns = [
    { name: "a", type: "integer" as const, nullable: true },
    { name: "zona", type: "text" as const, nullable: true },
  ];

  it("filtra la consulta entera, con su orden, y los valores van aparte", () => {
    const prefilter = rowPrefilter(source, DIALECT, access([zona]) as never);
    expect(prefilter?.probe.sql).toContain("select * from t order by a\n) AS d\nWHERE 1 = 0");
    const narrowed = prefilter?.narrow(columns);
    expect(narrowed?.sql).toContain("order by a\n) AS d\nWHERE");
    expect(narrowed?.sql).not.toContain("norte");
    expect(narrowed?.params.map((param) => param.value)).toEqual(["norte"]);
  });

  it.each([
    ["falta", [columns[0]]],
    ["está repetida", [...columns, columns[1]]],
    ["no es del tipo de la política", [{ name: "zona", type: "integer", nullable: true }]],
  ])("si la columna %s, no se filtra: lo explica la puerta", (_case, given) => {
    const prefilter = rowPrefilter(source, DIALECT, access([zona]) as never);
    expect(prefilter?.narrow(given as never)).toBeNull();
  });

  it("donde filtrar pierde el orden que pide la consulta, filtra la puerta", () => {
    const losing = {
      ...DIALECT,
      grouping: { ...GROUPING, losesQueryOrder: true, filteringLosesOrder: true },
    };
    expect(rowPrefilter(source, losing, access([zona]) as never)).toBeNull();
    const unordered = { ...source, sql: "select * from t" };
    expect(rowPrefilter(unordered, losing, access([zona]) as never)).not.toBeNull();
    // Losing the order on numbering the rows is not losing it on filtering.
    const numbering = { ...DIALECT, grouping: { ...GROUPING, losesQueryOrder: true } };
    expect(rowPrefilter(source, numbering, access([zona]) as never)).not.toBeNull();
  });

  it("si los valores de la política no caben en la fuente, filtra la puerta (ADR 0287)", () => {
    const small = { ...DIALECT, maxParameters: 3 };
    const many = (count: number) => ({
      ...zona,
      values: Array.from({ length: count }, (_, at) => `zona ${at}`),
    });
    const asked = { ...source, params: [{ name: "p1", type: "integer" as const, value: 1 }] };
    expect(rowPrefilter(asked, small, access([many(2)]) as never)).not.toBeNull();
    expect(rowPrefilter(asked, small, access([many(3)]) as never)).toBeNull();
  });

  it("no hay nada que escribir sin filtros o sin saber agrupar", () => {
    expect(rowPrefilter(source, NUMBERED, access([zona]) as never)).toBeNull();
    for (const kind of ["all", "none"]) {
      const whole = { rows: { kind }, masked: [], hidden: [] };
      expect(rowPrefilter(source, DIALECT, whole as never)).toBeNull();
    }
  });
});

describe("una fuente que no acepta cualquier consulta dentro de otra (ADR 0288)", () => {
  const TSQL = {
    ...NUMBERED,
    grouping: { ...GROUPING, plainSubqueries: true, distinctText: "same({x})" } as const,
  };
  const wrap = (sql: string, keepOrder = true) => asSubquery(sql, TSQL, keepOrder);

  it.each([
    ["select 1 as a", "", "select 1 as a", ""],
    [
      "with a as (select 1 as x), b (y) as (select x from a) select * from b",
      "with a as (select 1 as x), b (y) as (select x from a) ",
      "select * from b",
      "",
    ],
    [
      "with a as (select 1 as x) (select x from a)",
      "with a as (select 1 as x) ",
      "(select x from a)",
      "",
    ],
    ["select a from t option (recompile);", "", "select a from t ", "\noption (recompile)"],
    ["select 'option (', a from t -- option (x)", "", "select 'option (', a from t ", ""],
  ])("sube el `with` y baja el `option`: %s", (sql, head, body, tail) => {
    const found = wrap(sql);
    expect([found.head, found.body.replace(/--.*/, ""), found.tail]).toEqual([head, body, tail]);
  });

  it.each([
    ["select a from t order by a", true],
    ["select top_a from t order by top_a", true],
    ["select top 3 a from t union select b from u order by 1", true],
    ["select a, row_number() over (order by a) as n from t order by offset_a", true],
    ["select top 3 a from t order by a", false],
    ["select a from t order by a offset 5 rows", false],
    ["select a from t order by a offset 0 rows fetch next 3 rows only", false],
    ["select a from (select top 1 a from t order by a) as d", false],
    ["select row_number() over (order by a) as n from t", false],
  ])("un orden que no corta filas lleva su `offset`: %s", (sql, added) => {
    expect(wrap(sql).body).toBe(added ? `${sql}\nOFFSET 0 ROWS` : sql);
  });

  it("sin orden que respetar, lo quita, y si no puede le pone el corte", () => {
    expect(wrap("select a from t order by a", false).body).toBe("select a from t ");
    expect(wrap("select a from t order by abs(a)", false).body).toContain("OFFSET 0 ROWS");
  });

  it("envolver dos veces deja un solo `with` arriba y un solo `option` al final", () => {
    const source = {
      sql: "with a as (select 1 as zona) select * from a order by zona option (maxdop 1)",
      params: [],
    };
    const access = {
      rows: { kind: "filtered", filters: [{ column: "zona", type: "text", values: ["x"] }] },
      masked: [],
      hidden: [],
    } as never;
    const narrowed = rowPrefilter(source, TSQL, access)?.narrow([{ name: "zona", type: "text" }]);
    if (narrowed == null) throw new Error("not narrowed");
    const { sql } = compilePushdown(
      byZone({ top: 3, order: [{ output: "key", index: 0, direction: "asc" }] }),
      narrowed,
      TSQL,
      access,
    );
    expect(sql).toMatch(/^with a as \(select 1 as zona\) SELECT/);
    expect(sql).toMatch(/\noption \(maxdop 1\)$/);
    expect(sql.match(/with a|option \(/g)).toHaveLength(2);
  });

  it("donde la fuente junta textos distintos, se comparan y se agrupan por lo que los separa", () => {
    const text = { name: "zona", type: "text" } as const;
    const { sql } = compilePushdown(
      byZone({
        filters: [
          { kind: "compare", column: text, op: "=", to: { type: "text", value: "a" } },
          { kind: "in", column: text, values: [{ type: "text", value: "b" }] },
        ],
      }),
      { sql: "select * from t", params: [] },
      TSQL,
      null,
    );
    expect(sql).toMatch(/same\(\(exact\(.*?\)\)\) = same\(\$1/);
    expect(sql).toMatch(/same\(\(exact\(.*?\)\)\) IN \(same\(\$2/);
    expect(sql).toContain("GROUP BY k0, same(k0)");
  });

  it("una hora con fracción de segundo no se compara donde la fuente la guarda con otra precisión", () => {
    const rounding = { ...TSQL, grouping: { ...TSQL.grouping, roundsClock: true } as const };
    const at = (value: string) => () =>
      compilePushdown(
        byZone({
          filters: [
            {
              kind: "compare",
              column: { name: "cuando", type: "datetime" },
              op: "=",
              to: { type: "datetime", value },
            },
          ],
        }),
        { sql: "select * from t", params: [] },
        rounding,
        null,
      );
    expect(at("2026-01-02T03:04:05")).not.toThrow();
    expect(at("2026-01-02T03:04:05.000")).not.toThrow();
    expect(at("2026-01-02T03:04:05.003")).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ cause: "filter_not_in_source" }),
      }),
    );
  });
});

describe("counting distinct values in two steps (ADR 0479)", () => {
  const ORDERS = { ...NUMBERED, grouping: { ...GROUPING, ordersToCountDistinct: true as const } };
  const source = { sql: "select * from t", params: [] };
  const column = (name: string, type: "text" | "decimal" | "float" = "text") => ({ name, type });
  const distinct = { agg: "count_distinct" as const, column: column("boleta") };
  const added = { agg: "sum" as const, column: column("monto", "decimal") };
  const zone = [column("zona")];
  const written = (
    keys: readonly ReturnType<typeof column>[],
    measures: Extract<PushdownQuery["select"], { kind: "groups" }>["measures"],
    extra: Partial<PushdownQuery> = {},
    dialect: typeof DIALECT = ORDERS,
  ) =>
    compilePushdown(
      { filters: [], select: { kind: "groups", keys, measures }, keepOrder: false, ...extra },
      source,
      dialect,
      null,
    ).sql;
  const inSteps = (sql: string) => !sql.includes("COUNT(DISTINCT");

  it("groups by the value first, with the partial totals of the rest", () => {
    const sql = written(zone, [distinct, added, { agg: "count_rows", column: null }]);
    expect(inSteps(sql)).toBe(true);
    expect(sql).toContain("GROUP BY k0, v0");
    expect(sql).toContain(
      "COUNT(u) AS m0, SUM(q0) AS m1, CAST(COALESCE(SUM(q1), 0) AS bigint) AS m2",
    );
  });

  it("only where it is less work, and where it gives the same", () => {
    const other = { agg: "count_distinct" as const, column: column("sku") };
    const rough = { agg: "sum" as const, column: column("tasa", "float") };
    expect(inSteps(written([], [distinct]))).toBe(true);
    expect(inSteps(written([], [distinct, added]))).toBe(false);
    expect(inSteps(written(zone, [distinct, other]))).toBe(false);
    expect(inSteps(written(zone, [distinct, rough]))).toBe(false);
    expect(
      inSteps(written(zone, [distinct], { minimum: { rows: 2, values: [], whole: false } })),
    ).toBe(false);
    expect(inSteps(written(zone, [distinct], {}, DIALECT))).toBe(false);
  });
});
