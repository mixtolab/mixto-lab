/**
 * Ata la revisión al publicar con el motor de forma (ADR 0177).
 *
 * Lo que afirma: sobre las columnas de un dataset, publicar marca una forma si y solo si el motor
 * la rechaza **con filas**. El motor se corre aquí aparte, con filas de cada tipo y con valores
 * propios para las variables; la revisión lo corre sin filas. Una regla del motor que solo se vea
 * con filas, una que la revisión no sepa ubicar o un problema nuevo (que no compila) dan rojo. Una
 * regla nueva que se vea sin filas la hereda la revisión sola: no hay nada que copiar.
 *
 * Las formas salen de las listas cerradas de `core`: cada tipo de columna, cada agregación, cada
 * operación de calculado y de filtro, y cada tipo de variable que un filtro admite.
 */
import type { CommonValue, Row } from "@mixto/connectors";
import {
  AGGREGATIONS,
  CALCULATED_OPS,
  DATASET_COLUMN_TYPES,
  type DatasetColumnType,
  type DatasetDefinition,
  FILTER_LIST_OPS,
  FILTER_NULL_OPS,
  FILTER_OPS,
  FILTER_RANGE_OPS,
  FILTER_SCALAR_OPS,
  FILTER_VARIABLE_TYPES,
  GRANULARITIES,
  isAppError,
  type Page,
  type PageShape,
  plainColumn,
  uuidv7,
  validatePage,
} from "@mixto/core";
import {
  compareMeasure,
  comparePeriod,
  pickRangeParam,
  planShift,
  type ShapeContext,
  type ShapeRequest,
  shapeResult,
} from "@mixto/query";
import { mockRegistry } from "@mixto/widgets/testing";
import { describe, expect, it } from "vitest";
import { checkPageReferences, type PageFacts } from "./page-references";
import { checkShape } from "./page-shape-check";

const DATASET = uuidv7();
const SETTINGS = { locale: "es", timezone: "UTC", currency: "XTS" };
const registry = mockRegistry();

const factsOf = (definition: DatasetDefinition): PageFacts => ({
  datasets: new Map([[DATASET, { published: definition }]]),
  groups: new Set(),
  pages: new Map(),
  comparisonRules: new Map(),
  models: new Map(),
  settings: SETTINGS,
});

const BOX = { x: 0, y: 0, w: 12, h: 4 };

interface Case {
  readonly compare?: Record<string, unknown>;
  readonly interactions?: readonly unknown[];
  readonly shape?: Record<string, unknown>;
  readonly slots?: Readonly<Record<string, readonly unknown[]>>;
  readonly variables?: Readonly<Record<string, unknown>>;
}

/** La página del caso, o `null` si el documento ya la rechaza. */
function pageOf(one: Case, type: string): Page | null {
  const { shape, slots = {}, variables = {}, compare, interactions } = one;
  const result = validatePage({
    schemaVersion: 3,
    title: "Ventas",
    datasets: { ventas: { id: DATASET } },
    models: {},
    variables,
    widgets: [
      {
        id: "w1",
        type,
        typeVersion: 1,
        layout: { phone: BOX, tablet: BOX, desktop: BOX },
        options: type === "kpi-card" ? { format: "currency" } : {},
        ...(interactions ? { interactions } : {}),
        data: {
          dataset: "ventas",
          params: {},
          ...(shape ? { shape } : {}),
          slots,
          ...(compare ? { compare } : {}),
        },
      },
    ],
  });
  return result.ok ? result.page : null;
}

// ── Los cuatro casos, cada uno con su ruta y su razón ─────────────────────────

