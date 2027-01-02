/** The formula measures of a model (ADR 0228, point 7; ADR 0250). The business is made up. */
import { describe, expect, it } from "vitest";
import {
  checkDataModelDatasets,
  type DataModel,
  emptyDataModel,
  serializeDataModel,
  validateDataModel,
} from "./data-model";
import { type DataModelFormulaMeasure, measureDivides } from "./data-model-formulas";
import { type DatasetColumn, type DatasetColumnType, plainColumn } from "./datasets";
import { FORMULA_MAX_NODES, type FormulaNode } from "./formula/nodes";
import { parseFormula } from "./formula/text";

const id = (n: number) => `0190cccc-0000-7000-8000-${String(n).padStart(12, "0")}`;
type Column = readonly [name: string, type: DatasetColumnType, extra?: Partial<DatasetColumn>];
const money = (currency: string | null = null) => ({ format: "currency" as const, currency });

const COLUMNS: Readonly<Record<string, readonly Column[]>> = {
  ventas: [
    ["dia", "date"],
    ["producto_id", "integer"],
    ["bodega_id", "integer"],
    ["retiro_id", "integer"],
    ["unidades", "integer"],
    ["neto", "decimal", money()],
    ["flete", "decimal", money("QBB")],
    ["seguro", "decimal", money("QCC")],
    ["peso", "decimal", { format: "number", unit: "kg" }],
    ["moneda", "text"],
    ["anotado", "datetime"],
    ["foto", "binary"],
  ],
  productos: [
    ["producto_id", "integer"],
    ["costo", "decimal", money()],
    ["cajas", "integer", { format: "number", unit: "cajas" }],
    ["familia", "text"],
  ],
  bodegas: [
    ["bodega_id", "integer"],
    ["zona", "text"],
    ["moneda", "text"],
  ],
  metas: [
    ["dia", "date"],
    ["monto", "decimal", money()],
  ],
  existencias: [
    ["dia", "date"],
    ["producto_id", "integer"],
    ["unidades", "integer"],
  ],
  calendario: [
    ["dia", "date"],
    ["habil", "boolean"],
  ],
  tasas: [
    ["dia", "date"],
    ["moneda", "text"],
    ["valor", "decimal"],
  ],
};
const NAMES = Object.keys(COLUMNS);
const DATASETS = new Map(
  NAMES.map((name, i) => [
    id(i),
    {
      columns: (COLUMNS[name] ?? []).map(([column, type, extra]) => ({
        ...plainColumn(column, type),
        ...extra,
      })),
      parameters: [],
    },
  ]),
);

function read(text: string): FormulaNode {
  const parsed = parseFormula(text, { kind: "model" });
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  return parsed.formula;
}
type Rest = Omit<DataModelFormulaMeasure, "value"> & {
  currency?: DataModelFormulaMeasure["value"]["currency"];
};
const measure = (text: string, { currency, ...rest }: Rest = {}): DataModelFormulaMeasure => ({
  ...rest,
  value: { kind: "formula", formula: read(text), ...(currency && { currency }) },
});

type Relation = DataModel["relations"][string];
const relation = (from: string, to: string, one: string, other = one): Relation => ({
  from,
  to,
  on: [{ from: one, to: other }],
  cardinality: "many_to_one",
  default: false,
});
const day = { column: "dia", kind: "local", grain: "day" } as const;

