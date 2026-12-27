/**
 * La consulta que envuelve a la de un dataset (ADR 0226). Lo que da contra una fuente de verdad se
 * prueba en la app (`query-pushdown.test.ts`); aquí, lo que se le quita a la consulta del autor y
 * lo que nunca se escribe en el texto.
 */
import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  asksForOrder,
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
    // Una función en el orden puede multiplicar las filas.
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
    // Una subconsulta que mira la fila de afuera da cifras malas en MariaDB (ADR 0267).
    expect(out.sql).not.toContain("EXISTS");
    expect(out.sql).not.toContain(" OR ");
    expect(out.params.map((param) => param.value)).toEqual(["a", "b", "d", "e", "c"]);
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
    // Perder el orden al numerar las filas no es perderlo al filtrar.
    const numbering = { ...DIALECT, grouping: { ...GROUPING, losesQueryOrder: true } };
    expect(rowPrefilter(source, numbering, access([zona]) as never)).not.toBeNull();
  });

  it("no hay nada que escribir sin filtros o sin saber agrupar", () => {
    expect(rowPrefilter(source, NUMBERED, access([zona]) as never)).toBeNull();
    for (const kind of ["all", "none"]) {
      const whole = { rows: { kind }, masked: [], hidden: [] };
      expect(rowPrefilter(source, DIALECT, whole as never)).toBeNull();
    }
  });
});