describe("al publicar se revisa la forma contra las columnas reales", () => {
  const definition: DatasetDefinition = {
    parameters: [],
    columns: [
      plainColumn("venta", "decimal"),
      plainColumn("tienda", "text"),
      plainColumn("fecha", "date"),
      plainColumn("momento", "datetime"),
      plainColumn("datos", "json"),
      plainColumn("abierta", "boolean"),
    ],
    references: [],
    summaryOf: null,
  };
  /** Con un tipo de widget que no está instalado: aquí solo se miran las formas. */
  const found = (one: Case, type = "x-prueba-forma") => {
    const page = pageOf(one, type);
    if (page === null) throw new Error("the document rejects the case");
    return checkPageReferences(page, factsOf(definition), registry);
  };
  const at = "/widgets/0/data/shape";
  const fixed = (value: unknown) => ({ kind: "value", value });
  const chosen = (name: string) => ({ kind: "variable", name });
  const where = (...filters: unknown[]): Case => ({ shape: { filters } });

  it("valores incompatibles en un filtro", () => {
    expect(found(where({ field: "tienda", op: "in", value: fixed([true, "a"]) }))).toEqual([
      {
        path: `${at}/filters/0/value`,
        reason: "invalid_value",
        params: { name: "tienda", actual: "text" },
      },
    ]);
    expect(
      found(where({ field: "fecha", op: "between", value: fixed(["2026-01-01", 5]) })),
    ).toEqual([
      {
        path: `${at}/filters/0/value`,
        reason: "invalid_value",
        params: { name: "fecha", actual: "date" },
      },
    ]);
  });

  it("el mismo campo pedido con dos tipos", () => {
    const one = { field: "venta", op: "eq", value: fixed(1) };
    const other = { field: "venta", op: "eq", value: fixed(true) };
    expect(found(where(one, other))).toEqual([
      {
        path: `${at}/filters/1/value`,
        reason: "invalid_value",
        params: { name: "venta", actual: "decimal" },
      },
    ]);
  });

  it("el mismo campo de instante y de hora de reloj, que el motor solo ve al leer filas", () => {
    const from = { field: "momento", op: "gte", value: fixed("2026-01-01T00:00:00Z") };
    const to = { field: "momento", op: "lt", value: fixed("2026-02-01T00:00:00") };
    expect(found(where(from, to))).toEqual([
      {
        path: `${at}/filters/1/value`,
        reason: "invalid_value",
        params: { name: "momento", actual: "datetime" },
      },
    ]);
    // Una fecha sola vale para las dos formas, y `between` mira sus dos extremos.
    expect(found(where(from, { ...to, value: fixed("2026-02-01") }))).toEqual([]);
    const between = {
      field: "momento",
      op: "between",
      value: fixed(["2026-01-01T00:00:00", "2026-02-01T00:00:00Z"]),
    };
    expect(found(where(between)).map((p) => p.path)).toEqual([`${at}/filters/0/value`]);
  });

  it("un calculado con el nombre de una columna", () => {
    expect(
      found({ shape: { calculated: [{ name: "tienda", op: "share", field: "venta" }] } }),
    ).toEqual([
      {
        path: `${at}/calculated/0/name`,
        reason: "duplicate_field",
        params: { name: "tienda" },
      },
    ]);
  });

  it("el tipo de una columna para una medida, un calculado o el orden", () => {
    const wrong = (path: string, name: string) => [
      { path: `${at}/${path}`, reason: "wrong_type", params: { name } },
    ];
    expect(found({ shape: { measures: [{ name: "m", agg: "avg", field: "tienda" }] } })).toEqual(
      wrong("measures/0/field", "tienda"),
    );
    expect(
      found({
        shape: {
          measures: [{ name: "primera", agg: "min", field: "fecha" }],
          calculated: [{ name: "parte", op: "share", field: "primera" }],
        },
      }),
    ).toEqual(wrong("calculated/0/field", "primera"));
    expect(
      found({ shape: { calculated: [{ name: "parte", op: "share", field: "tienda" }] } }),
    ).toEqual(wrong("calculated/0/field", "tienda"));
    expect(
      found({
        shape: {
          calculated: [{ name: "r", op: "ratio", numerator: "venta", denominator: "fecha" }],
        },
      }),
    ).toEqual(wrong("calculated/0/denominator", "fecha"));
    expect(found({ shape: { sort: [{ field: "datos", direction: "asc" }] } })).toEqual(
      wrong("sort/0/field", "datos"),
    );
  });

  it("todas las medidas que fallan salen juntas", () => {
    const measures = ["avg", "sum"].map((agg) => ({ name: agg, agg, field: "tienda" }));
    expect(found({ shape: { measures } }).map((p) => p.path)).toEqual([
      `${at}/measures/0/field`,
      `${at}/measures/1/field`,
    ]);
  });

  it("cada candidato de una variable de campo, en el orden y en una ranura", () => {
    const variables = {
      metrica: {
        type: "field",
        choices: [{ field: "venta" }, { field: "datos" }],
        default: "venta",
      },
    };
    expect(
      found({ variables, shape: { sort: [{ field: chosen("metrica"), direction: "asc" }] } }),
    ).toEqual([
      {
        path: `${at}/sort/0/field`,
        reason: "wrong_type",
        params: { name: "datos", variable: "metrica" },
      },
    ]);
    // La ranura de la tarjeta pide un número: el segundo candidato no lo es.
    const slot = found({ variables, slots: { value: [chosen("metrica")] } }, "kpi-card");
    expect(slot.filter((p) => p.reason === "wrong_column_type")).toMatchObject([
      { path: "/widgets/0/data/slots/value/0", params: { name: "datos", actual: "json" } },
    ]);
  });

  it("el tipo que llega a una ranura es el que entrega el motor", () => {
    const [problem] = found(
      {
        shape: { calculated: [{ name: "parte", op: "share", field: "venta" }] },
        slots: { value: ["parte", "tienda"] },
      },
      "kpi-card",
    ).filter((p) => p.reason === "wrong_column_type");
    expect(problem?.params).toMatchObject({ name: "tienda", actual: "text" });
  });

  describe("comparar contra otra medida", () => {
    const against = (field: string) => ({ against: { kind: "measure", field } });
    const comparing = (one: Case, field: string) => {
      const page = pageOf({ ...one, compare: against(field) }, "x-prueba-forma");
      if (page === null) throw new Error("the document rejects the case");
      return checkPageReferences(page, factsOf(definition), registry);
    };
    const path = "/widgets/0/data/compare";
    /** Dos medidas del dataset: así queda una contra la que comparar la otra. */
    const measures = {
      shape: {
        measures: [
          { name: "total", agg: "sum", field: "venta" },
          { name: "filas", agg: "count_rows" },
        ],
      },
      slots: { value: ["total"], more: ["filas"] },
    };

    it("contra una columna que no es un número no se publica", () => {
      expect(comparing({ slots: { s: ["venta"] } }, "tienda")).toEqual([
        {
          path: `${path}/against/field`,
          reason: "against_not_numeric",
          params: { name: "tienda" },
        },
      ]);
      expect(comparing(measures, "filas")).toEqual([]);
    });

    it("sin otra medida numérica que comparar no se publica", () => {
      const alone = { shape: { measures: [measures.shape.measures[0]] }, slots: { s: ["total"] } };
      expect(comparing(alone, "total")).toEqual([
        { path, reason: "nothing_to_compare", params: {} },
      ]);
    });

    it("lo que viaja por una interacción también se compara, como al mirar", () => {
      // `total` no está en ninguna ranura: viaja porque es el punto que pasa la interacción.
      const one = {
        shape: measures.shape,
        slots: { value: ["filas"] },
        compare: against("filas"),
      };
      const open = (field: string) => [
        {
          on: "open",
          action: "open_page",
          page: uuidv7(),
          pass: { p: { kind: "point", field } },
        },
      ];
      const reasons = (field: string) => {
        const page = pageOf({ ...one, interactions: open(field) }, "x-prueba-forma");
        if (page === null) throw new Error("the document rejects the case");
        return checkPageReferences(page, factsOf(definition), registry)
          .map((p) => p.reason)
          .filter((reason) => reason !== "unknown_page");
      };
      expect(reasons("total")).toEqual([]);
      expect(reasons("filas")).toEqual(["nothing_to_compare"]);
    });

    it("cada candidato de una variable de campo deja algo que comparar", () => {
      const one = {
        variables: {
          m: { type: "field", choices: [{ field: "total" }, { field: "filas" }], default: "total" },
        },
        shape: measures.shape,
        slots: { value: [chosen("m")] },
      };
      expect(comparing(one, "filas").map((p) => p.reason)).toEqual(["nothing_to_compare"]);
    });
  });

  describe("una misma variable en varios filtros", () => {
    const filterBy = (field: string, op = "eq") => ({ field, op, value: chosen("v") });
    /** Un widget por columna, todos filtrando con la variable `v`. */
    const across = (variable: Record<string, unknown>, ...fields: string[]) => {
      const result = validatePage({
        schemaVersion: 1,
        title: "Ventas",
        datasets: { ventas: { id: DATASET } },
        variables: { v: variable },
        widgets: fields.map((field, i) => {
          const box = { ...BOX, y: i * BOX.h };
          return {
            id: `w${i}`,
            type: "x-prueba-forma",
            typeVersion: 1,
            layout: { phone: box, tablet: box, desktop: box },
            options: {},
            data: {
              dataset: "ventas",
              params: {},
              shape: { filters: [filterBy(field)] },
              slots: {},
            },
          };
        }),
      });
      if (!result.ok) throw new Error(JSON.stringify(result.problems));
      return checkPageReferences(result.page, factsOf(definition), registry);
    };
    const text = { type: "text", default: null };

    it("sobre columnas sin ningún valor en común no se publica, aunque sean de dos widgets", () => {
      expect(across(text, "venta", "tienda", "fecha")).toEqual([
        {
          path: "/widgets/2/data/shape/filters/0/value",
          reason: "no_common_value",
          params: { name: "fecha", actual: "date", variable: "v" },
        },
      ]);
    });

    it("dentro de una misma forma se revisa igual", () => {
      expect(
        found({
          variables: { v: text },
          shape: { filters: [filterBy("venta"), filterBy("fecha")] },
        }).map((p) => `${p.reason} ${p.path}`),
      ).toEqual([`no_common_value ${at}/filters/1/value`]);
    });

    it("pasa si algún valor sirve a todas", () => {
      expect(across(text, "venta", "tienda")).toEqual([]);
      expect(across(text, "fecha", "momento", "tienda")).toEqual([]);
      expect(across({ type: "date", default: null }, "fecha", "momento")).toEqual([]);
    });

    it("una lista vale igual para `in` que para `between`", () => {
      const list = { type: "list", itemType: "text", default: null };
      expect(
        found({
          variables: { v: list },
          shape: { filters: [filterBy("fecha", "in"), filterBy("momento", "between")] },
        }),
      ).toEqual([]);
    });

    it("una columna que no admite ningún valor sale una vez, con su razón", () => {
      expect(across(text, "venta", "abierta").map((p) => p.reason)).toEqual(["invalid_value"]);
    });
  });

  describe("un filtro por una variable", () => {
    const filtering = (field: string, variable: Record<string, unknown>, op = "eq") =>
      found({
        variables: { v: variable },
        shape: { filters: [{ field, op, value: chosen("v") }] },
      }).map((p) => `${p.reason} ${p.path} ${p.params.variable}`);
    const refused = (reason: string) => [`${reason} ${at}/filters/0/value v`];

    it("se rechaza si ningún valor de su tipo sirve a la columna", () => {
      expect(filtering("venta", { type: "boolean", default: null })).toEqual(
        refused("invalid_value"),
      );
      // Sobre `json` el motor no compara: ningún valor sirve.
      expect(filtering("datos", { type: "text", default: null })).toEqual(refused("wrong_type"));
      expect(filtering("abierta", { type: "text", default: null })).toEqual(
        refused("invalid_value"),
      );
    });

    it("pasa si algún valor sirve", () => {
      for (const field of ["tienda", "venta", "fecha", "momento"]) {
        expect(filtering(field, { type: "text", default: null })).toEqual([]);
      }
      expect(filtering("momento", { type: "date_range", default: null }, "between")).toEqual([]);
    });

    it("con un valor por defecto escrito, ese tiene que servir: es el que se ve al abrir", () => {
      expect(filtering("venta", { type: "text", default: "mucho" })).toEqual(
        refused("invalid_value"),
      );
      expect(filtering("venta", { type: "text", default: "10.5" })).toEqual([]);
    });
  });

  describe("comparar contra otro período", () => {
    const range = (name: string, column: string | null) => ({
      name,
      label: null,
      required: false,
      type: "date_range" as const,
      default: {
        kind: "relative" as const,
        preset: "this_month" as const,
        days: null,
        previous: false,
      },
      validation: { maxDays: null },
      column,
    });
    const withParameters = (parameters: DatasetDefinition["parameters"]): DatasetDefinition => ({
      ...definition,
      parameters,
    });
    const byDay = withParameters([range("periodo", "fecha")]);
    const previous = { against: { kind: "previous_period" } };
    const total = { name: "total", agg: "sum", field: "venta" };
    const reviewing = (one: Case, over: DatasetDefinition = byDay) => {
      // La ranura lleva la medida: lo que se compara es lo que el widget dibuja.
      const page = pageOf({ compare: previous, slots: { s: ["total"] }, ...one }, "x-prueba-forma");
      if (page === null) throw new Error("the document rejects the case");
      return checkPageReferences(page, factsOf(over), registry);
    };
    const path = "/widgets/0/data/compare";
    const daily = { shape: { groupBy: ["fecha"], measures: [total] } };

    it("sin un parámetro de rango de fechas no se publica", () => {
      expect(reviewing(daily, withParameters([]))).toEqual([
        { path, reason: "range_param_missing", params: {} },
      ]);
    });

    it("con dos rangos y sin decir cuál no se publica; si lo dice, sí", () => {
      const two = withParameters([range("periodo", "fecha"), range("alta", "fecha")]);
      expect(reviewing(daily, two)).toEqual([
        { path, reason: "range_param_ambiguous", params: { names: ["periodo", "alta"] } },
      ]);
      expect(reviewing({ ...daily, compare: { ...previous, rangeParam: "periodo" } }, two)).toEqual(
        [],
      );
    });

    it("un `rangeParam` que no es un rango sale una sola vez, con su razón de siempre", () => {
      expect(reviewing({ ...daily, compare: { ...previous, rangeParam: "otro" } })).toEqual([
        { path: `${path}/rangeParam`, reason: "unknown_parameter", params: { name: "otro" } },
      ]);
    });

    it("la fecha por la que agrupa tiene que ser la que filtra el rango", () => {
      expect(reviewing(daily)).toEqual([]);
      expect(reviewing({ shape: { groupBy: ["momento"], measures: [total] } })).toEqual([
        {
          path,
          reason: "date_dimension_not_range",
          params: { name: "momento", column: "fecha" },
        },
      ]);
      expect(reviewing(daily, withParameters([range("periodo", null)]))).toEqual([
        { path, reason: "date_dimension_unproven", params: { name: "fecha" } },
      ]);
      expect(reviewing({ shape: { groupBy: ["fecha", "momento"], measures: [total] } })).toEqual([
        { path, reason: "date_dimension_ambiguous", params: { names: ["fecha", "momento"] } },
      ]);
    });

    it("un filtro sobre una fecha recortaría el otro período, también por una variable", () => {
      const filtered = (value: unknown, variables: Record<string, unknown> = {}) =>
        reviewing({
          variables,
          shape: { ...daily.shape, filters: [{ field: "fecha", op: "gte", value }] },
        });
      const refused = [{ path, reason: "date_filter_not_comparable", params: { field: "fecha" } }];
      expect(filtered(fixed("2026-01-01"))).toEqual(refused);
      expect(filtered(chosen("desde"), { desde: { type: "date", default: null } })).toEqual(
        refused,
      );
      // Sobre otra columna, el filtro no toca el período.
      expect(
        reviewing({
          shape: { ...daily.shape, filters: [{ field: "tienda", op: "eq", value: fixed("a") }] },
        }),
      ).toEqual([]);
    });

    it("sin ninguna medida numérica no hay nada que comparar", () => {
      expect(reviewing({ shape: { groupBy: ["tienda"] }, slots: { s: ["tienda"] } })).toEqual([
        { path, reason: "nothing_to_compare", params: {} },
      ]);
    });

    it("cada alineación y la variable de comparación se revisan igual", () => {
      const missing = [{ path, reason: "range_param_missing", params: {} }];
      for (const against of [
        { kind: "previous_year" },
        { kind: "shift", amount: 7, unit: "day" },
        { kind: "variable", name: "contra" },
      ]) {
        expect(
          reviewing(
            {
              ...daily,
              compare: { against },
              variables: { contra: { type: "comparison", default: null } },
            },
            withParameters([]),
          ),
        ).toEqual(missing);
      }
    });
  });

  it("un rechazo del motor que no se puede ubicar sale igual, sobre la forma", () => {
    const page = pageOf({}, "x-prueba-forma");
    if (page === null) throw new Error("invalid page");
    // Una ranura que nombra un campo que no está: al publicar lo ataja antes la revisión de
    // columnas. Aquí sirve de rechazo que ninguna parte de la forma explica.
    const checked = checkShape(
      page,
      { shape: {}, slots: { value: ["nada"] } },
      { columns: definition.columns, parameters: [], settings: SETTINGS, keep: [] },
      ["data"],
    );
    expect(checked).toEqual({
      problems: [
        {
          path: ["data", "shape"],
          reason: "shape_not_applicable",
          params: { problem: "unknown_field", name: "nada" },
        },
      ],
      applied: [],
      uses: [],
      rowForms: [],
    });
  });

  it("un orden no carga con una falla que está antes, en la agrupación", () => {
    const page = pageOf({}, "x-prueba-forma");
    if (page === null) throw new Error("invalid page");
    // Agrupar por un nombre repetido: al publicar lo ataja la revisión de columnas. Aquí sirve de
    // rechazo de la agrupación, que con el orden puesto fallaría igual.
    const checked = checkShape(
      page,
      { shape: { groupBy: ["venta"], sort: [{ field: "venta", direction: "asc" }] }, slots: {} },
      {
        columns: [plainColumn("venta", "decimal"), plainColumn("venta", "decimal")],
        parameters: [],
        settings: SETTINGS,
        keep: [],
      },
      ["data"],
    );
    expect(checked.problems).toEqual([
      {
        path: ["data", "shape"],
        reason: "shape_not_applicable",
        params: { problem: "ambiguous_field", name: "venta" },
      },
    ]);
  });
});