function model(formulas: Readonly<Record<string, DataModelFormulaMeasure>>): DataModel {
  const table = (name: string) => ({ datasetId: id(NAMES.indexOf(name)) });
  return {
    ...emptyDataModel(),
    tables: {
      ventas: { ...table("ventas"), kind: "rows", date: day },
      productos: { ...table("productos"), kind: "rows", key: ["producto_id"] },
      bodegas: { ...table("bodegas"), kind: "rows", key: ["bodega_id"] },
      metas: { ...table("metas"), kind: "rows", date: day },
      existencias: {
        ...table("existencias"),
        kind: "snapshot",
        key: ["producto_id"],
        date: day,
        gaps: "none",
      },
      calendario: { ...table("calendario"), kind: "rows" },
      tasas: { ...table("tasas"), kind: "rows" },
    },
    relations: {
      venta_producto: relation("ventas", "productos", "producto_id"),
      existencia_producto: relation("existencias", "productos", "producto_id"),
      venta_bodega: relation("ventas", "bodegas", "bodega_id"),
    },
    dimensions: { familia: { table: "productos", column: "familia" } },
    measures: {
      unidades: { table: "ventas", value: { kind: "aggregate", agg: "sum", column: "unidades" } },
      venta: {
        table: "ventas",
        value: { kind: "aggregate", agg: "sum", column: "neto" },
        format: { kind: "currency", currency: { kind: "fixed", currency: "QAA" } },
      },
      meta: {
        table: "metas",
        value: { kind: "aggregate", agg: "sum", column: "monto" },
        format: { kind: "currency", currency: { kind: "fixed", currency: "QBB" } },
      },
      stock: {
        table: "existencias",
        value: { kind: "aggregate", agg: "sum", column: "unidades" },
        overTime: "last",
      },
      ...formulas,
    },
    time: {
      dimension: "fecha",
      zone: "Etc/UTC",
      weekStart: 1,
      yearStartMonth: 1,
      calendar: { table: "calendario", dayColumn: "dia", levels: [] },
    },
  };
}
const RATES = {
  table: "tasas",
  dateColumn: "dia",
  dateKind: "local",
  currencyColumn: "moneda",
  valueColumn: "valor",
  baseCurrency: "QZZ",
  maxAgeDays: 7,
} as const;

/**
 * The problems of the document alone, and if there are none, those that come out with the datasets.
 */
function problems(built: DataModel, workspace: string | null = "QAA"): string[] {
  const written = (list: readonly { path: string; reason: string }[]) =>
    list.map((one) => `${one.path} ${one.reason}`);
  const checked = validateDataModel(serializeDataModel(built));
  if (!checked.ok) return written(checked.problems);
  return written(checkDataModelDatasets(checked.model, DATASETS, workspace).problems);
}
const one = (text: string, rest: Rest = {}, change: (built: DataModel) => void = () => {}) => {
  const built = model({ m: measure(text, rest) });
  change(built);
  return problems(built).map((line) => line.replace("/measures/m/value/formula", "~"));
};
const withRates = (built: DataModel) => {
  built.rates = { ...RATES };
};

