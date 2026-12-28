/**
 * El motor de forma (tarea 6 de F2, ADR 0160): cada operación contra resultados calculados a
 * mano. Las ventas son inventadas y chicas, para poder sumarlas con el dedo:
 *
 * | fila | región | tienda | fecha      | momento                 | monto  | unidades | cliente | peso |
 * | ---- | ------ | ------ | ---------- | ----------------------- | ------ | -------- | ------- | ---- |
 * | 1    | norte  | A      | 2026-01-31 | 2026-02-01T02:30:00Z    | 100.50 | 2        | ana     | 0.1  |
 * | 2    | sur    | B      | 2026-02-28 | 2026-02-28T12:00:00Z    | 200.25 | 3        | beto    | 0.2  |
 * | 3    | norte  | A      | 2024-02-29 | 2026-02-01T03:00:00Z    | nulo   | 1        | ana     | nulo |
 * | 4    | norte  | C      | 2026-03-01 | 2026-02-01T03:00:00.5Z  | 0.05   | nulo     | caro    | 0.3  |
 * | 5    | nulo   | D      | nulo       | nulo                    | 300.00 | 4        | nulo    | -0.5 |
 * | 6    | sur    | B      | 2025-12-31 | 2026-03-01T00:00:00Z    | -0.80  | 0        | ana     | 0.4  |
 *
 * Totales a mano: monto 100.50 + 200.25 + 0.05 + 300.00 - 0.80 = 600.00 (5 con valor);
 * unidades 10 (5 con valor); clientes distintos: ana, beto y caro = 3.
 */
import type { CommonType, CommonValue, Row } from "@mixto/connectors";
import {
  AGGREGATIONS,
  FILTER_LIST_OPS,
  FILTER_SCALAR_OPS,
  isAppError,
  type PageShape,
  shapeFieldRoles,
} from "@mixto/core";
import { describe, expect, it } from "vitest";
import type { ResultColumn } from "./access";
import {
  SHAPE_LIST_MAX,
  type ShapeContext,
  type ShapedResult,
  type ShapeFieldRef,
  type ShapeProblem,
  type ShapeRequest,
  shapeResult,
} from "./shape";

const column = (name: string, type: CommonType): ResultColumn => ({ name, type });

const COLUMNS: readonly ResultColumn[] = [
  column("region", "text"),
  column("tienda", "text"),
  column("fecha", "date"),
  column("momento", "datetime"),
  column("monto", "decimal"),
  column("unidades", "integer"),
  column("cliente", "text"),
  column("peso", "float"),
];

const ROWS: readonly Row[] = [
  ["norte", "A", "2026-01-31", "2026-02-01T02:30:00Z", "100.50", 2, "ana", 0.1],
  ["sur", "B", "2026-02-28", "2026-02-28T12:00:00Z", "200.25", 3, "beto", 0.2],
  ["norte", "A", "2024-02-29", "2026-02-01T03:00:00Z", null, 1, "ana", null],
  ["norte", "C", "2026-03-01", "2026-02-01T03:00:00.5Z", "0.05", null, "caro", 0.3],
  [null, "D", null, null, "300.00", 4, null, -0.5],
  ["sur", "B", "2025-12-31", "2026-03-01T00:00:00Z", "-0.80", 0, "ana", 0.4],
];

/** Congelado entero: el motor no puede cambiar lo que recibe, que la caché reparte a varios. */
const frozen = (rows: readonly Row[]): readonly Row[] =>
  Object.freeze(rows.map((row) => Object.freeze([...row])));

const SALES = { columns: Object.freeze([...COLUMNS]), rows: frozen(ROWS), truncated: false };

/** Una zona tres horas detrás de UTC, sin horario de verano. */
const CONTEXT: ShapeContext = { timezone: "Etc/GMT+3", locale: "es", variables: {} };

interface Options {
  input?: { columns: readonly ResultColumn[]; rows: readonly Row[]; truncated: boolean };
  context?: Partial<ShapeContext>;
  request?: Partial<ShapeRequest>;
}

/** Aplica una forma pidiendo los campos `fields`, en una ranura. */
function run(
  shape: PageShape | undefined,
  fields: readonly ShapeFieldRef[],
  options: Options = {},
): ShapedResult {
  return shapeResult(
    options.input ?? SALES,
    { shape, slots: { campos: fields }, ...options.request },
    { ...CONTEXT, ...options.context },
  );
}

const rowsOf = (shape: PageShape | undefined, fields: readonly string[], options?: Options) =>
  run(shape, fields, options).rows;

function problemOf(action: () => unknown): ShapeProblem | string {
  try {
    action();
  } catch (error) {
    if (isAppError(error)) return String(error.details.problem ?? error.code);
    throw error;
  }
  return "no error";
}

// ── Filtros ──────────────────────────────────────────────────────────────────────────

type Filter = NonNullable<PageShape["filters"]>[number];

/** Qué filas (por su número en la tabla) pasan un filtro. */
function passing(filter: Filter, context: Partial<ShapeContext> = {}): number[] {
  const input = {
    columns: [...COLUMNS, column("fila", "integer")],
    rows: ROWS.map((row, i) => [...row, i + 1]),
    truncated: false,
  };
  return rowsOf({ filters: [filter] }, ["fila"], { input, context }).map((row) => Number(row[0]));
}

const value = <T>(v: T) => ({ kind: "value" as const, value: v });
const variable = (name: string) => ({ kind: "variable" as const, name });