// ── La prueba que ata la revisión con el motor ─────────────────────────────────────────

const columnOf = (type: DatasetColumnType) => `c_${type}`;
const COLUMNS = DATASET_COLUMN_TYPES.map((type) => ({ name: columnOf(type), type }));
const DEFINITION: DatasetDefinition = {
  parameters: [],
  columns: COLUMNS.map((c) => plainColumn(c.name, c.type)),
  references: [],
  summaryOf: null,
};

/** Dos o tres valores de cada tipo, entre ellos los que el corpus filtra por igualdad. */
const cells = (instant: boolean): Record<DatasetColumnType, readonly CommonValue[]> => {
  const z = instant ? "Z" : "";
  return {
    text: ["a", "1", "zzz"],
    integer: [0, 1, 99],
    decimal: ["0", "1", "99.5"],
    float: [0, 1, 99.5],
    boolean: [false, true],
    date: ["0001-01-01", "2026-01-02", "9999-12-31"],
    datetime: [`0001-01-01T00:00:00${z}`, `2026-01-02T10:00:00${z}`, `9999-12-31T23:59:59${z}`],
    time: ["00:00:00", "10:00:00", "23:59:59"],
    json: [{ a: 1 }, { a: 2 }],
    binary: ["AQ==", "Ag=="],
  };
};