describe("una medida por fórmula", () => {
  it.each<[string, string, Rest?]>([
    ["suma columnas de dos tablas por fila", "SUM([ventas].[unidades] * [productos].[costo])"],
    ["junta dos tablas de hechos entre totales", "[unidades] / SUM([metas].[monto])"],
    ["cuenta las filas de una tabla que nombra", 'COUNTROWS([ventas], [bodegas].[zona] = "sur")'],
    [
      "usa el calendario, al que se llega por la fecha",
      "COUNTROWS([ventas], [calendario].[habil])",
    ],
    ["hace una participación por una dimensión", "[unidades] / TOTAL([unidades], [familia])"],
    ["hace una participación por la fecha", "[unidades] / TOTAL([unidades], [fecha])"],
    ["usa una foto con lo que esa medida declaró", "[venta] / [stock]"],
    ["resume una foto y dice cómo", "SUM([existencias].[unidades])", { overTime: "average" }],
    ["compara un monto con cero", "SUM(IF([ventas].[neto] > 0, [ventas].[neto], 0))"],
  ])("%s", (_, text, rest) => {
    expect(one(text, rest)).toEqual([]);
  });

  it("se guarda, se abre y queda igual", () => {
    const built = model({ m: measure("[venta] / [unidades]", { label: "Precio" }) });
    const checked = validateDataModel(serializeDataModel(built));
    expect(checked.ok && checked.model).toEqual(built);
  });

  it.each<[string, string, string[], Rest?]>([
    ["una medida que no está", "[otra] + 1", ["~/args/0 unknown_name"]],
    ["una tabla que no está", "SUM([compras].[x])", ["~/args/0 unknown_table"]],
    ["una columna que no está", "SUM([ventas].[x])", ["~/args/0 unknown_column"]],
    ["una columna binaria", "COUNT([ventas].[foto])", ["~/args/0 wrong_column_type"]],
    [
      "una fecha con hora que nadie declaró",
      "MAX([ventas].[anotado])",
      ["~/args/0 date_kind_required"],
    ],
    ["una variable de página", "[unidades] * @factor", ["~/args/1 unknown_name"]],
    [
      "un corte que no es una dimensión",
      "TOTAL([unidades], [zona])",
      ["~/args/1 unknown_dimension"],
    ],
    [
      "un corte por una columna",
      "TOTAL([unidades], [productos].[familia])",
      ["~/args/1 unknown_dimension"],
    ],
    ["contar filas sin decir de qué", "COUNTROWS()", ["~ table_not_named"]],
    ["dos tablas de hechos por fila", "SUM([ventas].[neto] - [metas].[monto])", ["~ many_to_many"]],
    [
      "contar una tabla mirando otra que no alcanza",
      "COUNTROWS([productos], [ventas].[unidades] > 1)",
      ["~ many_to_many"],
    ],
    [
      "resumir una foto sin decir cómo",
      "SUM([existencias].[unidades])",
      ["/measures/m/overTime over_time_required"],
    ],
    [
      "decir cómo se junta una foto que otra medida ya resumió",
      "[stock] * 2",
      ["/measures/m/overTime over_time_not_allowed"],
      { overTime: "last" },
    ],
    ["un valor por fila", "[ventas].[unidades] + 1", ["~ wrong_level"]],
    ["sumar un texto", "SUM([bodegas].[zona])", ["~/args/0 wrong_type"]],
    [
      "kilos con cajas",
      "SUM([ventas].[peso] + [productos].[cajas])",
      ["~/args/0/args/1 mixed_units"],
    ],
    [
      "una moneda con otra por fila",
      "SUM([ventas].[flete] + [ventas].[seguro])",
      ["~/args/0/args/1 mixed_units"],
    ],
    ["una moneda con otra entre totales, sin tasas", "[venta] - [meta]", ["~/args/1 mixed_units"]],
    [
      "la del espacio con otra",
      "SUM([ventas].[neto] + [ventas].[flete])",
      ["~/args/0/args/1 mixed_units"],
    ],
  ])("rechaza %s", (_, text, expected, rest) => {
    expect(one(text, rest)).toEqual(expected);
  });

  it("rechaza dos caminos si ninguno es el de por defecto", () => {
    const text = 'COUNTROWS([ventas], [bodegas].[zona] = "sur")';
    const twice = (chosen: boolean) =>
      one(text, {}, (built) => {
        const other = relation("ventas", "bodegas", "retiro_id", "bodega_id");
        built.relations.venta_retiro = { ...other, default: chosen };
      });
    expect(twice(false)).toEqual(["~ ambiguous_path"]);
    expect(twice(true)).toEqual([]);
  });

  it("rechaza una función que ya no existe, con su lugar", () => {
    const formula: FormulaNode = { kind: "call", fn: "to_string", args: [] };
    expect(problems(model({ m: { value: { kind: "formula", formula } } }))).toEqual([
      "/measures/m/value/formula unknown_function",
    ]);
  });
});