describe("filtros", () => {
  const CASES: [string, Filter, number[]][] = [
    ["eq de texto", { field: "region", op: "eq", value: value("norte") }, [1, 3, 4]],
    // Como en SQL: la fila con región nula no entra ni en `eq` ni en `ne`.
    ["ne no trae el nulo", { field: "region", op: "ne", value: value("norte") }, [2, 6]],
    ["gt de decimal", { field: "monto", op: "gt", value: value(100.5) }, [2, 5]],
    ["gte incluye el borde", { field: "monto", op: "gte", value: value("100.50") }, [1, 2, 5]],
    ["eq decimal sin los ceros", { field: "monto", op: "eq", value: value("100.5") }, [1]],
    ["lt con negativos", { field: "monto", op: "lt", value: value(0) }, [6]],
    ["lte incluye el cero entero", { field: "unidades", op: "lte", value: value(0) }, [6]],
    ["gt de float", { field: "peso", op: "gt", value: value(0.2) }, [4, 6]],
    ["lt de fecha", { field: "fecha", op: "lt", value: value("2026-01-31") }, [3, 6]],
    ["in", { field: "tienda", op: "in", value: value(["A", "D"]) }, [1, 3, 5]],
    [
      "in de decimal sin los ceros",
      { field: "monto", op: "in", value: value([300, 0.05]) },
      [4, 5],
    ],
    ["in de entero", { field: "unidades", op: "in", value: value(["3", 4]) }, [2, 5]],
    ["not_in no trae el nulo", { field: "region", op: "not_in", value: value(["sur"]) }, [1, 3, 4]],
    [
      "between incluye los dos extremos, y el fin de mes",
      { field: "fecha", op: "between", value: value(["2026-01-31", "2026-02-28"]) },
      [1, 2],
    ],
    [
      "between del 29 de febrero",
      { field: "fecha", op: "between", value: value(["2024-02-29", "2024-02-29"]) },
      [3],
    ],
    [
      "between al revés no trae nada",
      { field: "fecha", op: "between", value: value(["2026-03-01", "2026-01-01"]) },
      [],
    ],
    ["is_null", { field: "region", op: "is_null" }, [5]],
    ["not_null", { field: "monto", op: "not_null" }, [1, 2, 4, 5, 6]],
  ];
  for (const [name, filter, expected] of CASES) {
    it(name, () => {
      expect(passing(filter)).toEqual(expected);
    });
  }

  it("cada operación de la lista de core tiene su caso", () => {
    const covered = new Set(CASES.map(([, filter]) => filter.op));
    const declared = [...FILTER_SCALAR_OPS, ...FILTER_LIST_OPS, "between", "is_null", "not_null"];
    expect([...covered].sort()).toEqual([...declared].sort());
  });

  it("varios filtros se cumplen todos", () => {
    expect(
      rowsOf(
        {
          filters: [
            { field: "region", op: "eq", value: value("norte") },
            { field: "monto", op: "gt", value: value(1) },
          ],
        },
        ["tienda"],
      ),
    ).toEqual([["A"]]);
  });

  describe("fechas sobre una columna de instantes, en la zona del espacio", () => {
    // En UTC-3, la fila 1 (02:30Z del 1 de febrero) es el 31 de enero a las 23:30, y las filas
    // 3 y 4 son el 1 de febrero desde la medianoche.
    it("hasta el 31 incluye todo el 31 de la zona", () => {
      expect(passing({ field: "momento", op: "lte", value: value("2026-01-31") })).toEqual([1]);
    });

    it("desde el 1 empieza a la medianoche de la zona", () => {
      expect(
        passing({ field: "momento", op: "between", value: value(["2026-02-01", "2026-02-28"]) }),
      ).toEqual([2, 3, 4, 6]);
    });

    it("en otra zona, las mismas filas caen otro día", () => {
      expect(
        passing({ field: "momento", op: "eq", value: value("2026-02-01") }, { timezone: "UTC" }),
      ).toEqual([1, 3, 4]);
      expect(passing({ field: "momento", op: "eq", value: value("2026-02-01") })).toEqual([3, 4]);
    });

    // Una zona con horario de verano: pasa de UTC+1 a UTC+2 el 29 de marzo de 2026 y vuelve el
    // 25 de octubre. Con un desfase fijo, una de cada dos medianoches caería en otro día.
    it("con un cambio de hora, la medianoche de la zona se corre con ella", () => {
      const input = {
        columns: [column("cuando", "datetime")],
        rows: [
          ["2026-03-28T22:59:59Z"],
          ["2026-03-28T23:00:00Z"],
          ["2026-03-29T21:59:59Z"],
          ["2026-03-29T22:00:00Z"],
          ["2026-10-24T22:00:00Z"],
          ["2026-10-25T22:59:59Z"],
          ["2026-10-25T23:00:00Z"],
        ],
        truncated: false,
      };
      const on = (day: string) =>
        rowsOf({ filters: [{ field: "cuando", op: "eq", value: value(day) }] }, ["cuando"], {
          input,
          context: { timezone: "Europe/Madrid" },
        }).map((row) => row[0]);
      // El 29 de marzo dura 23 horas; el 25 de octubre, 25.
      expect(on("2026-03-29")).toEqual(["2026-03-28T23:00:00Z", "2026-03-29T21:59:59Z"]);
      expect(on("2026-10-25")).toEqual(["2026-10-24T22:00:00Z", "2026-10-25T22:59:59Z"]);
    });

    it("in con fechas vale por el día entero", () => {
      expect(
        passing({ field: "momento", op: "in", value: value(["2026-01-31", "2026-02-28"]) }),
      ).toEqual([1, 2, 6]);
    });

    it("un instante entero se compara por el tiempo, no por su texto", () => {
      // Como texto, «03:00:00.5Z» queda antes que «03:00:00Z».
      expect(passing({ field: "momento", op: "gt", value: value("2026-02-01T03:00:00Z") })).toEqual(
        [2, 4, 6],
      );
      expect(
        passing({ field: "momento", op: "in", value: value(["2026-02-01T03:00:00.5Z"]) }),
      ).toEqual([4]);
    });

    it("una hora de reloj no se compara con un instante", () => {
      const filter: Filter = { field: "momento", op: "gt", value: value("2026-02-01T03:00:00") };
      expect(problemOf(() => passing(filter))).toBe("invalid_value");
      expect(problemOf(() => passing({ ...filter, op: "in", value: value([]) }))).toBe("no error");
      expect(
        problemOf(() =>
          passing({ field: "momento", op: "in", value: value(["2026-02-01T03:00:00"]) }),
        ),
      ).toBe("invalid_value");
    });

    it("una hora de reloj cae en su día, sin mirar la zona", () => {
      const input = {
        columns: [column("cuando", "datetime")],
        rows: [["2026-01-31T23:59:59.999"], ["2026-02-01T00:00:00"]],
        truncated: false,
      };
      expect(
        rowsOf(
          { filters: [{ field: "cuando", op: "lte", value: value("2026-01-31") }] },
          ["cuando"],
          { input },
        ),
      ).toEqual([["2026-01-31T23:59:59.999"]]);
    });

    it("los bordes del calendario no rompen el filtro", () => {
      const input = {
        columns: [column("cuando", "datetime")],
        rows: [["0001-01-01T00:00:00Z"], ["9999-12-31T23:00:00Z"]],
        truncated: false,
      };
      // En UTC-3 el primero cae antes del año 1; en UTC+3 el último, después del 9999.
      const since = (day: string, timezone: string) =>
        rowsOf({ filters: [{ field: "cuando", op: "gte", value: value(day) }] }, ["cuando"], {
          input,
          context: { timezone },
        }).length;
      expect(since("0001-01-01", "Etc/GMT+3")).toBe(1);
      expect(since("9999-12-31", "Etc/GMT-3")).toBe(1);
    });
  });

  it("las 24:00:00 de una hora van después de las 23:59", () => {
    const input = {
      columns: [column("hora", "time")],
      rows: [["24:00:00"], ["23:59:59.9"], ["00:00:00"]],
      truncated: false,
    };
    expect(
      rowsOf({ filters: [{ field: "hora", op: "gt", value: value("23:59:59") }] }, ["hora"], {
        input,
      }),
    ).toEqual([["24:00:00"], ["23:59:59.9"]]);
  });

  describe("con variables", () => {
    const byRegion: Filter = { field: "region", op: "eq", value: variable("region") };

    it("toma el valor de la variable", () => {
      expect(passing(byRegion, { variables: { region: "sur" } })).toEqual([2, 6]);
    });

    for (const [name, chosen] of [
      ["nula", null],
      ["texto vacío", ""],
      ["lista vacía", []],
    ] as const) {
      it(`sin elegir (${name}), el filtro no se aplica`, () => {
        expect(passing(byRegion, { variables: { region: chosen } })).toEqual([1, 2, 3, 4, 5, 6]);
      });
    }

    it("un rango de fechas es el par desde y hasta", () => {
      expect(
        passing(
          { field: "fecha", op: "between", value: variable("periodo") },
          { variables: { periodo: ["2026-01-01", "2026-02-28"] } },
        ),
      ).toEqual([1, 2]);
    });

    it("una lista elegida filtra con in", () => {
      expect(
        passing(
          { field: "tienda", op: "in", value: variable("tiendas") },
          { variables: { tiendas: ["C", "D"] } },
        ),
      ).toEqual([4, 5]);
    });

    it("una variable que no llegó es un error, no un filtro de menos", () => {
      expect(problemOf(() => passing(byRegion))).toBe("unknown_variable");
      expect(problemOf(() => passing(byRegion, { variables: { toString: "x" } }))).toBe(
        "unknown_variable",
      );
    });

    // El valor puede venir de la dirección web.
    const BAD: [string, Filter, unknown][] = [
      ["un número en un texto", { field: "region", op: "eq", value: variable("v") }, 3],
      ["una lista en eq", { field: "region", op: "eq", value: variable("v") }, ["norte"]],
      ["un texto en in", { field: "region", op: "in", value: variable("v") }, "norte"],
      [
        "una lista sin fin",
        { field: "region", op: "in", value: variable("v") },
        Array.from({ length: SHAPE_LIST_MAX + 1 }, () => "norte"),
      ],
      [
        "un par incompleto",
        { field: "fecha", op: "between", value: variable("v") },
        ["2026-01-01"],
      ],
      ["una fecha que no existe", { field: "fecha", op: "gt", value: variable("v") }, "2026-02-29"],
      ["letras en un decimal", { field: "monto", op: "gt", value: variable("v") }, "mil"],
      ["un decimal con espacios", { field: "monto", op: "gt", value: variable("v") }, " 1 "],
      ["un infinito", { field: "peso", op: "gt", value: variable("v") }, "Infinity"],
      ["texto en un booleano", { field: "region", op: "eq", value: variable("v") }, true],
    ];
    for (const [name, filter, chosen] of BAD) {
      it(`${name} es un valor inválido`, () => {
        expect(problemOf(() => passing(filter, { variables: { v: chosen } }))).toBe(
          "invalid_value",
        );
      });
    }
  });

  it("una columna JSON solo admite is_null y not_null", () => {
    const input = {
      columns: [column("extra", "json")],
      rows: [[{ a: 1 }], [null]],
      truncated: false,
    };
    expect(rowsOf({ filters: [{ field: "extra", op: "is_null" }] }, ["extra"], { input })).toEqual([
      [null],
    ]);
    expect(
      problemOf(() =>
        rowsOf({ filters: [{ field: "extra", op: "eq", value: value("a") }] }, ["extra"], {
          input,
        }),
      ),
    ).toBe("wrong_type");
  });
});