function rowsOf(instant: boolean): Row[] {
  const values = cells(instant);
  const filled = [0, 1, 2].map((i) =>
    COLUMNS.map((c) => values[c.type][Math.min(i, values[c.type].length - 1)] ?? null),
  );
  return [...filled, COLUMNS.map(() => null)];
}
/** Una fuente entrega instantes o horas de reloj, no las dos: son dos datasets posibles. */
const WORLDS: readonly (readonly Row[])[] = [rowsOf(true), rowsOf(false)];

const LITERALS = [
  0,
  1.5,
  "1",
  "-2.50",
  "a",
  "",
  true,
  "2026-01-02",
  "10:00:00",
  "2026-01-02T10:00:00Z",
  "2026-01-02T10:00:00",
] as const;

/** Lo que una persona podría elegir. No es la lista de la revisión: tiene la suya. */
const TYPED_TEXTS = [
  "x",
  "7",
  "-3.5",
  "2027-05-05",
  "23:59:59",
  "2027-05-05T01:02:03Z",
  "2027-05-05T01:02:03",
];
function chosenValues(type: string, itemType: string, op: string): readonly unknown[] {
  switch (type) {
    case "text":
    case "choice":
      return TYPED_TEXTS;
    case "number":
      return [2, -2.5];
    case "boolean":
      return [true, false];
    case "date":
      return ["2027-05-05"];
    case "granularity":
      return GRANULARITIES;
    case "date_range":
      return [["2027-01-01", "2027-12-31"]];
    default: {
      const items: readonly unknown[] = itemType === "number" ? [2, -2.5] : TYPED_TEXTS;
      return items.map((v) => (op === "between" ? [v, v] : [v]));
    }
  }
}

const scalarOps: readonly string[] = FILTER_SCALAR_OPS;
const listOps: readonly string[] = FILTER_LIST_OPS;
const ALL_OPS: readonly string[] = FILTER_OPS;

/** Los primeros N, con y sin la fila del resto (`rest` sin medidas lo rechaza el documento). */
const LIMITS = [
  { count: 1, rest: false },
  { count: 1, rest: true },
] as const;

/** Una fórmula nombra distinto una columna del dataset y un campo de la forma. */
const twice = (field: string) => ({
  kind: "call",
  fn: "add",
  args: [field, field].map((name) => ({
    kind: field.startsWith("c_") ? "column" : "measure",
    name,
  })),
});
const calculatedOn = (name: string, op: (typeof CALCULATED_OPS)[number], field: string) => {
  switch (op) {
    case "ratio":
      return { name, op, numerator: field, denominator: field };
    case "formula":
      return { name, op, formula: twice(field) };
    default:
      return { name, op, field };
  }
};