describe("medidas que usan otras", () => {
  it("un ciclo se rechaza en cada una que lo forma", () => {
    const built = model({ a: measure("[b] + 1"), b: measure("[a] * 2"), c: measure("[unidades]") });
    expect(problems(built)).toEqual([
      "/measures/a/value/formula/args/0 cycle",
      "/measures/b/value/formula/args/0 cycle",
    ]);
  });

  it("una con un problema no se usa, y se dice dónde", () => {
    const built = model({ a: measure("SUM([ventas].[x])"), b: measure("[unidades] + [a]") });
    expect(problems(built)).toEqual([
      "/measures/a/value/formula/args/0 unknown_column",
      "/measures/b/value/formula/args/1 broken_measure",
    ]);
  });

  it("de las que valen entrega cómo quedó cada parte, para quien las calcula", () => {
    const built = model({
      sana: measure("SUM([ventas].[unidades]) / [unidades]"),
      rota: measure("SUM([ventas].[canal_que_no_esta])"),
    });
    const { formulas } = checkDataModelDatasets(built, DATASETS, "QAA");
    expect([...formulas.keys()]).toEqual(["sana"]);
    const { value } = built.measures.sana as DataModelFormulaMeasure;
    const kinds = formulas.get("sana");
    expect(kinds?.get(value.formula)).toMatchObject({ type: "float", level: "total" });
    const [summary] = value.formula.kind === "call" ? value.formula.args : [];
    expect(summary && kinds?.get(summary)).toMatchObject({ type: "integer", level: "total" });
  });

  it("lo mismo si la que falla junta una columna", () => {
    const built = model({ m: measure("[rota] + 1") });
    built.measures.rota = {
      table: "ventas",
      value: { kind: "aggregate", agg: "sum", column: "no_esta" },
    };
    expect(problems(built)).toEqual([
      "/measures/rota/value/column unknown_column",
      "/measures/m/value/formula/args/0 broken_measure",
    ]);
  });

  it("la moneda se sigue a través de ellas, también por debajo de una división", () => {
    const built = model({
      por_flete: measure("[unidades] / SUM([ventas].[flete])"),
      por_seguro: measure("[unidades] / SUM([ventas].[seguro])"),
      mezcla: measure("[por_flete] + [por_seguro]"),
    });
    expect(problems(built)).toEqual(["/measures/mezcla/value/formula/args/1 mixed_units"]);
  });

  it("la columna que nombra su moneda manda sobre «la del espacio» de la medida", () => {
    const built = model({ m: measure("[fletes] + SUM([ventas].[flete])") });
    built.measures.fletes = {
      table: "ventas",
      value: { kind: "aggregate", agg: "sum", column: "flete" },
      format: { kind: "currency", currency: { kind: "workspace" } },
    };
    expect(problems(built, null)).toEqual([]);
  });

  it("no cuesta más por nombrarse muchas veces", () => {
    const formulas: Record<string, DataModelFormulaMeasure> = { m0: measure("[unidades] + 1") };
    for (let i = 1; i <= 20; i += 1) {
      formulas[`m${i}`] = measure(`[m${i - 1}] + [m${i - 1}] * [m${i - 1}]`);
    }
    const found = problems(model(formulas));
    expect(found[0]).toMatch(/too_large$/);
    expect(found.every((line) => line.endsWith("too_large"))).toBe(true);
  });
});