// ── Agrupar y agregar ────────────────────────────────────────────────────────────────

const BY_REGION: PageShape = {
  groupBy: ["region"],
  measures: [
    { name: "venta", agg: "sum", field: "monto" },
    { name: "promedio", agg: "avg", field: "monto" },
    { name: "con_monto", agg: "count", field: "monto" },
    { name: "clientes", agg: "count_distinct", field: "cliente" },
    { name: "menor", agg: "min", field: "monto" },
    { name: "mayor", agg: "max", field: "monto" },
    { name: "filas", agg: "count_rows" },
  ],
};
const REGION_FIELDS = [
  "region",
  "venta",
  "promedio",
  "con_monto",
  "clientes",
  "menor",
  "mayor",
  "filas",
];

describe("agrupar y agregar", () => {
  it("cada agregación por región, con el nulo como un grupo más, en el orden en que aparecen", () => {
    expect(rowsOf(BY_REGION, REGION_FIELDS)).toEqual([
      // norte: 100.50 + 0.05; promedio entre los 2 que traen monto; ana y caro.
      ["norte", "100.55", "50.275", 2, 2, "0.05", "100.50", 3],
      // sur: 200.25 - 0.80 = 199.45; promedio 99.725; beto y ana.
      ["sur", "199.45", "99.725", 2, 2, "-0.80", "200.25", 2],
      [null, "300.00", "300.00", 1, 0, "300.00", "300.00", 1],
    ]);
  });

  it("cada agregación de la lista de core está en la tabla", () => {
    const covered = new Set((BY_REGION.measures ?? []).map((m) => m.agg));
    expect([...covered].sort()).toEqual([...AGGREGATIONS].sort());
  });

  it("sin groupBy, el total no es la suma ni el promedio de las filas por región", () => {
    const total: PageShape = { measures: BY_REGION.measures };
    // venta 600.00; promedio 600 / 5 = 120 (el promedio de los promedios sería 150); clientes
    // distintos 3 (sumando por región darían 4).
    expect(rowsOf(total, REGION_FIELDS.slice(1))).toEqual([
      ["600.00", "120.00", 5, 3, "-0.80", "300.00", 6],
    ]);
  });

  it("sin filas, el total es una fila: los conteos en cero y lo demás nulo", () => {
    const empty: PageShape = {
      measures: BY_REGION.measures,
      filters: [{ field: "region", op: "eq", value: value("este") }],
    };
    expect(rowsOf(empty, REGION_FIELDS.slice(1))).toEqual([[null, null, 0, 0, null, null, 0]]);
    expect(rowsOf({ ...empty, groupBy: ["region"] }, REGION_FIELDS)).toEqual([]);
  });

  it("un grupo sin ningún valor suma nulo, no cero", () => {
    const rows: Row[] = [
      ["a", null],
      ["a", null],
      ["b", 0],
    ];
    const input = {
      columns: [column("k", "text"), column("n", "integer")],
      rows,
      truncated: false,
    };
    expect(
      rowsOf(
        {
          groupBy: ["k"],
          measures: [
            { name: "s", agg: "sum", field: "n" },
            { name: "p", agg: "avg", field: "n" },
          ],
        },
        ["k", "s", "p"],
        { input },
      ),
    ).toEqual([
      ["a", null, null],
      ["b", 0, "0"],
    ]);
  });

  it("agrupar por dos columnas", () => {
    expect(
      rowsOf({ groupBy: ["region", "tienda"], measures: [{ name: "n", agg: "count_rows" }] }, [
        "region",
        "tienda",
        "n",
      ]),
    ).toEqual([
      ["norte", "A", 2],
      ["sur", "B", 2],
      ["norte", "C", 1],
      [null, "D", 1],
    ]);
  });

  it("groupBy sin medidas entrega los grupos distintos", () => {
    expect(rowsOf({ groupBy: ["region"] }, ["region"])).toEqual([["norte"], ["sur"], [null]]);
  });

  it("un nulo y el texto «null» son grupos distintos, y dos columnas no se pegan", () => {
    const input = {
      columns: [column("a", "text"), column("b", "text")],
      rows: [
        ["null", "x"],
        [null, "x"],
        ["a,b", "c"],
        ["a", "b,c"],
      ],
      truncated: false,
    };
    expect(rowsOf({ groupBy: ["a", "b"] }, ["a", "b"], { input })).toHaveLength(4);
  });

  it("1.5 y 1.50 son el mismo valor al agrupar y al contar distintos", () => {
    const input = {
      columns: [column("d", "decimal"), column("j", "json")],
      rows: [
        ["1.5", { a: 1, b: 2 }],
        ["1.50", { b: 2, a: 1 }],
        ["0.0", [1]],
        ["0", [1]],
      ],
      truncated: false,
    };
    expect(
      rowsOf(
        {
          measures: [
            { name: "d_distintos", agg: "count_distinct", field: "d" },
            { name: "j_distintos", agg: "count_distinct", field: "j" },
          ],
        },
        ["d_distintos", "j_distintos"],
        { input },
      ),
    ).toEqual([[2, 2]]);
    expect(rowsOf({ groupBy: ["d"] }, ["d"], { input })).toEqual([["1.5"], ["0.0"]]);
  });

  describe("sumas exactas", () => {
    const numbers = (type: CommonType, values: CommonValue[]) => ({
      columns: [column("n", type)],
      rows: values.map((v) => [v]),
      truncated: false,
    });
    const sumAndAverage: PageShape = {
      measures: [
        { name: "s", agg: "sum", field: "n" },
        { name: "p", agg: "avg", field: "n" },
      ],
    };
    const both = (type: CommonType, values: CommonValue[]) =>
      rowsOf(sumAndAverage, ["s", "p"], { input: numbers(type, values) })[0];

    it("0.1 + 0.2 en decimal es 0.3", () => {
      expect(both("decimal", ["0.1", "0.2"])).toEqual(["0.3", "0.15"]);
    });

    it("decimales con distinta escala conservan la mayor", () => {
      expect(both("decimal", ["1", "0.001", "-1.5"])?.[0]).toBe("-0.499");
    });

    it("dígitos que un número de JavaScript perdería", () => {
      expect(both("decimal", ["12345678901234567890.12", "0.01"])?.[0]).toBe(
        "12345678901234567890.13",
      );
    });

    it("un entero que deja de caber exacto sale como texto", () => {
      expect(both("integer", [Number.MAX_SAFE_INTEGER, 2])?.[0]).toBe("9007199254740993");
      expect(both("integer", ["9007199254740993", -2])?.[0]).toBe(Number.MAX_SAFE_INTEGER);
    });

    it("el promedio redondea la mitad lejos del cero, con doce decimales de más", () => {
      expect(both("integer", [1, 2, 2])?.[1]).toBe("1.666666666667");
      expect(both("integer", [-1, -2, -2])?.[1]).toBe("-1.666666666667");
      expect(both("integer", [1, 0, 0])?.[1]).toBe("0.333333333333");
      // 1 / 8192 = 0,0001220703125: el decimal trece es justo la mitad del doce.
      const eighth = (one: number) => [one, ...Array<number>(8191).fill(0)];
      expect(both("integer", eighth(1))?.[1]).toBe("0.000122070313");
      expect(both("integer", eighth(-1))?.[1]).toBe("-0.000122070313");
      expect(both("decimal", ["2.00", "4.00"])?.[1]).toBe("3.00");
    });

    it("float suma con compensación, y lo que no cabe es nulo", () => {
      expect(both("float", [1e16, 1, 1, -1e16])).toEqual([2, 0.5]);
      expect(both("float", [Number.MAX_VALUE, Number.MAX_VALUE])).toEqual([null, null]);
    });
  });

  it("min y max de texto siguen el idioma del espacio, y de fechas el calendario", () => {
    const input = {
      columns: [column("t", "text"), column("m", "datetime")],
      rows: [
        ["Zorro", "2026-02-01T03:00:00.5Z"],
        ["árbol", "2026-02-01T03:00:00Z"],
        ["mesa", "2026-01-31T23:00:00Z"],
      ],
      truncated: false,
    };
    expect(
      rowsOf(
        {
          measures: [
            { name: "primero", agg: "min", field: "t" },
            { name: "ultimo", agg: "max", field: "t" },
            { name: "nuevo", agg: "max", field: "m" },
          ],
        },
        ["primero", "ultimo", "nuevo"],
        { input },
      ),
    ).toEqual([["árbol", "Zorro", "2026-02-01T03:00:00.5Z"]]);
  });

  for (const [agg, field] of [
    ["sum", "region"],
    ["avg", "fecha"],
    ["sum", "momento"],
  ] as const) {
    it(`${agg} de ${field} es un tipo que no calza`, () => {
      expect(problemOf(() => rowsOf({ measures: [{ name: "m", agg, field }] }, ["m"]))).toBe(
        "wrong_type",
      );
    });
  }

  it("min de una columna JSON no tiene orden", () => {
    const input = { columns: [column("j", "json")], rows: [[1]], truncated: false };
    expect(
      problemOf(() =>
        rowsOf({ measures: [{ name: "m", agg: "min", field: "j" }] }, ["m"], { input }),
      ),
    ).toBe("wrong_type");
  });

  it("un valor guardado que no es de su tipo es una falla interna, no un cero", () => {
    const input = { columns: [column("n", "decimal")], rows: [["doce"]], truncated: false };
    expect(
      problemOf(() =>
        rowsOf({ measures: [{ name: "s", agg: "sum", field: "n" }] }, ["s"], { input }),
      ),
    ).toBe("internal");
  });
});