function* corpus(): Generator<Case> {
  const fixed = (value: unknown) => ({ kind: "value", value });
  for (const column of COLUMNS) {
    const field = column.name;
    // Medidas, solas y bajo cada calculado y cada orden.
    for (const agg of AGGREGATIONS) {
      const m = agg === "count_rows" ? { name: "m", agg } : { name: "m", agg, field };
      yield { shape: { measures: [m] } };
      // Los primeros N, con y sin la fila del resto, agrupando por la columna y bajo cada calculado.
      for (const limit of LIMITS) {
        yield { shape: { groupBy: [columnOf("text")], measures: [m], limit } };
        yield {
          shape: {
            groupBy: [columnOf("text")],
            measures: [m],
            sort: [{ field: "m", direction: "desc" }],
            limit,
          },
        };
        for (const op of CALCULATED_OPS) {
          yield {
            shape: {
              groupBy: [columnOf("text")],
              measures: [m],
              calculated: [calculatedOn("c", op, "m")],
              limit,
            },
          };
        }
      }
      yield { shape: { measures: [m], sort: [{ field: "m", direction: "asc" }] } };
      for (const op of CALCULATED_OPS) {
        yield { shape: { measures: [m], calculated: [calculatedOn("c", op, "m")] } };
      }
    }
    // Agrupar por cada tipo, solo, ordenando por la agrupación y cortando.
    for (const limit of LIMITS) yield { shape: { groupBy: [field], limit } };
    // Sin agrupar: cortar las filas ordenadas por la columna.
    yield { shape: { sort: [{ field, direction: "asc" }], limit: { count: 1, rest: false } } };
    yield { shape: { groupBy: [field] } };
    yield { shape: { groupBy: [field], sort: [{ field, direction: "desc" }] } };
    // Sin agrupar: cada calculado sobre la columna, solo y encadenado, y su orden.
    yield { shape: { sort: [{ field, direction: "asc" }] } };
    for (const op of CALCULATED_OPS) {
      yield { shape: { calculated: [calculatedOn("c", op, field)] } };
      yield {
        shape: {
          calculated: [
            calculatedOn("c", op, columnOf("integer")),
            { name: "d", op: "ratio", numerator: "c", denominator: field },
          ],
        },
      };
      // Un calculado con el nombre de una columna.
      if (field !== columnOf("integer")) {
        yield { shape: { calculated: [calculatedOn(field, op, columnOf("integer"))] } };
      }
    }
    // Contra otra medida: cada columna contra cada otra, sin agrupar y agrupando.
    for (const other of COLUMNS) {
      const compare = { against: { kind: "measure", field: other.name } };
      yield { slots: { s: [field] }, compare };
      yield { shape: { groupBy: [other.name] }, slots: { s: [field] }, compare };
    }
    // Y sobre cada agregación: contra sí misma, contra otra medida y sin nada más que comparar.
    for (const agg of AGGREGATIONS) {
      const m = agg === "count_rows" ? { name: "m", agg } : { name: "m", agg, field };
      for (const against of ["m", "filas"]) {
        yield {
          shape: { measures: [m, { name: "filas", agg: "count_rows" }] },
          slots: { s: ["m", "filas"] },
          compare: { against: { kind: "measure", field: against } },
        };
      }
      yield {
        shape: { measures: [m] },
        slots: { s: ["m"] },
        compare: { against: { kind: "measure", field: "m" } },
      };
    }
    // Una misma variable sobre dos columnas.
    for (const other of COLUMNS.filter((c) => c.name !== field)) {
      for (const itemType of ["", "text", "number"]) {
        const op = itemType === "" ? "eq" : "in";
        const value = { kind: "variable", name: "v" };
        yield {
          variables: {
            v:
              itemType === ""
                ? { type: "text", default: null }
                : { type: "list", itemType, default: null },
          },
          shape: {
            filters: [
              { field, op, value },
              { field: other.name, op, value },
            ],
          },
        };
      }
    }
    // Una variable de campo con candidatos de dos tipos.
    for (const other of COLUMNS.filter((c) => c.name !== field)) {
      yield {
        variables: {
          v: { type: "field", choices: [{ field }, { field: other.name }], default: field },
        },
        shape: { sort: [{ field: { kind: "variable", name: "v" }, direction: "asc" }] },
      };
    }
    // Cada operación de filtro con cada literal, y las listas que los mezclan de a dos.
    for (const op of FILTER_NULL_OPS) yield { shape: { filters: [{ field, op }] } };
    for (const value of LITERALS) {
      for (const op of scalarOps)
        yield { shape: { filters: [{ field, op, value: fixed(value) }] } };
      for (const second of LITERALS) {
        for (const op of [...listOps, ...FILTER_RANGE_OPS]) {
          yield { shape: { filters: [{ field, op, value: fixed([value, second]) }] } };
        }
        // El mismo campo pedido dos veces.
        yield {
          shape: {
            filters: [
              { field, op: "gte", value: fixed(value) },
              { field, op: "lte", value: fixed(second) },
            ],
          },
        };
      }
    }
    // Un filtro por cada tipo de variable que su operación admite.
    for (const [kind, types] of Object.entries(FILTER_VARIABLE_TYPES)) {
      const op = kind === "scalar" ? "eq" : kind === "list" ? "in" : "between";
      for (const type of types) {
        for (const itemType of type === "list" ? ["text", "number"] : [""]) {
          yield {
            variables: {
              v: {
                type,
                default: null,
                ...(itemType === "" ? {} : { itemType }),
              },
            },
            shape: { filters: [{ field, op, value: { kind: "variable", name: "v" } }] },
          };
        }
      }
    }
  }
}

const FORMULAS: ShapeContext["formulas"] = {
  today: "2026-01-02",
  weekStart: 1,
  columns: Object.fromEntries(COLUMNS.map(({ name }) => [name, { magnitude: null }])),
  variables: {},
};

const DATASET_MEASURES = new Set(
  DEFINITION.columns.filter((c) => c.role === "measure").map((c) => c.name),
);

/**
 * Si el motor aplica la forma sobre esas filas, con esos valores elegidos; y, si compara contra
 * otra medida, si el motor de comparación también.
 */
function applies(
  request: ShapeRequest,
  rows: readonly Row[],
  context: Pick<ShapeContext, "variables" | "fields">,
): boolean {
  const result = { columns: COLUMNS, rows, truncated: false };
  const against = request.compare?.against;
  const settings = { ...SETTINGS, formulas: FORMULAS };
  try {
    shapeResult(result, request, { ...settings, ...context });
    if (against?.kind === "measure" && against.field !== undefined) {
      compareMeasure(
        {
          request,
          context: { ...settings, ...context },
          datasetMeasures: DATASET_MEASURES,
          rangeColumn: null,
          path: "",
        },
        result,
        against.field,
      );
    }
    return true;
  } catch (error) {
    const refused = ["shape_not_applicable", "comparison_not_applicable"];
    if (!isAppError(error) || !refused.includes(String(error.details.reason))) throw error;
    return false;
  }
}

/**
 * El motor aplica la forma si hay un dataset (`WORLDS`) en que lo hace con cada candidato de las
 * variables de campo y con algún valor de las variables de filtro.
 */
function engineAccepts(page: Page, one: Case): boolean {
  const data = page.widgets[0]?.data;
  if (!data) throw new Error("no data");
  const shape: PageShape | undefined = data.shape;
  const request: ShapeRequest = {
    ...(shape ? { shape } : {}),
    slots: data.slots,
    ...(data.compare ? { compare: data.compare } : {}),
  };
  const declared = Object.entries(page.variables);
  const fields = declared.flatMap(([name, v]) =>
    v.type === "field" ? [{ name, choices: v.choices.map((c) => c.field) }] : [],
  );
  const filtering = shape?.filters?.find((f) => "value" in f && f.value.kind === "variable");
  const values = declared.flatMap(([name, v]) =>
    v.type === "field" || filtering === undefined
      ? []
      : chosenValues(v.type, v.type === "list" ? v.itemType : "", filtering.op).map((value) => ({
          [name]: value,
        })),
  );
  const [field] = fields;
  const rounds =
    field === undefined
      ? [{}]
      : field.choices.map((value) => ({ [field.name]: { value, choices: field.choices } }));
  expect(Object.keys(one.variables ?? {}).length).toBeLessThanOrEqual(1);
  return WORLDS.some((rows) =>
    rounds.every((chosen) =>
      (values.length === 0 ? [{}] : values).some((variables) =>
        applies(request, rows, { variables, fields: chosen }),
      ),
    ),
  );
}