describe("la moneda que cambia por fila", () => {
  const source: Rest = {
    currency: { kind: "column", columns: [{ table: "ventas", column: "moneda" }] },
  };
  it.each<[string, string, string[]]>([
    ["el mismo monto con otro de la misma fila", "SUM([ventas].[neto] - [productos].[costo])", []],
    ["con cero", "SUM(IF([ventas].[neto] > 0, [ventas].[neto], -0.0))", []],
    ["por una cantidad", "SUM([ventas].[neto] * 2)", []],
    ["entre otro monto de la fila", "AVERAGE([ventas].[neto] / [productos].[costo] + 1)", []],
    ["con un número", "SUM([ventas].[neto] + 100)", ["~/args/0/args/1 mixed_units"]],
    [
      "comparado con un número",
      "COUNTROWS([ventas], [ventas].[neto] > 100)",
      ["~/args/1/args/1 mixed_units"],
    ],
    ["una rama con un número", "SUM(IFEMPTY([ventas].[neto], 5))", ["~/args/0/args/1 mixed_units"]],
    [
      "con una columna que nombra la suya",
      "SUM([ventas].[neto] + [ventas].[flete])",
      ["~/args/0/args/1 mixed_units"],
    ],
    ["el total con un número", "SUM([ventas].[neto]) + 100", ["~/args/1 mixed_units"]],
    [
      "debajo de una división, con un número",
      "SUM([ventas].[unidades] / [ventas].[neto] + 1)",
      ["~/args/0/args/1 mixed_units"],
    ],
    [
      "lo mismo si lo de arriba también dice en qué está",
      "SUM([ventas].[peso] / [ventas].[neto] + 1)",
      ["~/args/0/args/1 mixed_units"],
    ],
  ])("%s", (_, text, expected) => {
    expect(one(text, source)).toEqual(expected);
  });

  it("su columna tiene que estar, ser un texto y verse desde lo que se suma", () => {
    const from = (table: string, column: string): Rest => ({
      currency: { kind: "column", columns: [{ table, column }] },
    });
    const at = "/measures/m/value/currency/columns/0";
    expect(one("SUM([ventas].[neto])", from("bodegas", "moneda"))).toEqual([]);
    expect(one("SUM([metas].[monto])", from("bodegas", "moneda"))).toEqual([
      `${at}/table unreachable_table`,
    ]);
    expect(one("SUM([ventas].[neto])", from("compras", "moneda"))).toEqual([
      `${at}/table unknown_table`,
    ]);
    expect(one("SUM([ventas].[neto])", from("ventas", "unidades"))).toEqual([
      `${at}/column wrong_column_type`,
    ]);
    // What is not an amount does not need it.
    expect(one("SUM([metas].[monto]) / [unidades] + 0", from("metas", "x"))).toEqual([
      `${at}/column unknown_column`,
    ]);
  });
});

describe("con tasas en el modelo", () => {
  it("dos totales en monedas distintas se juntan, porque llegan convertidos", () => {
    expect(one("[venta] - [meta]", {}, withRates)).toEqual([]);
    expect(one("SUM([ventas].[flete]) + SUM([ventas].[seguro])", {}, withRates)).toEqual([]);
  });

  it("dentro de un resumen siguen sin juntarse: se convierte el resultado de la fila", () => {
    expect(one("SUM([ventas].[flete] + [ventas].[seguro])", {}, withRates)).toEqual([
      "~/args/0/args/1 mixed_units",
    ]);
  });

  it("un total no se junta con un número: la pregunta puede pedirlo en otra moneda", () => {
    expect(one("[venta] + 100", {}, withRates)).toEqual(["~/args/1 mixed_units"]);
    expect(one("[venta] + 100")).toEqual([]);
    // Inside the summary the number is in its column's currency, and is converted with it.
    expect(one("SUM([ventas].[neto] + 100)", {}, withRates)).toEqual([]);
  });

  it("la fecha de la tasa se elige entre dos", () => {
    const built = model({});
    withRates(built);
    for (const dateUsed of ["default", "asked", undefined] as const) {
      built.rates = { ...RATES, ...(dateUsed && { dateUsed }) };
      expect(problems(built)).toEqual([]);
    }
    const raw = serializeDataModel(built) as Record<string, unknown>;
    const checked = validateDataModel({ ...raw, rates: { ...RATES, dateUsed: "otra" } });
    expect(!checked.ok && checked.problems.map((p) => `${p.path} ${p.reason}`)).toEqual([
      "/rates/dateUsed not_allowed",
    ]);
  });
});