// ── Calculados ───────────────────────────────────────────────────────────────────────

describe("campos calculados", () => {
  const base: PageShape = {
    groupBy: ["region"],
    measures: [
      { name: "venta", agg: "sum", field: "monto" },
      { name: "unidades", agg: "sum", field: "unidades" },
      { name: "clientes", agg: "count_distinct", field: "cliente" },
    ],
  };

  it("razón entre dos medidas, redondeada una sola vez", () => {
    const shape: PageShape = {
      ...base,
      calculated: [{ name: "precio", op: "ratio", numerator: "venta", denominator: "unidades" }],
    };
    expect(rowsOf(shape, ["region", "precio"])).toEqual([
      // 100.55 / 3, 199.45 / 3 y 300 / 4.
      ["norte", 33.516666666666666],
      ["sur", 66.48333333333333],
      [null, 75],
    ]);
    const input = {
      columns: [column("a", "decimal"), column("b", "decimal")],
      rows: [["0.3", "0.1"]],
      truncated: false,
    };
    expect(
      rowsOf(
        { calculated: [{ name: "r", op: "ratio", numerator: "a", denominator: "b" }] },
        ["r"],
        { input },
      ),
    ).toEqual([[3]]);
  });

  it("razón con cero abajo o con un nulo es nula", () => {
    const input = {
      columns: [column("a", "integer"), column("b", "integer")],
      rows: [
        [1, 0],
        [null, 2],
        [3, null],
        [0, 5],
      ],
      truncated: false,
    };
    expect(
      rowsOf(
        { calculated: [{ name: "r", op: "ratio", numerator: "a", denominator: "b" }] },
        ["r"],
        { input },
      ),
    ).toEqual([[null], [null], [null], [0]]);
  });

  it("la participación es sobre el total de todo, que no siempre es la suma de las filas", () => {
    const shape: PageShape = {
      ...base,
      calculated: [
        { name: "peso_venta", op: "share", field: "venta" },
        { name: "peso_clientes", op: "share", field: "clientes" },
      ],
    };
    expect(rowsOf(shape, ["region", "peso_venta", "peso_clientes"])).toEqual([
      // venta sobre 600; clientes sobre 3 distintos (y las partes suman 4/3).
      ["norte", 0.16758333333333333, 0.6666666666666666],
      ["sur", 0.3324166666666667, 0.6666666666666666],
      [null, 0.5, 0],
    ]);
  });

  it("la participación de una razón es sobre la razón de los totales", () => {
    const shape: PageShape = {
      ...base,
      calculated: [
        { name: "precio", op: "ratio", numerator: "venta", denominator: "unidades" },
        { name: "indice", op: "share", field: "precio" },
      ],
    };
    // Precio total 600 / 10 = 60; el de la fila sin región, 75: 75 / 60 = 1.25.
    expect(rowsOf(shape, ["indice"])[2]).toEqual([1.25]);
  });

  it("la participación respeta el filtro y no el límite", () => {
    const shape: PageShape = {
      ...base,
      filters: [{ field: "region", op: "not_null" }],
      calculated: [{ name: "peso", op: "share", field: "venta" }],
      limit: { count: 1, rest: false },
    };
    // Filtrado: 100.55 + 199.45 = 300; norte es la primera.
    expect(rowsOf(shape, ["region", "peso"])).toEqual([["norte", 0.33516666666666667]]);
  });

  it("la participación sobre un total cero es nula", () => {
    const input = {
      columns: [column("n", "integer")],
      rows: [[5], [-5]],
      truncated: false,
    };
    expect(
      rowsOf({ calculated: [{ name: "s", op: "share", field: "n" }] }, ["s"], { input }),
    ).toEqual([[null], [null]]);
  });

  it("sin agrupar, la participación es sobre la suma de la columna", () => {
    const rows = rowsOf({ calculated: [{ name: "s", op: "share", field: "unidades" }] }, ["s"]);
    expect(rows).toEqual([[0.2], [0.3], [0.1], [null], [0.4], [0]]);
  });

  it("el acumulado sigue el orden pedido, salta los nulos y conserva el tipo", () => {
    const shape: PageShape = {
      sort: [{ field: "fecha", direction: "asc" }],
      calculated: [
        { name: "venta_acumulada", op: "cumulative", field: "monto" },
        { name: "unidades_acumuladas", op: "cumulative", field: "unidades" },
        { name: "peso_acumulado", op: "cumulative", field: "peso" },
      ],
    };
    expect(
      rowsOf(shape, ["fecha", "venta_acumulada", "unidades_acumuladas", "peso_acumulado"]),
    ).toEqual([
      // El primer día no trae monto ni peso: su acumulado es nulo, no cero.
      ["2024-02-29", null, 1, null],
      ["2025-12-31", "-0.80", 1, 0.4],
      ["2026-01-31", "99.70", 3, 0.5],
      // La suma exacta de los tres números guardados, redondeada una vez (no es 0,7 justo).
      ["2026-02-28", "299.95", 6, 0.7000000000000001],
      ["2026-03-01", "300.00", 6, 1],
      [null, "600.00", 10, 0.5],
    ]);
  });

  it("la participación de un acumulado es el acumulado sobre el total (Pareto)", () => {
    const shape: PageShape = {
      ...base,
      sort: [{ field: "venta", direction: "desc" }],
      calculated: [
        { name: "acumulada", op: "cumulative", field: "venta" },
        { name: "pareto", op: "share", field: "acumulada" },
      ],
    };
    expect(rowsOf(shape, ["acumulada", "pareto"])).toEqual([
      ["300.00", 0.5],
      ["499.45", 0.8324166666666667],
      ["600.00", 1],
    ]);
  });

  it("no se puede ordenar por un acumulado ni por lo que sale de él", () => {
    const calculated: PageShape["calculated"] = [
      { name: "acumulada", op: "cumulative", field: "venta" },
      { name: "pareto", op: "share", field: "acumulada" },
    ];
    for (const field of ["acumulada", "pareto"]) {
      expect(
        problemOf(() =>
          rowsOf({ ...base, calculated, sort: [{ field, direction: "asc" }] }, ["region"]),
        ),
      ).toBe("sort_by_cumulative");
    }
  });

  it("un calculado no usa una columna de agrupación ni un texto", () => {
    expect(
      problemOf(() =>
        rowsOf({ ...base, calculated: [{ name: "x", op: "share", field: "region" }] }, ["x"]),
      ),
    ).toBe("unknown_field");
    expect(
      problemOf(() => rowsOf({ calculated: [{ name: "x", op: "share", field: "tienda" }] }, ["x"])),
    ).toBe("wrong_type");
  });

  it("un calculado no pisa una columna del resultado", () => {
    expect(
      problemOf(() =>
        rowsOf({ calculated: [{ name: "monto", op: "share", field: "unidades" }] }, ["monto"]),
      ),
    ).toBe("duplicate_field");
  });
});