describe("la revisión al publicar y el motor de forma dicen lo mismo", () => {
  const verdicts = [...corpus()].flatMap((one) => {
    const page = pageOf(one, "x-prueba-forma");
    if (page === null) return [];
    const problems = checkPageReferences(page, factsOf(DEFINITION), registry).filter(
      (p) => p.reason !== "unknown_column",
    );
    return [{ one, problems, engine: engineAccepts(page, one) }];
  });

  it("publicar marca una forma si y solo si el motor la rechaza con filas", () => {
    const apart = verdicts
      .filter((v) => (v.problems.length === 0) !== v.engine)
      .map((v) => ({ ...v.one, problems: v.problems, engine: v.engine }));
    expect({ count: apart.length, first: apart.slice(0, 5) }).toEqual({ count: 0, first: [] });
  });

  it("cada rechazo sale con su ruta: ninguno se queda sin ubicar", () => {
    const loose = verdicts.filter((v) =>
      v.problems.some((p) => p.reason === "shape_not_applicable"),
    );
    expect(loose.slice(0, 5).map((v) => v.one)).toEqual([]);
    const paths = verdicts.flatMap((v) => v.problems.map((p) => p.path));
    expect(
      paths.filter(
        (p) =>
          !/^\/widgets\/0\/data\/(compare(\/against\/field)?|shape\/(filters\/\d+\/value|measures\/\d+\/field|calculated\/\d+\/(name|field|numerator|denominator|formula)|sort\/\d+\/field))$/.test(
            p,
          ),
      ),
    ).toEqual([]);
  });

  it("el corpus tiene lo que dice: los dos lados, cada razón y cada lista cerrada", () => {
    const accepted = verdicts.filter((v) => v.engine).length;
    // Cruzando tipos, la mayoría de las formas no sirve.
    expect(accepted).toBeGreaterThan(verdicts.length / 10);
    expect(verdicts.length - accepted).toBeGreaterThan(verdicts.length / 5);
    expect([...new Set(verdicts.flatMap((v) => v.problems.map((p) => p.reason)))].sort()).toEqual([
      "against_not_numeric",
      "duplicate_field",
      "formula_wrong_type",
      "invalid_value",
      "no_common_value",
      "nothing_to_compare",
      "wrong_type",
    ]);
    const shapes = verdicts.flatMap((v) => (v.one.shape ? [v.one.shape as PageShape] : []));
    expect(new Set(shapes.flatMap((s) => s.measures?.map((m) => m.agg) ?? []))).toEqual(
      new Set(AGGREGATIONS),
    );
    expect(new Set(shapes.flatMap((s) => s.filters?.map((f) => f.op) ?? []))).toEqual(
      new Set(ALL_OPS),
    );
    expect(new Set(shapes.flatMap((s) => s.calculated?.map((c) => c.op) ?? []))).toEqual(
      new Set(CALCULATED_OPS),
    );
    // `limit`, con y sin la fila del resto, agrupando y sin agrupar, y bajo cada calculado.
    const limited = shapes.filter((s) => s.limit !== undefined);
    expect({
      rest: new Set(limited.map((s) => s.limit?.rest)),
      grouped: new Set(limited.map((s) => s.groupBy !== undefined)),
      calculated: new Set(limited.flatMap((s) => s.calculated?.map((c) => c.op) ?? [])),
    }).toEqual({
      rest: new Set([false, true]),
      grouped: new Set([false, true]),
      calculated: new Set(CALCULATED_OPS),
    });
    const variableTypes = verdicts.flatMap((v) =>
      Object.values(v.one.variables ?? {}).map((x) => (x as { type: string }).type),
    );
    expect(new Set(variableTypes)).toEqual(
      new Set(["field", ...Object.values(FILTER_VARIABLE_TYPES).flat()]),
    );
  });
});

// ── En toda la página: una columna `datetime` entrega una sola forma de fila ───────────

/**
 * Dos lectores de la misma columna `datetime`, cada uno con un filtro: en dos widgets, en dos alias
 * del mismo dataset, en el resultado principal y uno extra de un widget, o con una variable de texto
 * de valor escrito en el segundo. La fuente entrega instantes o horas de reloj, no las dos: lo que
 * cada lector admite solo no alcanza.
 */
const PLACEMENTS = ["widgets", "aliases", "extra", "variable"] as const;
const ROW_FORM_VALUES: readonly string[] = LITERALS.flatMap((value) =>
  typeof value === "string" ? [value] : [],
);

function twoReaders(
  placement: (typeof PLACEMENTS)[number],
  first: string,
  second: string,
  datasets: { readonly a: string; readonly b: string } = { a: DATASET, b: DATASET },
): Page | null {
  const where = (value: unknown) => ({
    filters: [{ field: columnOf("datetime"), op: "gte", value }],
  });
  const fixed = (value: string) => ({ kind: "value", value });
  const box = (y: number) => ({ x: 0, y, w: 12, h: 4 });
  const widget = (id: string, y: number, alias: string, shape: unknown, extra?: unknown) => ({
    id,
    type: "x-prueba-forma",
    typeVersion: 1,
    layout: { phone: box(y), tablet: box(y), desktop: box(y) },
    options: {},
    data: {
      dataset: alias,
      params: {},
      shape,
      slots: {},
      ...(extra === undefined ? {} : { extra: { otro: { shape: extra, slots: {} } } }),
    },
  });
  const one = where(fixed(first));
  const other = where(placement === "variable" ? { kind: "variable", name: "v" } : fixed(second));
  const result = validatePage({
    schemaVersion: 1,
    title: "Ventas",
    datasets:
      placement === "aliases"
        ? { a: { id: datasets.a }, b: { id: datasets.b } }
        : { a: { id: datasets.a } },
    variables: placement === "variable" ? { v: { type: "text", default: second } } : {},
    widgets:
      placement === "extra"
        ? [widget("w1", 0, "a", one, other)]
        : [widget("w1", 0, "a", one), widget("w2", 4, placement === "aliases" ? "b" : "a", other)],
  });
  return result.ok ? result.page : null;
}

/** El motor aplica cada resultado de la página sobre las filas de un mismo dataset (`WORLDS`). */
function pageEngineAccepts(page: Page): boolean {
  const variables = Object.fromEntries(
    Object.entries(page.variables).flatMap(([name, v]) =>
      v.type === "text" ? [[name, v.default]] : [],
    ),
  );
  const results = page.widgets.flatMap((w) =>
    w.data ? [w.data, ...Object.values(w.data.extra ?? {})] : [],
  );
  return WORLDS.some((rows) =>
    results.every((r) =>
      applies({ ...(r.shape ? { shape: r.shape } : {}), slots: r.slots }, rows, {
        variables,
        fields: {},
      }),
    ),
  );
}