describe("cómo se muestra", () => {
  const format = (text: string, shown: NonNullable<DataModelFormulaMeasure["format"]>) =>
    one(text, { format: shown });
  it.each<[string, string, NonNullable<DataModelFormulaMeasure["format"]>, string[]]>([
    ["un precio, como monto", "[venta] / [unidades]", { kind: "currency" }, []],
    ["una participación, como porcentaje", "[venta] / TOTAL([venta])", { kind: "percent" }, []],
    [
      "una cantidad con el nombre que le ponen",
      "[unidades] / [stock]",
      { kind: "number", unit: "vueltas" },
      [],
    ],
    ["kilos como kilos", "SUM([ventas].[peso])", { kind: "number", unit: "kg" }, []],
    [
      "kilos como cajas",
      "SUM([ventas].[peso])",
      { kind: "number", unit: "cajas" },
      ["/measures/m/format shown_in_another_unit"],
    ],
    [
      "un monto como porcentaje",
      "[venta] * 2",
      { kind: "percent" },
      ["/measures/m/format shown_in_another_unit"],
    ],
    [
      "una cantidad como monto",
      "[unidades] * 2",
      { kind: "currency" },
      ["/measures/m/format not_an_amount"],
    ],
    [
      "una fecha como número",
      "MAX([ventas].[dia])",
      { kind: "number" },
      ["/measures/m/format wrong_type"],
    ],
  ])("%s", (_, text, shown, expected) => {
    expect(format(text, shown)).toEqual(expected);
  });

  it("la unidad que le ponen vale para quien la usa", () => {
    const built = model({
      vueltas: measure("[unidades] / [stock]", { format: { kind: "number", unit: "vueltas" } }),
      m: measure("[vueltas] + SUM([ventas].[peso])"),
    });
    expect(problems(built)).toEqual(["/measures/m/value/formula/args/1 mixed_units"]);
  });

  it("avisa de un monto que nadie dice en qué moneda está", () => {
    const warned = (rest: Rest) =>
      checkDataModelDatasets(
        model({ m: measure("SUM([metas].[monto])", rest) }),
        DATASETS,
        "QAA",
      ).warnings.map((one) => `${one.path} ${one.reason}`);
    expect(warned({})).toEqual(["/measures/m/value/currency currency_not_declared"]);
    expect(warned({ currency: { kind: "workspace" } })).toEqual([]);
  });

  it("una moneda declarada que ninguna columna toma se rechaza", () => {
    const from = { kind: "column" as const, columns: [{ table: "ventas", column: "moneda" }] };
    const fixed = (currency: string) => ({ kind: "fixed" as const, currency });
    const said = (text: string, currency: Rest["currency"]) =>
      problems(model({ m: measure(text, { currency }) }));
    const refused = ["/measures/m/value/currency currency_not_used"];
    // Units is not marked as an amount: it would add four currencies as if they were one number.
    expect(said("SUM([ventas].[unidades])", from)).toEqual(refused);
    expect(said("[unidades] * 2", from)).toEqual(refused);
    // The freight already says it is in QBB.
    expect(said("SUM([ventas].[flete])", from)).toEqual(refused);
    expect(said("SUM([ventas].[flete])", fixed("QCC"))).toEqual(refused);
    expect(said("SUM([ventas].[flete])", fixed("QBB"))).toEqual([]);
    expect(said("SUM([ventas].[neto])", from)).toEqual([]);
    expect(said("SUM([ventas].[unidades], [ventas].[neto] > 0)", from)).toEqual([]);
  });
});