// ── Orden ────────────────────────────────────────────────────────────────────────────

describe("ordenar", () => {
  const stores = (sort: NonNullable<PageShape["sort"]>) =>
    rowsOf({ sort }, ["tienda", "monto"]).map((row) => row[0]);

  it("por un decimal, como número, con el nulo al final en los dos sentidos", () => {
    expect(stores([{ field: "monto", direction: "asc" }])).toEqual(["B", "C", "A", "B", "D", "A"]);
    expect(stores([{ field: "monto", direction: "desc" }])).toEqual(["D", "B", "A", "C", "B", "A"]);
  });

  it("sin agrupar, lo empatado queda como venía", () => {
    expect(rowsOf({ sort: [{ field: "region", direction: "asc" }] }, ["region", "tienda"])).toEqual(
      [
        ["norte", "A"],
        ["norte", "A"],
        ["norte", "C"],
        ["sur", "B"],
        ["sur", "B"],
        [null, "D"],
      ],
    );
  });

  it("por varios campos, cada uno con su sentido", () => {
    expect(
      rowsOf(
        {
          sort: [
            { field: "region", direction: "desc" },
            { field: "unidades", direction: "asc" },
          ],
        },
        ["region", "unidades"],
      ),
    ).toEqual([
      ["sur", 0],
      ["sur", 3],
      ["norte", 1],
      ["norte", 2],
      ["norte", null],
      [null, 4],
    ]);
  });

  const ties = (rows: Row[]) => ({
    columns: [column("tienda", "text")],
    rows,
    truncated: false,
  });
  const top: PageShape = {
    groupBy: ["tienda"],
    measures: [{ name: "n", agg: "count_rows" }],
    sort: [{ field: "n", direction: "desc" }],
    limit: { count: 2, rest: false },
  };

  it("con grupos, un empate en el corte no depende del orden de la fuente", () => {
    const one: Row[] = [["C"], ["B"], ["Ñu"], ["Nube"], ["Z"], ["Z"]];
    const expected = [
      ["Z", 2],
      ["B", 1],
    ];
    expect(rowsOf(top, ["tienda", "n"], { input: ties(one) })).toEqual(expected);
    expect(rowsOf(top, ["tienda", "n"], { input: ties([...one].reverse()) })).toEqual(expected);
  });

  it("el texto se ordena con el idioma del espacio", () => {
    const input = ties([["oso"], ["ñu"], ["nube"], ["Árbol"], ["zorro"]]);
    expect(
      rowsOf({ sort: [{ field: "tienda", direction: "asc" }] }, ["tienda"], { input }),
    ).toEqual([["Árbol"], ["nube"], ["ñu"], ["oso"], ["zorro"]]);
  });

  it("los instantes se ordenan por el tiempo", () => {
    expect(
      rowsOf({ sort: [{ field: "momento", direction: "asc" }] }, ["momento"]).slice(0, 3),
    ).toEqual([["2026-02-01T02:30:00Z"], ["2026-02-01T03:00:00Z"], ["2026-02-01T03:00:00.5Z"]]);
  });

  it("una columna JSON o binaria no se ordena", () => {
    for (const type of ["json", "binary"] as const) {
      const input = { columns: [column("x", type)], rows: [["YQ=="]], truncated: false };
      expect(
        problemOf(() => rowsOf({ sort: [{ field: "x", direction: "asc" }] }, ["x"], { input })),
      ).toBe("wrong_type");
    }
  });
});