describe("en toda la página, una columna `datetime` entrega una sola forma de fila", () => {
  const verdicts = PLACEMENTS.flatMap((placement) =>
    ROW_FORM_VALUES.flatMap((first) =>
      ROW_FORM_VALUES.flatMap((second) => {
        const page = twoReaders(placement, first, second);
        if (page === null) return [];
        const problems = checkPageReferences(page, factsOf(DEFINITION), registry);
        return [{ placement, first, second, problems, engine: pageEngineAccepts(page) }];
      }),
    ),
  );

  it("publicar marca la página si y solo si el motor la rechaza con las filas de un dataset", () => {
    const apart = verdicts.filter((v) => (v.problems.length === 0) !== v.engine);
    expect({ count: apart.length, first: apart.slice(0, 5) }).toEqual({ count: 0, first: [] });
  });

  it("en cada lugar hay páginas que solo el cruce rechaza, con su ruta y su razón", () => {
    for (const placement of PLACEMENTS) {
      const crossed = verdicts.filter(
        (v) =>
          v.placement === placement &&
          !v.engine &&
          v.problems.length === 1 &&
          v.problems[0]?.reason === "invalid_value",
      );
      const accepted = verdicts.filter((v) => v.placement === placement && v.engine);
      expect({ placement, crossed: crossed.length > 0, accepted: accepted.length > 0 }).toEqual({
        placement,
        crossed: true,
        accepted: true,
      });
    }
    const instant = "2026-01-02T10:00:00Z";
    const clock = "2026-01-02T10:00:00";
    const page = twoReaders("widgets", instant, clock);
    if (page === null) throw new Error("the document rejects the case");
    expect(checkPageReferences(page, factsOf(DEFINITION), registry)).toEqual([
      {
        path: "/widgets/1/data/shape/filters/0/value",
        reason: "invalid_value",
        params: { name: columnOf("datetime"), actual: "datetime" },
      },
    ]);
  });

  it("dos datasets distintos entregan cada uno su forma: no se cruzan", () => {
    const other = uuidv7();
    const page = twoReaders("aliases", "2026-01-02T10:00:00Z", "2026-01-02T10:00:00", {
      a: DATASET,
      b: other,
    });
    if (page === null) throw new Error("the document rejects the case");
    const facts: PageFacts = {
      ...factsOf(DEFINITION),
      datasets: new Map([
        [DATASET, { published: DEFINITION }],
        [other, { published: DEFINITION }],
      ]),
    };
    expect(checkPageReferences(page, facts, registry)).toEqual([]);
  });
});

// ── Contra otro período: la misma prueba, con los parámetros de rango del dataset ──────

/** El rango actual de la prueba y, por `previous_period`, el que se compara: diciembre. */
const JANUARY = { from: "2026-01-01", to: "2026-01-31" };

/** Dos filas de cada lado, con las fechas dentro de su período: aquí no se prueban filas sueltas. */
function periodRows(instant: boolean, month: string): Row[] {
  const z = instant ? "Z" : "";
  const byType = (day: string, i: number): Record<DatasetColumnType, CommonValue> => ({
    text: ["a", "b"][i] ?? null,
    integer: i + 1,
    decimal: String(i + 1),
    float: i + 1.5,
    boolean: i === 0,
    date: `${month}-${day}`,
    datetime: `${month}-${day}T10:00:00${z}`,
    time: `1${i}:00:00`,
    json: { a: i },
    binary: ["AQ==", "Ag=="][i] ?? null,
  });
  return ["02", "15"].map((day, i) => COLUMNS.map((c) => byType(day, i)[c.type]));
}
const PERIOD_WORLDS = [true, false].map((instant) => ({
  current: periodRows(instant, "2026-01"),
  comparison: periodRows(instant, "2025-12"),
}));

const rangeOf = (name: string, column: string | null) => ({
  name,
  label: null,
  required: false,
  type: "date_range" as const,
  default: {
    kind: "relative" as const,
    preset: "this_month" as const,
    days: null,
    previous: false,
  },
  validation: { maxDays: null },
  column,
});
/** Sin rango, con su columna de fecha, de instante o sin decir, y con dos rangos. */
const RANGES: readonly DatasetDefinition["parameters"][] = [
  [],
  [rangeOf("periodo", columnOf("date"))],
  [rangeOf("periodo", columnOf("datetime"))],
  [rangeOf("periodo", null)],
  [rangeOf("periodo", columnOf("date")), rangeOf("alta", columnOf("date"))],
];

/** Un valor que cada tipo de columna admite en un filtro. */
const TYPED: Partial<Record<DatasetColumnType, unknown>> = {
  text: "a",
  integer: 1,
  decimal: "1",
  float: 1.5,
  boolean: true,
  date: "2026-01-02",
  datetime: "2026-01-02T10:00:00Z",
  time: "10:00:00",
};

function* periodCorpus(): Generator<Case> {
  const sum = { name: "m", agg: "sum", field: columnOf("integer") };
  const shapes: Record<string, unknown>[] = [
    { measures: [sum] },
    { groupBy: [columnOf("date"), columnOf("datetime")], measures: [sum] },
  ];
  for (const { name: field, type } of COLUMNS) {
    shapes.push({ groupBy: [field] }, { groupBy: [field], measures: [sum] });
    const value = TYPED[type];
    if (value !== undefined) {
      shapes.push({
        measures: [sum],
        filters: [{ field, op: "eq", value: { kind: "value", value } }],
      });
    }
  }
  const variable = (type: string) => ({ v: { type, default: null } });
  for (const against of [{ kind: "previous_period" }, { kind: "variable", name: "contra" }]) {
    const contra = { contra: { type: "comparison", default: null } };
    for (const shape of shapes) {
      const measured = "measures" in shape;
      const slots = { s: measured ? ["m"] : (shape.groupBy as string[]) };
      yield { shape, slots, compare: { against }, variables: contra };
    }
    // Un filtro por una variable sobre cada columna.
    for (const { name: field } of COLUMNS) {
      for (const type of ["text", "date"]) {
        yield {
          shape: {
            measures: [sum],
            filters: [{ field, op: "eq", value: { kind: "variable", name: "v" } }],
          },
          slots: { s: ["m"] },
          compare: { against },
          variables: { ...contra, ...variable(type) },
        };
      }
    }
  }
}

/**
 * El motor, con filas de los dos períodos: elige el rango, aplica la forma y alinea. Acepta si hay
 * un dataset (`PERIOD_WORLDS`) en que lo hace con algún valor de la variable que filtra.
 */
function periodEngineAccepts(page: Page, parameters: DatasetDefinition["parameters"]): boolean {
  const data = page.widgets[0]?.data;
  if (!data?.compare) throw new Error("no comparison");
  const request: ShapeRequest = {
    ...(data.shape ? { shape: data.shape } : {}),
    slots: data.slots,
    compare: data.compare,
  };
  const filter = data.shape?.filters?.find((f) => "value" in f && f.value.kind === "variable");
  const declared = page.variables.v;
  const values =
    filter === undefined || declared === undefined
      ? [{}]
      : chosenValues(declared.type, "", filter.op).map((value) => ({ v: value }));
  return PERIOD_WORLDS.some(({ current, comparison }) =>
    values.some((variables) => {
      const context = { ...SETTINGS, variables: { contra: null, ...variables }, fields: {} };
      try {
        const picked = pickRangeParam(parameters, data.compare?.rangeParam, "");
        shapeResult({ columns: COLUMNS, rows: current, truncated: false }, request, context);
        comparePeriod(
          {
            request,
            context,
            datasetMeasures: DATASET_MEASURES,
            rangeColumn: picked.column,
            path: "",
          },
          { columns: COLUMNS, rows: current, truncated: false },
          { columns: COLUMNS, rows: comparison, truncated: false },
          planShift({ kind: "previous_period" }, JANUARY),
        );
        return true;
      } catch (error) {
        const refused = ["shape_not_applicable", "comparison_not_applicable"];
        if (!isAppError(error) || !refused.includes(String(error.details.reason))) throw error;
        return false;
      }
    }),
  );
}