describe("lo que llega de afuera", () => {
  const raw = (formula: unknown) => {
    const checked = validateDataModel({
      ...serializeDataModel(emptyDataModel()),
      measures: { m: { value: { kind: "formula", formula } } },
    });
    return checked.ok ? [] : checked.problems.map((p) => `${p.path} ${p.reason}`);
  };
  it("una fórmula de más niveles o nodos de los que caben se rechaza sin recorrerla", () => {
    let deep: unknown = { kind: "value", type: "integer", value: "1" };
    for (let i = 0; i < 1_000; i += 1) deep = { kind: "call", fn: "abs", args: [deep] };
    expect(raw(deep)).toEqual(["/measures/m/value/formula too_large"]);
    const args = Array.from({ length: FORMULA_MAX_NODES }, () => ({ kind: "measure", name: "x" }));
    expect(raw({ kind: "call", fn: "case", args })).toEqual([
      "/measures/m/value/formula too_large",
    ]);
  });

  it("una que no se podría escribir y volver a leer, también", () => {
    const side = { kind: "value", type: "integer", value: "1" };
    expect(raw({ kind: "call", fn: "add", args: [side, side, side] })).toEqual([
      "/measures/m/value/formula wrong_arguments",
    ]);
  });

  it("una medida que no es de ninguna de las dos formas dice qué le falta", () => {
    const checked = (value: unknown) => {
      const read = validateDataModel({
        ...serializeDataModel(emptyDataModel()),
        measures: { m: value },
      });
      return read.ok ? [] : read.problems.map((p) => `${p.path} ${p.reason}`);
    };
    const formula = { kind: "measure", name: "x" };
    expect(checked({ table: "t", value: { kind: "formula", formula } })).toEqual([
      "/measures/m/table unknown_key",
    ]);
    expect(checked({ value: { kind: "aggregate", agg: "sum", column: "x" } })).toEqual([
      "/measures/m/table required",
    ]);
  });
});

describe("qué medidas salen de una división", () => {
  const divides = (formula: string, rest: Rest = {}) =>
    measureDivides(model({ m: measure(formula, rest) }), "m");

  it.each([
    "[venta] / [unidades]",
    "AVERAGE([ventas].[neto])",
    "CHANGE([venta])",
    "([venta] / [unidades]) * 100",
    "IF([unidades] > 0, [venta] / [unidades], 0)",
    "TOTAL([venta] / [unidades], [familia])",
  ])("sí: %s", (formula) => {
    expect(divides(formula)).toBe(true);
  });

  it.each([
    "[venta] - [meta]",
    "SUM([ventas].[neto])",
    "ROUND([venta] / [unidades], 4)",
    "[venta] / [unidades] > 10",
    "COUNTROWS([ventas])",
  ])("no: %s", (formula) => {
    expect(divides(formula)).toBe(false);
  });

  it("sigue a la medida que usa", () => {
    const built = model({
      precio: measure("[venta] / [unidades]"),
      doble: measure("[precio] * 2"),
    });
    expect(measureDivides(built, "doble")).toBe(true);
    expect(measureDivides(built, "venta")).toBe(false);
    expect(measureDivides(built, "no_existe")).toBe(false);
  });

  it("lo que resume o nombra una columna calculada que ya divide, pero no contarla", () => {
    const built = model({
      doble: measure("SUM([ventas].[parte]) * 2"),
      otra: measure("SUM([ventas].[neto]) * 2"),
    });
    for (const [name, agg] of Object.entries({
      suma: "sum",
      mayor: "max",
      cuantas: "count",
    } as const)) {
      built.measures[name] = {
        table: "ventas",
        value: { kind: "aggregate", agg, column: "parte" },
      };
    }
    const calculated = (table: string, column: string) => table === "ventas" && column === "parte";
    const names = ["suma", "mayor", "cuantas", "doble", "otra"];
    expect(names.filter((name) => measureDivides(built, name, calculated))).toEqual([
      "suma",
      "mayor",
      "doble",
    ]);
    expect(names.filter((name) => measureDivides(built, name))).toEqual([]);
  });

  it("un promedio, de filas o de las fechas de una foto", () => {
    const built = model({});
    built.measures.ticket = {
      table: "ventas",
      value: { kind: "aggregate", agg: "avg", column: "neto" },
    };
    built.measures.stock_medio = {
      table: "existencias",
      value: { kind: "aggregate", agg: "sum", column: "unidades" },
      overTime: "average",
    };
    expect(measureDivides(built, "ticket")).toBe(true);
    expect(measureDivides(built, "stock_medio")).toBe(true);
    expect(measureDivides(built, "stock")).toBe(false);
  });
});