// ── Límite y resto ───────────────────────────────────────────────────────────────────

describe("limitar con resto", () => {
  const shape: PageShape = {
    groupBy: ["tienda"],
    measures: [
      { name: "venta", agg: "sum", field: "monto" },
      { name: "promedio", agg: "avg", field: "monto" },
      { name: "clientes", agg: "count_distinct", field: "cliente" },
      { name: "unidades", agg: "sum", field: "unidades" },
    ],
    calculated: [
      { name: "precio", op: "ratio", numerator: "venta", denominator: "unidades" },
      { name: "peso", op: "share", field: "venta" },
      { name: "acumulada", op: "cumulative", field: "venta" },
    ],
    sort: [{ field: "venta", direction: "desc" }],
    limit: { count: 1, rest: true },
  };
  const FIELDS = [
    "tienda",
    "venta",
    "promedio",
    "clientes",
    "unidades",
    "precio",
    "peso",
    "acumulada",
  ];

  it("el resto se calcula desde las filas, no sumando los grupos que quedaron fuera", () => {
    const result = run(shape, FIELDS);
    expect(result.rows).toEqual([
      ["D", "300.00", "300.00", 0, 4, 75, 0.5, "300.00"],
      // Fuera quedan B, A y C (filas 1, 2, 3, 4 y 6): venta 300.00; promedio 300 / 4 = 75 (no
      // el promedio de 99.725, 100.50 y 0.05); clientes ana, beto y caro = 3 (sumando los
      // grupos darían 4); unidades 6; precio 300 / 6 = 50.
      [null, "300.00", "75.00", 3, 6, 50, 0.5, "600.00"],
    ]);
    expect(result.restRow).toBe(1);
    expect(result.rowsBeforeLimit).toBe(4);
  });

  it("sin resto, los N primeros y nada más", () => {
    const result = run({ ...shape, limit: { count: 2, rest: false } }, ["tienda"]);
    expect(result.rows).toEqual([["D"], ["B"]]);
    expect(result.restRow).toBeNull();
    expect(result.rowsBeforeLimit).toBe(4);
  });

  it("si no sobra nada, no hay fila del resto", () => {
    const result = run({ ...shape, limit: { count: 4, rest: true } }, ["tienda"]);
    expect(result.rows).toHaveLength(4);
    expect(result.restRow).toBeNull();
  });

  it("un grupo real con la columna nula no se confunde con el resto", () => {
    const result = run(
      {
        groupBy: ["region"],
        measures: [{ name: "venta", agg: "sum", field: "monto" }],
        sort: [{ field: "venta", direction: "desc" }],
        limit: { count: 1, rest: true },
      },
      ["region", "venta"],
    );
    expect(result.rows).toEqual([
      [null, "300.00"],
      [null, "300.00"],
    ]);
    expect(result.restRow).toBe(1);
  });

  it("sin sort, los N primeros en el orden en que llegan", () => {
    expect(rowsOf({ limit: { count: 2, rest: false } }, ["tienda"])).toEqual([["A"], ["B"]]);
  });

  it("el resto sin agrupar ni agregar no se sabe calcular, sobren filas o no", () => {
    for (const count of [1, 100]) {
      expect(problemOf(() => rowsOf({ limit: { count, rest: true } }, ["tienda"]))).toBe(
        "rest_needs_measures",
      );
    }
  });

  it("agrupar sin medidas no agrega una fila del resto vacía", () => {
    const result = run({ groupBy: ["tienda"], limit: { count: 1, rest: true } }, ["tienda"]);
    expect(result.rows).toEqual([["A"]]);
    expect(result.restRow).toBeNull();
  });
});

// ── Lo que viaja ─────────────────────────────────────────────────────────────────────