describe("contra otro período, la revisión y el motor de comparación dicen lo mismo", () => {
  const verdicts = RANGES.flatMap((parameters) =>
    [...periodCorpus()].flatMap((one) => {
      const page = pageOf(one, "x-prueba-forma");
      if (page === null) return [];
      const facts = factsOf({ ...DEFINITION, parameters });
      const problems = checkPageReferences(page, facts, registry);
      return [{ one, parameters, problems, engine: periodEngineAccepts(page, parameters) }];
    }),
  );

  it("publicar marca una comparación si y solo si el motor la rechaza con filas", () => {
    const apart = verdicts
      .filter((v) => (v.problems.length === 0) !== v.engine)
      .map((v) => ({
        ...v.one,
        ranges: v.parameters.map((p) => (p.type === "date_range" ? p.column : null)),
        problems: v.problems,
      }));
    expect({ count: apart.length, first: apart.slice(0, 5) }).toEqual({ count: 0, first: [] });
  });

  it("cada rechazo sale con su ruta y su razón: ninguno se queda sin ubicar", () => {
    const paths = verdicts.flatMap((v) => v.problems.map((p) => p.path));
    expect(
      paths.filter(
        (p) =>
          !/^\/widgets\/0\/data\/(compare|shape\/(filters\/\d+\/value|measures\/\d+\/field))$/.test(
            p,
          ),
      ),
    ).toEqual([]);
    expect(
      verdicts.filter((v) => v.problems.some((p) => p.reason === "shape_not_applicable")),
    ).toEqual([]);
  });

  it("el corpus tiene los dos lados y cada razón de la comparación", () => {
    const accepted = verdicts.filter((v) => v.engine).length;
    expect(accepted).toBeGreaterThan(verdicts.length / 10);
    expect(verdicts.length - accepted).toBeGreaterThan(verdicts.length / 5);
    const reasons = new Set(verdicts.flatMap((v) => v.problems.map((p) => p.reason)));
    for (const reason of [
      "range_param_missing",
      "range_param_ambiguous",
      "date_filter_not_comparable",
      "date_dimension_ambiguous",
      "date_dimension_unproven",
      "date_dimension_not_range",
      "nothing_to_compare",
    ]) {
      expect({ reason, found: reasons.has(reason) }).toEqual({ reason, found: true });
    }
  });
});

// ── La pareja (valor, forma de fila) de una variable, en dos datasets ─────────────────

/**
 * Una variable de texto filtra la columna `datetime` de dos datasets, y cada uno puede tener
 * además un filtro escrito que le fija la forma de fila. La revisión guarda por su lado los valores
 * que sirven y las formas que sirven; el motor necesita **un** valor que sirva con la forma de cada
 * dataset. Si un valor escrito y su forma de fila se separaran, publicar dejaría pasar una página
 * que el motor rechaza (observación de la revisión).
 */
const OTHER_DATASET = uuidv7();
const FIXED_FORMS = [null, "2026-01-02T10:00:00Z", "2026-01-02T10:00:00"] as const;

function pairedPage(written: string | null, first: string | null, second: string | null): Page {
  const box = (y: number) => ({ x: 0, y, w: 12, h: 4 });
  const filters = (fixed: string | null) => [
    ...(fixed === null
      ? []
      : [{ field: columnOf("datetime"), op: "gte", value: { kind: "value", value: fixed } }]),
    { field: columnOf("datetime"), op: "lte", value: { kind: "variable", name: "v" } },
  ];
  const widget = (id: string, y: number, alias: string, fixed: string | null) => ({
    id,
    type: "x-prueba-forma",
    typeVersion: 1,
    layout: { phone: box(y), tablet: box(y), desktop: box(y) },
    options: {},
    data: { dataset: alias, params: {}, shape: { filters: filters(fixed) }, slots: {} },
  });
  const result = validatePage({
    schemaVersion: 1,
    title: "Ventas",
    datasets: { a: { id: DATASET }, b: { id: OTHER_DATASET } },
    variables: { v: { type: "text", default: written } },
    widgets: [widget("w1", 0, "a", first), widget("w2", 4, "b", second)],
  });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.page;
}

/** Un mismo valor de `v` y, para cada dataset, una forma de fila con la que aplica su resultado. */
function pairedEngineAccepts(page: Page): boolean {
  const variable = page.variables.v;
  const written = variable?.type === "text" ? variable.default : null;
  const values = written === null ? chosenValues("text", "", "lte") : [written];
  const results = page.widgets.flatMap((w) => (w.data ? [w.data] : []));
  return values.some((value) =>
    results.every((r) =>
      WORLDS.some((rows) =>
        applies({ ...(r.shape ? { shape: r.shape } : {}), slots: r.slots }, rows, {
          variables: { v: value },
          fields: {},
        }),
      ),
    ),
  );
}

describe("una variable sirve con un mismo valor en la forma de fila de cada dataset", () => {
  const facts: PageFacts = {
    ...factsOf(DEFINITION),
    datasets: new Map([
      [DATASET, { published: DEFINITION }],
      [OTHER_DATASET, { published: DEFINITION }],
    ]),
  };
  const verdicts = [null, ...ROW_FORM_VALUES].flatMap((written) =>
    FIXED_FORMS.flatMap((first) =>
      FIXED_FORMS.map((second) => {
        const page = pairedPage(written, first, second);
        return {
          written,
          first,
          second,
          problems: checkPageReferences(page, facts, registry),
          engine: pairedEngineAccepts(page),
        };
      }),
    ),
  );

  it("publicar marca la página si y solo si el motor no tiene un valor que sirva a los dos", () => {
    const apart = verdicts.filter((v) => (v.problems.length === 0) !== v.engine);
    expect({ count: apart.length, first: apart.slice(0, 5) }).toEqual({ count: 0, first: [] });
  });

  it("el valor escrito decide: con instantes en uno y horas de reloj en el otro, solo un día sirve", () => {
    const [, instant, clock] = FIXED_FORMS;
    const opposite = verdicts.filter((v) => v.first === instant && v.second === clock);
    const publishable = (written: string | null) =>
      opposite.find((v) => v.written === written)?.problems.length === 0;
    expect({
      instant: publishable(instant),
      clock: publishable(clock),
      day: publishable("2026-01-02"),
      unset: publishable(null),
    }).toEqual({ instant: false, clock: false, day: true, unset: true });
  });
});