describe("las columnas que se entregan", () => {
  it("solo las que usan las ranuras, la comparación y keep, en el orden de la forma", () => {
    const result = shapeResult(
      SALES,
      {
        shape: BY_REGION,
        slots: { valor: ["venta"], eje: ["region"] },
        compare: { against: { kind: "measure", field: "promedio" } },
        keep: ["filas"],
      },
      CONTEXT,
    );
    expect(result.columns.map((c) => c.name)).toEqual(["region", "venta", "promedio", "filas"]);
    expect(result.slots).toEqual({ valor: ["venta"], eje: ["region"] });
    expect(result.rows[0]).toEqual(["norte", "100.55", "50.275", 3]);
  });

  it("sin forma, solo las columnas de las ranuras", () => {
    const result = run(undefined, ["monto"]);
    expect(result.columns).toEqual([{ name: "monto", type: "decimal", role: null }]);
    expect(result.rows).toHaveLength(6);
  });

  it("cada columna dice su tipo y su papel, el mismo que lee el contrato de widget", () => {
    const shape: PageShape = {
      ...BY_REGION,
      calculated: [{ name: "peso", op: "share", field: "venta" }],
    };
    const result = run(shape, [...REGION_FIELDS, "peso"]);
    expect(new Map(result.columns.map((c) => [c.name, c.role]))).toEqual(shapeFieldRoles(shape));
    expect(result.columns.map((c) => c.type)).toEqual([
      "text",
      "decimal",
      "decimal",
      "integer",
      "integer",
      "decimal",
      "decimal",
      "integer",
      "float",
    ]);
  });

  it("el selector de métrica resuelve la ranura y el orden", () => {
    const result = run(
      { ...BY_REGION, sort: [{ field: variable("metrica"), direction: "asc" }] },
      ["region", variable("metrica")],
      { context: { fields: { metrica: { value: "filas", choices: ["venta", "filas"] } } } },
    );
    expect(result.slots).toEqual({ campos: ["region", "filas"] });
    expect(result.rows).toEqual([
      [null, 1],
      ["sur", 2],
      ["norte", 3],
    ]);
  });

  it("el selector de métrica solo admite un candidato de la página", () => {
    const pick = (chosen: unknown) =>
      problemOf(() =>
        run(undefined, [variable("metrica")], {
          context: { fields: { metrica: { value: chosen, choices: ["monto"] } } },
        }),
      );
    expect(pick("monto")).toBe("no error");
    // Una columna que existe, pero que la página no ofrece.
    expect(pick("cliente")).toBe("invalid_value");
    expect(pick(3)).toBe("invalid_value");
    expect(problemOf(() => run(undefined, [variable("metrica")]))).toBe("unknown_variable");
  });

  it("un campo que no está es un error, en cualquier lugar que se nombre", () => {
    const cases: [PageShape | undefined, string[]][] = [
      [undefined, ["oculta"]],
      [{ filters: [{ field: "oculta", op: "is_null" }] }, ["monto"]],
      [{ groupBy: ["oculta"] }, []],
      [{ measures: [{ name: "m", agg: "sum", field: "oculta" }] }, []],
      [{ sort: [{ field: "oculta", direction: "asc" }] }, ["monto"]],
      [{ calculated: [{ name: "c", op: "share", field: "oculta" }] }, []],
      // Con grupos, lo que no está en la forma no sale, aunque esté en el resultado.
      [BY_REGION, ["tienda"]],
    ];
    for (const [shape, fields] of cases) {
      expect(problemOf(() => rowsOf(shape, fields))).toBe("unknown_field");
    }
    expect(problemOf(() => run(undefined, ["monto"], { request: { keep: ["oculta"] } }))).toBe(
      "unknown_field",
    );
  });

  it("un nombre de columna repetido no elige una en silencio", () => {
    const input = {
      columns: [column("a", "integer"), column("a", "integer"), column("b", "integer")],
      rows: [[1, 2, 3]],
      truncated: false,
    };
    expect(rowsOf(undefined, ["b"], { input })).toEqual([[3]]);
    expect(problemOf(() => rowsOf(undefined, ["a"], { input }))).toBe("ambiguous_field");
    expect(problemOf(() => rowsOf({ groupBy: ["a"] }, ["a"], { input }))).toBe("ambiguous_field");
  });

  it("dos salidas con el mismo nombre se rechazan", () => {
    expect(
      problemOf(() =>
        rowsOf({ groupBy: ["region"], measures: [{ name: "region", agg: "count_rows" }] }, []),
      ),
    ).toBe("duplicate_field");
  });
});

// ── Columnas vacías por permisos y resultados cortados ───────────────────────────────

describe("una columna que llega vacía por permisos", () => {
  const input = {
    columns: [column("region", "text"), { ...column("sueldo", "decimal"), masked: true as const }],
    rows: [
      ["norte", null],
      ["sur", null],
    ],
    truncated: false,
  };

  it("no se convierte en ceros: cada medida y calculado sobre ella llega nulo y marcado", () => {
    const result = run(
      {
        measures: [
          { name: "suma", agg: "sum", field: "sueldo" },
          { name: "con_valor", agg: "count", field: "sueldo" },
          { name: "distintos", agg: "count_distinct", field: "sueldo" },
          { name: "filas", agg: "count_rows" },
        ],
        calculated: [
          { name: "por_fila", op: "ratio", numerator: "suma", denominator: "filas" },
          { name: "acumulada", op: "cumulative", field: "con_valor" },
        ],
      },
      ["suma", "con_valor", "distintos", "filas", "por_fila", "acumulada"],
      { input },
    );
    expect(result.rows).toEqual([[null, null, null, 2, null, null]]);
    expect(result.columns.map((c) => c.masked === true)).toEqual([
      true,
      true,
      true,
      false,
      true,
      true,
    ]);
  });

  it("sigue marcada sin agregar y al agrupar por ella", () => {
    expect(run(undefined, ["sueldo"], { input }).columns[0]?.masked).toBe(true);
    expect(run({ groupBy: ["sueldo"] }, ["sueldo"], { input }).columns[0]?.masked).toBe(true);
  });

  it("filtrar por ella es un error: daría cero filas y un total falso", () => {
    expect(
      problemOf(() => rowsOf({ filters: [{ field: "sueldo", op: "not_null" }] }, [], { input })),
    ).toBe("field_masked");
  });
});

describe("un resultado cortado", () => {
  const cut = { ...SALES, truncated: true };

  const NEEDS_ALL: [string, PageShape][] = [
    ["un total", { measures: [{ name: "n", agg: "count_rows" }] }],
    ["un agrupado", { groupBy: ["region"] }],
    ["un orden", { sort: [{ field: "monto", direction: "desc" }] }],
    ["un límite", { limit: { count: 1, rest: false } }],
    ["una participación", { calculated: [{ name: "s", op: "share", field: "monto" }] }],
  ];
  for (const [name, shape] of NEEDS_ALL) {
    it(`${name} no se calcula sobre una parte`, () => {
      expect(problemOf(() => rowsOf(shape, [], { input: cut }))).toBe("truncated_input");
    });
  }

  it("lo que vale fila por fila se entrega y dice que está cortado", () => {
    const result = run(
      {
        filters: [{ field: "region", op: "eq", value: value("sur") }],
        calculated: [
          { name: "precio", op: "ratio", numerator: "monto", denominator: "unidades" },
          { name: "acumulada", op: "cumulative", field: "monto" },
        ],
      },
      ["precio", "acumulada"],
      { input: cut },
    );
    expect(result.truncated).toBe(true);
    expect(result.rows).toEqual([
      [66.75, "200.25"],
      [null, "199.45"],
    ]);
  });

  it("uno entero no se marca", () => {
    expect(run(undefined, ["monto"]).truncated).toBe(false);
  });
});

describe("un mínimo de filas detrás de lo que se entrega (ADR 0271)", () => {
  // Por tienda: A tiene dos filas y un monto, B dos y dos, C y D una sola.
  const minimum = (rows: number, whole = false) => ({
    rows,
    groupRows: "filas",
    valueRows: { venta: "ventas" },
    whole,
  });
  const byStore: PageShape = {
    groupBy: ["tienda"],
    measures: [
      { name: "venta", agg: "sum", field: "monto" },
      { name: "filas", agg: "count_rows" },
      { name: "ventas", agg: "count", field: "monto" },
    ],
  };
  const ask = (shape: PageShape, rows = 2, whole = false) =>
    run({ ...byStore, ...shape }, ["tienda", "venta"], {
      request: { minimum: minimum(rows, whole) },
    });

  it("saca los grupos y las cifras antes de ordenar y de cortar", () => {
    // C (0.05) sería la primera y A (100.50) la segunda.
    const asc: PageShape = { sort: [{ field: "venta", direction: "asc" }] };
    expect(ask(asc)).toMatchObject({
      rows: [
        ["B", "199.45"],
        ["A", null],
      ],
      withheld: { groups: 2, values: 1 },
    });
    expect(ask({ ...asc, limit: { count: 1, rest: false } })).toMatchObject({
      rows: [["B", "199.45"]],
      rowsBeforeLimit: 2,
      withheld: { groups: 2, values: 0 },
    });
  });

  it("sin orden pedido, los grupos van por sus claves (ADR 0282)", () => {
    expect(ask({}).rows).toEqual([
      ["A", null],
      ["B", "199.45"],
    ]);
    expect(ask({}, 1).rows.map(([store]) => store)).toEqual(["A", "B", "C", "D"]);
    // Las filas llegan al revés: el orden de la consulta no cambia el de la respuesta.
    const reversed = { ...SALES, rows: frozen([...ROWS].reverse()) };
    const turned = (shape: PageShape, rows = 1) =>
      run({ ...byStore, ...shape }, ["tienda", "venta"], {
        input: reversed,
        request: { minimum: minimum(rows) },
      });
    expect(turned({}).rows.map(([store]) => store)).toEqual(["A", "B", "C", "D"]);
    // Con el tope, los primeros son los de menor clave, no los primeros en llegar.
    expect(turned({ limit: { count: 2, rest: false } }).rows.map(([store]) => store)).toEqual([
      "A",
      "B",
    ]);
  });

  it("sin orden pedido, la consulta ordenada por lo que no se entrega no se nota", () => {
    // Un grupo por zona y una sola fila de cada zona con valor: como cifra, ninguno se entrega.
    // La consulta ordena por ese valor. Tres espacios iguales salvo por dónde cae el de «Este».
    const input = (este: number) => {
      const values: [string, number][] = [
        ["Norte", 10],
        ["Sur", 20],
        ["Este", este],
      ];
      const rows: Row[] = values
        .sort((a, b) => a[1] - b[1])
        .flatMap(([zone, amount]) => [
          [zone, String(amount)],
          [zone, null],
        ]);
      return {
        columns: [column("zona", "text"), column("monto", "decimal")],
        rows: frozen(rows),
        truncated: false,
      };
    };
    const shape: PageShape = {
      groupBy: ["zona"],
      measures: [
        { name: "filas", agg: "count_rows" },
        { name: "montos", agg: "count", field: "monto" },
      ],
    };
    const answers = [5, 15, 25].map((este) =>
      JSON.stringify(
        run(shape, ["zona", "filas"], {
          input: input(este),
          request: {
            minimum: { rows: 2, groupRows: "filas", valueRows: {}, whole: false },
          },
        }),
      ),
    );
    expect(new Set(answers).size).toBe(1);
    expect(JSON.parse(answers[0] ?? "{}").rows).toEqual([
      ["Este", 2],
      ["Norte", 2],
      ["Sur", 2],
    ]);
  });

  it("con `whole`, sin una cifra no sale el grupo", () => {
    expect(ask({}, 2, true)).toMatchObject({
      rows: [["B", "199.45"]],
      withheld: { groups: 3, values: 0 },
    });
  });

  it("el resto no junta lo que falta", () => {
    const top: PageShape = {
      sort: [{ field: "tienda", direction: "desc" }],
      limit: { count: 1, rest: true },
    };
    expect(ask(top)).toMatchObject({ rows: [["B", "199.45"]], restRow: null });
    const known: PageShape["filters"] = [{ field: "tienda", op: "in", value: value(["A", "B"]) }];
    expect(ask({ ...top, filters: known })).toMatchObject({
      rows: [
        ["B", "199.45"],
        [null, null],
      ],
      restRow: 1,
      withheld: { groups: 0, values: 1 },
    });
    expect(ask({ ...top, filters: known }, 1).rows[1]).toEqual([null, "100.50"]);
  });

  it("cero valores no esconden nada, y una forma sin grupos no lo admite", () => {
    const empty: PageShape = { filters: [{ field: "monto", op: "is_null" }] };
    expect(ask(empty, 1)).toMatchObject({
      rows: [["A", null]],
      withheld: { groups: 0, values: 0 },
    });
    expect(problemOf(() => run({}, ["monto"], { request: { minimum: minimum(2) } }))).toBe(
      "internal",
    );
  });
});

it("varias formas sobre el mismo resultado no lo cambian ni se estorban", () => {
  const before = JSON.stringify(SALES);
  const shape: PageShape = { ...BY_REGION, sort: [{ field: "venta", direction: "asc" }] };
  const first = run(shape, REGION_FIELDS).rows;
  run({ sort: [{ field: "monto", direction: "desc" }] }, ["monto"]);
  expect(run(shape, REGION_FIELDS).rows).toEqual(first);
  expect(JSON.stringify(SALES)).toBe(before);
});

it("una zona o un idioma que no existen son una falla interna", () => {
  expect(
    problemOf(() => run(undefined, ["monto"], { context: { locale: "no es un idioma" } })),
  ).toBe("internal");
  expect(
    problemOf(() =>
      passing(
        { field: "momento", op: "eq", value: value("2026-01-01") },
        { timezone: "Nada/Nada" },
      ),
    ),
  ).toBe("internal");
});
