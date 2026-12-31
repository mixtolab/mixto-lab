import { describe, expect, it } from "vitest";
import { mergeMeasuredColumns } from "./dataset-schema";
import {
  checkDatasetDefinition,
  type DatasetDefinition,
  type DatasetParameter,
  datasetDefinitionDocument,
  emptyDatasetDefinition,
  normalizeDatasetFolder,
  plainColumn,
  queryParameterOf,
} from "./datasets";
import { compareDatasetContents, type DatasetContent } from "./datasets-compare";

const text = (name: string, over: Partial<Extract<DatasetParameter, { type: "text" }>> = {}) =>
  ({
    name,
    label: null,
    required: false,
    type: "text",
    default: null,
    validation: { minLength: null, maxLength: null },
    ...over,
  }) satisfies DatasetParameter;

const defOf = (...parameters: DatasetParameter[]): DatasetDefinition => ({
  ...emptyDatasetDefinition(),
  parameters,
});

const problemsOf = (...parameters: DatasetParameter[]) =>
  checkDatasetDefinition(defOf(...parameters)).map((p) => `${p.path}:${p.problem}`);

/** A column as versions 2 and 3 saved it, without currency or unit. */
const oldColumn = (...args: Parameters<typeof plainColumn>) => {
  const { currency: _currency, unit: _unit, ...column } = plainColumn(...args);
  return column;
};

describe("dataset-definition: de la versión 1 a la 2", () => {
  it("las columnas de la 1 parten sin ajustes, con el rol que da el tipo", () => {
    const opened = datasetDefinitionDocument.parse({
      schemaVersion: 1,
      parameters: [],
      columns: [
        { name: "region", type: "text" },
        { name: "ventas", type: "decimal" },
      ],
    });
    expect(opened.upgradedFrom).toBe(1);
    expect(opened.value.columns).toEqual([
      {
        name: "region",
        type: "text",
        label: null,
        format: null,
        decimals: null,
        currency: null,
        unit: null,
        role: "dimension",
      },
      {
        name: "ventas",
        type: "decimal",
        label: null,
        format: null,
        decimals: null,
        currency: null,
        unit: null,
        role: "measure",
      },
    ]);
    // It goes through 2 and reaches today's.
    expect(datasetDefinitionDocument.serialize(opened.value).schemaVersion).toBe(6);
  });

  it("un formato que no calza con el tipo, o decimales sin formato de número, no se guardan como versión", () => {
    const problems = checkDatasetDefinition({
      ...emptyDatasetDefinition(),
      columns: [
        { ...plainColumn("region", "text"), format: "currency" },
        { ...plainColumn("ventas", "decimal"), decimals: 2 },
        { ...plainColumn("dia", "date"), format: "date" },
        { ...plainColumn("total", "integer"), format: "number", decimals: 0 },
      ],
    }).map((p) => `${p.path}:${p.problem}`);
    expect(problems).toEqual([
      "columns[0].format:format_mismatch",
      "columns[1].decimals:decimals_without_number",
    ]);
  });

  it("una columna de la versión 2 sin ajustes se rechaza", () => {
    expect(() =>
      datasetDefinitionDocument.parse({
        schemaVersion: 2,
        parameters: [],
        columns: [{ name: "a", type: "text" }],
      }),
    ).toThrow();
  });
});

describe("dataset-definition: de la versión 2 a la 3", () => {
  const rangeV2 = {
    name: "periodo",
    label: "Período",
    required: true,
    type: "date_range",
    default: { kind: "relative", preset: "this_month", days: null, previous: false },
    validation: { maxDays: 400 },
  };
  const savedV2 = {
    schemaVersion: 2,
    parameters: [
      rangeV2,
      { ...rangeV2, name: "alta", required: false, default: null },
      {
        name: "tienda",
        label: null,
        required: false,
        type: "text",
        default: null,
        validation: { minLength: null, maxLength: null },
      },
    ],
    columns: [oldColumn("fecha_compra", "date"), oldColumn("venta", "decimal")],
  };

  it("un dataset guardado en la 2 sigue abriendo, y cada rango queda sin columna", () => {
    const opened = datasetDefinitionDocument.parse(savedV2);
    expect(opened.upgradedFrom).toBe(2);
    expect(opened.value.parameters).toEqual([
      { ...rangeV2, column: null },
      { ...rangeV2, name: "alta", required: false, default: null, column: null },
      savedV2.parameters[2],
    ]);
    // The rest does not change: neither the columns nor the rest of each parameter.
    expect(opened.value.columns).toEqual([
      plainColumn("fecha_compra", "date"),
      plainColumn("venta", "decimal"),
    ]);
    // Without a column there is nothing to check: it can still be saved as a version.
    expect(checkDatasetDefinition(opened.value)).toEqual([]);
    const again = datasetDefinitionDocument.serialize(opened.value);
    expect(again.schemaVersion).toBe(6);
    expect(datasetDefinitionDocument.parse(again)).toEqual({
      value: opened.value,
      upgradedFrom: null,
    });
  });

  it("la 3 exige la columna de cada rango: un rango sin ella no se guarda", () => {
    const { schemaVersion: _version, ...withoutColumn } = savedV2;
    expect(() => datasetDefinitionDocument.serialize(withoutColumn as never)).toThrow();
    // And 2 does not admit the column: the conversion goes one way only.
    expect(() =>
      datasetDefinitionDocument.parse({
        ...savedV2,
        parameters: [{ ...rangeV2, column: "fecha_compra" }],
      }),
    ).toThrow();
  });

  it("la columna de un rango tiene que ser una fecha medida, una sola vez", () => {
    const range = (column: string | null) =>
      ({ ...rangeV2, column }) as Extract<DatasetParameter, { type: "date_range" }>;
    const columns = [
      plainColumn("fecha_compra", "date"),
      plainColumn("momento", "datetime"),
      plainColumn("tienda", "text"),
      plainColumn("dia", "date"),
      plainColumn("dia", "date"),
    ];
    const problems = (column: string | null, measured = columns) =>
      checkDatasetDefinition({
        ...emptyDatasetDefinition(),
        parameters: [range(column)],
        columns: measured,
      }).map((p) => `${p.path}:${p.problem}`);
    expect(problems("fecha_compra")).toEqual([]);
    expect(problems("momento")).toEqual([]);
    expect(problems(null)).toEqual([]);
    expect(problems("fecha_alta")).toEqual(["parameters[0].column:range_column_missing"]);
    expect(problems("tienda")).toEqual(["parameters[0].column:range_column_not_date"]);
    expect(problems("dia")).toEqual(["parameters[0].column:range_column_ambiguous"]);
    // Without a measured result there is nothing to choose it from.
    expect(problems("fecha_compra", [])).toEqual(["parameters[0].column:range_column_missing"]);
  });

  it("el motor lee el rango sin la columna", () => {
    const range = { ...rangeV2, column: "fecha_compra" } as Extract<
      DatasetParameter,
      { type: "date_range" }
    >;
    expect(queryParameterOf(range)).toEqual(rangeV2);
    const plain = text("tienda");
    expect(queryParameterOf(plain)).toBe(plain);
  });
});

describe("dataset-definition: de la versión 3 a la 4 (ADR 0223)", () => {
  const amount = { ...oldColumn("venta", "decimal"), label: "Venta", format: "currency" };
  const savedV3 = { schemaVersion: 3, parameters: [], columns: [{ ...amount, decimals: 0 }] };

  it("un dataset guardado en la 3 sigue abriendo, sin moneda ni unidad en sus columnas", () => {
    const opened = datasetDefinitionDocument.parse(savedV3);
    expect(opened.upgradedFrom).toBe(3);
    expect(opened.value.columns).toEqual([{ ...amount, decimals: 0, currency: null, unit: null }]);
    expect(checkDatasetDefinition(opened.value)).toEqual([]);
  });

  it("la 3 no admite lo nuevo: la conversión es de un solo sentido", () => {
    for (const column of [
      { ...amount, currency: "USD" },
      { ...oldColumn("peso", "decimal"), format: "number", unit: "kg" },
      { ...oldColumn("anio", "integer"), format: "plain" },
    ]) {
      expect(() => datasetDefinitionDocument.parse({ ...savedV3, columns: [column] })).toThrow();
    }
  });

  it("la moneda es de un monto y la unidad, de un número", () => {
    const column = (over: Partial<DatasetDefinition["columns"][number]>) => ({
      ...plainColumn("valor", "decimal"),
      ...over,
    });
    const problems = (over: Partial<DatasetDefinition["columns"][number]>) =>
      checkDatasetDefinition({
        ...emptyDatasetDefinition(),
        columns: [column(over)],
      }).map((p) => `${p.path}:${p.problem}`);
    expect(problems({ format: "currency", currency: "USD" })).toEqual([]);
    expect(problems({ format: "number", unit: "kg", decimals: 1 })).toEqual([]);
    expect(problems({ format: "plain", decimals: 0 })).toEqual([]);
    expect(problems({ format: "number", currency: "USD" })).toEqual([
      "columns[0].currency:currency_without_amount",
    ]);
    expect(problems({ format: "currency", unit: "kg" })).toEqual([
      "columns[0].unit:unit_without_number",
    ]);
    expect(problems({ format: "number", unit: "k\ng" })).toEqual([
      "columns[0].unit:unit_without_number",
    ]);
    // An ISO 4217 code is three upper case letters.
    expect(() =>
      datasetDefinitionDocument.serialize({
        ...emptyDatasetDefinition(),
        columns: [column({ format: "currency", currency: "usd" })],
      }),
    ).toThrow();
  });
});

describe("dataset-definition: de la versión 4 a la 5 (ADR 0275)", () => {
  const saved = {
    schemaVersion: 4,
    parameters: [],
    columns: [plainColumn("venta", "decimal")],
  };
  const detail = "0b0f8a52-4a0e-4f7b-9a55-2f7a7f7b6c11";

  it("un dataset de antes abre sin leer de otros ni declararse resumen", () => {
    const opened = datasetDefinitionDocument.parse(saved);
    expect(opened.upgradedFrom).toBe(4);
    expect(opened.value.references).toEqual([]);
    expect(opened.value.summaryOf).toBeNull();
  });

  it("la 4 no admite lo nuevo", () => {
    expect(() => datasetDefinitionDocument.parse({ ...saved, references: [] })).toThrow();
    expect(() => datasetDefinitionDocument.parse({ ...saved, summaryOf: null })).toThrow();
  });

  it("un nombre de tabla es simple y no se repite", () => {
    const references = (...names: string[]) => ({
      ...emptyDatasetDefinition(),
      references: names.map((name) => ({ name, datasetId: detail })),
    });
    // The document rejects what the database does not take as a name.
    for (const name of ["Ventas", "1a", "con espacio", "a-b", "", "x".repeat(64), 'a"b']) {
      expect(() => datasetDefinitionDocument.serialize(references(name))).toThrow();
    }
    for (const name of ["año", "índice_2", "straße", "売上", "продажи", "ñ".repeat(31)]) {
      expect(() => datasetDefinitionDocument.serialize(references(name))).not.toThrow();
      expect(checkDatasetDefinition(references(name))).toEqual([]);
    }
    // On saving: upper case of any language, signs that are not letters, and the byte cap.
    for (const name of ["Ñandú", "a×b", "ñ".repeat(32)]) {
      expect(checkDatasetDefinition(references(name))).toEqual([
        { path: "references[0].name", problem: "bad_name" },
      ]);
    }
    expect(checkDatasetDefinition(references("ventas", "stock"))).toEqual([]);
    expect(checkDatasetDefinition(references("ventas", "ventas"))).toEqual([
      { path: "references[1].name", problem: "duplicate_name" },
    ]);
  });

  const summary = (
    columns: NonNullable<DatasetDefinition["summaryOf"]>["columns"],
  ): DatasetDefinition => ({
    ...emptyDatasetDefinition(),
    columns: [
      plainColumn("mes", "date"),
      plainColumn("tienda", "text"),
      plainColumn("venta", "decimal"),
      plainColumn("filas", "integer"),
    ],
    summaryOf: { datasetId: detail, columns },
  });
  const rows = { kind: "count", column: "filas", source: null } as const;
  const problems = (definition: DatasetDefinition) =>
    checkDatasetDefinition(definition).map((p) => `${p.path}:${p.problem}`);

  it("un resumen dice por qué agrupa y qué cuenta trae, con las filas de cada grupo", () => {
    const definition = summary([
      { kind: "group", column: "mes", source: "fecha", cut: { grain: "month", zone: null } },
      { kind: "group", column: "tienda", source: "tienda", cut: null },
      { kind: "sum", column: "venta", source: "venta" },
      rows,
    ]);
    expect(problems(definition)).toEqual([]);
    expect(
      datasetDefinitionDocument.parse(datasetDefinitionDocument.serialize(definition)),
    ).toEqual({ value: definition, upgradedFrom: null });
  });

  it("lo que no calza con sus columnas no se guarda como versión", () => {
    expect(
      problems(
        summary([
          {
            kind: "group",
            column: "tienda",
            source: "tienda",
            cut: { grain: "month", zone: null },
          },
          { kind: "sum", column: "mes", source: "venta" },
          { kind: "max", column: "ninguna", source: "venta" },
          { kind: "min", column: "venta", source: "venta" },
          { kind: "sum", column: "venta", source: "venta" },
        ]),
      ),
    ).toEqual([
      "summaryOf.columns[0].cut:summary_grain_not_date",
      "summaryOf.columns[1].column:summary_not_a_number",
      "summaryOf.columns[2].column:summary_column_missing",
      "summaryOf.columns[4].column:duplicate_name",
      "summaryOf.columns:summary_without_row_count",
    ]);
  });

  it("un corte de fecha dice su calendario, sin valores supuestos", () => {
    const cut = (value: object) =>
      summary([{ kind: "group", column: "mes", source: "fecha", cut: value as never }, rows]);
    for (const good of [
      { grain: "hour", zone: "UTC" },
      { grain: "day", zone: null },
      { grain: "week", weekStart: 7, zone: null },
      { grain: "quarter", yearStartMonth: 4, zone: null },
      { grain: "year", yearStartMonth: 1, zone: "America/Bogota" },
    ]) {
      expect(problems(cut(good))).toEqual([]);
      expect(() => datasetDefinitionDocument.serialize(cut(good))).not.toThrow();
    }
    for (const bad of [
      { grain: "month" },
      { grain: "week", zone: null },
      { grain: "quarter", zone: null },
      { grain: "year", yearStartMonth: 13, zone: null },
    ]) {
      expect(() => datasetDefinitionDocument.serialize(cut(bad))).toThrow();
    }
    for (const zone of ["Marte/Olimpo", "+05:00"]) {
      expect(problems(cut({ grain: "day", zone }))).toEqual([
        "summaryOf.columns[0].cut.zone:summary_zone_unknown",
      ]);
    }
  });

  it("una columna repetida en el resultado no sirve de nombre", () => {
    const definition = summary([rows]);
    definition.columns.push(plainColumn("filas", "integer"));
    expect(problems(definition)).toEqual(["summaryOf.columns[0].column:summary_column_ambiguous"]);
  });
});

it("remeasuring a v5 date leaves it undeclared and keeps its label", () => {
  const date = plainColumn("event", "date");
  const labeled = { ...date, label: "Delivery" };
  const old = { ...emptyDatasetDefinition(), columns: [labeled], schemaVersion: 5 };
  const opened = datasetDefinitionDocument.parse(old);
  const measured = mergeMeasuredColumns(opened.value.columns, [date]);
  expect(measured).toEqual([labeled]);
  expect(measured[0]).not.toHaveProperty("dateUnit");
});

it("opens v5 without a date unit and validates explicit declarations in v6", () => {
  const date = plainColumn("day", "date");
  const old = { ...emptyDatasetDefinition(), columns: [date], schemaVersion: 5 };
  const opened = datasetDefinitionDocument.parse(old);
  expect(opened.upgradedFrom).toBe(5);
  expect(opened.value.columns).toEqual([date]);
  const weekly = { ...date, dateUnit: "week" as const };
  const definition = { ...opened.value, columns: [weekly] };
  expect(mergeMeasuredColumns([weekly], [date])).toEqual([weekly]);
  expect(mergeMeasuredColumns([weekly], [plainColumn("day", "datetime")])[0]).not.toHaveProperty(
    "dateUnit",
  );
  expect(
    datasetDefinitionDocument.parse(datasetDefinitionDocument.serialize(definition)).value,
  ).toEqual(definition);
  expect(() => datasetDefinitionDocument.parse({ ...old, columns: [weekly] })).toThrow();
  expect(() =>
    datasetDefinitionDocument.parse({
      ...old,
      schemaVersion: 6,
      columns: [{ ...date, dateUnit: "invalid" }],
    }),
  ).toThrow();
  expect(checkDatasetDefinition(definition)).toEqual([]);
  expect(
    checkDatasetDefinition({
      ...definition,
      columns: [weekly, date, { ...weekly, name: "total", type: "integer" }],
    }),
  ).toEqual([
    { path: "columns[0].dateUnit", problem: "date_unit_ambiguous" },
    { path: "columns[2].dateUnit", problem: "date_unit_not_date" },
  ]);
  expect(
    compareDatasetContents({ query: "", definition: opened.value }, { query: "", definition })
      .columns.adjusted,
  ).toEqual([{ name: "day", fields: ["dateUnit"] }]);
});

describe("documento del dataset", () => {
  it("se guarda con su versión de esquema y se lee igual", () => {
    const saved = datasetDefinitionDocument.serialize(defOf(text("region")));
    expect(saved).toMatchObject({ schemaVersion: 6 });
    expect(datasetDefinitionDocument.parse(saved)).toEqual({
      value: defOf(text("region")),
      upgradedFrom: null,
    });
  });

  it("rechaza lo que no es un parámetro de esta versión", () => {
    const unknownType = { parameters: [{ ...text("a"), type: "regex" }], columns: [] };
    expect(() => datasetDefinitionDocument.serialize(unknownType as never)).toThrow();
    const extra = { ...emptyDatasetDefinition(), extra: 1 };
    expect(() => datasetDefinitionDocument.serialize(extra as never)).toThrow();
    for (const name of ["Region", "1a", "con espacio", "a-b", "", "x".repeat(41)]) {
      expect(() => datasetDefinitionDocument.serialize(defOf(text(name)))).toThrow();
    }
    expect(() => datasetDefinitionDocument.serialize(defOf(text("x".repeat(40))))).not.toThrow();
  });
});

describe("checkDatasetDefinition", () => {
  it("no hay problemas en una definición vacía ni en una bien armada", () => {
    expect(checkDatasetDefinition(emptyDatasetDefinition())).toEqual([]);
    expect(problemsOf(text("a"), text("b"))).toEqual([]);
  });

  it("nombres repetidos o reservados", () => {
    expect(problemsOf(text("a"), text("a"))).toEqual(["parameters[1].name:duplicate_name"]);
    expect(problemsOf(text("user"), text("now"), text("workspace"))).toEqual([
      "parameters[0].name:reserved_name",
      "parameters[1].name:reserved_name",
      "parameters[2].name:reserved_name",
    ]);
  });

  it("el valor por defecto de un texto cumple el largo", () => {
    const base = { minLength: 3, maxLength: 5 };
    expect(problemsOf(text("a", { default: "ab", validation: base }))).toEqual([
      "parameters[0].default:default_invalid",
    ]);
    expect(problemsOf(text("a", { default: "abcdef", validation: base }))).toEqual([
      "parameters[0].default:default_invalid",
    ]);
    expect(problemsOf(text("a", { default: "abcd", validation: base }))).toEqual([]);
    expect(problemsOf(text("a", { validation: { minLength: 9, maxLength: 2 } }))).toEqual([
      "parameters[0].validation:min_above_max",
    ]);
  });

  it("números: entero, mínimo y máximo", () => {
    const n = (over: Record<string, unknown>) =>
      ({
        name: "n",
        label: null,
        required: true,
        type: "number",
        default: null,
        validation: { min: null, max: null, integer: false },
        ...over,
      }) as DatasetParameter;
    expect(
      problemsOf(n({ default: 1.5, validation: { min: null, max: null, integer: true } })),
    ).toEqual(["parameters[0].default:default_invalid"]);
    expect(problemsOf(n({ default: 11, validation: { min: 0, max: 10, integer: false } }))).toEqual(
      ["parameters[0].default:default_invalid"],
    );
    expect(problemsOf(n({ validation: { min: 5, max: 1, integer: false } }))).toEqual([
      "parameters[0].validation:min_above_max",
    ]);
    expect(problemsOf(n({ default: 10, validation: { min: 0, max: 10, integer: true } }))).toEqual(
      [],
    );
  });

  it("fechas: reales, en orden, dentro de los límites", () => {
    const d = (over: Record<string, unknown>) =>
      ({
        name: "d",
        label: null,
        required: false,
        type: "date",
        default: null,
        validation: { min: null, max: null },
        ...over,
      }) as DatasetParameter;
    expect(problemsOf(d({ default: { kind: "fixed", value: "2026-02-30" } }))).toEqual([
      "parameters[0].default:invalid_date",
    ]);
    expect(problemsOf(d({ validation: { min: "2026-05-01", max: "2026-01-01" } }))).toEqual([
      "parameters[0].validation:min_above_max",
    ]);
    expect(
      problemsOf(
        d({
          default: { kind: "fixed", value: "2026-12-01" },
          validation: { min: null, max: "2026-06-30" },
        }),
      ),
    ).toEqual(["parameters[0].default:default_invalid"]);
    expect(problemsOf(d({ default: { kind: "relative", preset: "today" } }))).toEqual([]);
  });

  it("a date of a year under 100 is a real date", () => {
    const fixed = (value: string) =>
      problemsOf({
        name: "d",
        label: null,
        required: false,
        type: "date",
        default: { kind: "fixed", value },
        validation: { min: null, max: null },
      } as DatasetParameter);
    for (const value of ["0001-01-01", "0004-02-29", "0099-12-31", "0100-01-01", "9999-12-31"]) {
      expect(fixed(value)).toEqual([]);
    }
    // What does not exist keeps being said: year 0, and a 29 February of a common year.
    for (const value of ["0000-01-01", "0099-02-29", "0100-02-29"]) {
      expect(fixed(value)).toEqual(["parameters[0].default:invalid_date"]);
    }
  });

  it("rangos de fechas: orden, largo máximo y los días de últimos N días", () => {
    const r = (over: Record<string, unknown>) =>
      ({
        name: "r",
        label: null,
        required: false,
        type: "date_range",
        default: null,
        validation: { maxDays: null },
        column: null,
        ...over,
      }) as DatasetParameter;
    expect(
      problemsOf(r({ default: { kind: "fixed", from: "2026-03-10", to: "2026-03-01" } })),
    ).toEqual(["parameters[0].default:default_invalid"]);
    expect(
      problemsOf(
        r({
          default: { kind: "fixed", from: "2026-01-01", to: "2026-03-01" },
          validation: { maxDays: 30 },
        }),
      ),
    ).toEqual(["parameters[0].default:default_invalid"]);
    expect(
      problemsOf(
        r({ default: { kind: "relative", preset: "last_days", days: null, previous: false } }),
      ),
    ).toEqual(["parameters[0].default.days:days_mismatch"]);
    expect(
      problemsOf(
        r({ default: { kind: "relative", preset: "this_month", days: 5, previous: false } }),
      ),
    ).toEqual(["parameters[0].default.days:days_mismatch"]);
    expect(
      problemsOf(
        r({ default: { kind: "relative", preset: "last_days", days: 7, previous: true } }),
      ),
    ).toEqual([]);
    // A default of more days than the maximum does not serve: it would fail every time it is used.
    const lastDays = (days: number) =>
      r({
        default: { kind: "relative", preset: "last_days", days, previous: false },
        validation: { maxDays: 30 },
      });
    expect(problemsOf(lastDays(31))).toEqual(["parameters[0].default:default_invalid"]);
    expect(problemsOf(lastDays(30))).toEqual([]);
  });

  it("listas y opciones", () => {
    const list = (over: Record<string, unknown>) =>
      ({
        name: "l",
        label: null,
        required: false,
        type: "list",
        itemType: "text",
        default: null,
        validation: { maxItems: null },
        ...over,
      }) as DatasetParameter;
    expect(problemsOf(list({ default: ["a", 2] }))).toEqual([
      "parameters[0].default:default_invalid",
    ]);
    expect(problemsOf(list({ itemType: "number", default: [1, 2] }))).toEqual([]);
    expect(problemsOf(list({ default: ["a", "b", "c"], validation: { maxItems: 2 } }))).toEqual([
      "parameters[0].default:default_invalid",
    ]);
    const choice = (over: Record<string, unknown>) =>
      ({
        name: "c",
        label: null,
        required: false,
        type: "choice",
        options: [
          { value: "a", label: null },
          { value: "b", label: "Be" },
        ],
        default: null,
        ...over,
      }) as DatasetParameter;
    expect(problemsOf(choice({ default: "z" }))).toEqual(["parameters[0].default:default_invalid"]);
    expect(
      problemsOf(
        choice({
          options: [
            { value: "a", label: null },
            { value: "a", label: null },
          ],
        }),
      ),
    ).toEqual(["parameters[0].options:duplicate_option"]);
    expect(problemsOf(choice({ default: "b" }))).toEqual([]);
  });

  it("junta todos los problemas, no solo el primero", () => {
    expect(
      problemsOf(text("user"), text("b", { validation: { minLength: 5, maxLength: 1 } })),
    ).toHaveLength(2);
  });
});

describe("normalizeDatasetFolder", () => {
  it("limpia los espacios y los segmentos vacíos", () => {
    expect(normalizeDatasetFolder(" Ventas // Mensual / ")).toBe("Ventas/Mensual");
    expect(normalizeDatasetFolder("   ")).toBeNull();
    expect(normalizeDatasetFolder("/")).toBeNull();
    expect(normalizeDatasetFolder(null)).toBeNull();
  });

  it("rechaza lo demasiado profundo, largo o con caracteres de control", () => {
    expect(normalizeDatasetFolder("a/b/c/d")).toBe("a/b/c/d");
    expect(normalizeDatasetFolder("a/b/c/d/e")).toBeUndefined();
    expect(normalizeDatasetFolder("x".repeat(61))).toBeUndefined();
    expect(normalizeDatasetFolder("a\u0000b")).toBeUndefined();
    expect(normalizeDatasetFolder("a b")).toBeUndefined();
    expect(normalizeDatasetFolder("a\u0085b")).toBeUndefined();
  });
});

describe("compareDatasetContents", () => {
  const content = (query: string, definition = emptyDatasetDefinition()): DatasetContent => ({
    query,
    definition,
  });

  it("dos contenidos iguales son idénticos", () => {
    const same = compareDatasetContents(content("select 1"), content("select 1"));
    expect(same).toMatchObject({ identical: true, query: { changed: false, lines: null } });
  });

  it("marca las líneas quitadas y agregadas, con las que siguen igual", () => {
    const diff = compareDatasetContents(content("a\nb\nc\nd"), content("a\nB\nc\nd\ne"));
    expect(diff.query.lines).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "B" },
      { kind: "same", text: "c" },
      { kind: "same", text: "d" },
      { kind: "added", text: "e" },
    ]);
  });

  it("un texto que se vació o que se llenó", () => {
    expect(compareDatasetContents(content(""), content("x")).query.lines).toEqual([
      { kind: "removed", text: "" },
      { kind: "added", text: "x" },
    ]);
  });

  it("con textos enormes y distintos no calcula el detalle, pero dice que cambió", () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join("\n");
    const diff = compareDatasetContents(content(a), content(b));
    expect(diff.query).toEqual({ changed: true, lines: null });
    expect(diff.identical).toBe(false);
  });

  it("parámetros agregados, quitados, cambiados y reordenados", () => {
    const from = defOf(text("a"), text("b"), text("c"));
    const to = defOf(text("c"), text("a", { label: "A" }), text("d"));
    const diff = compareDatasetContents(content("q", from), content("q", to));
    expect(diff.parameters).toEqual({
      added: ["d"],
      removed: ["b"],
      changed: [{ name: "a", fields: ["label"] }],
      reordered: true,
    });
    expect(diff.identical).toBe(false);
    // Same order, none changes.
    expect(
      compareDatasetContents(
        content("q", defOf(text("a"), text("b"))),
        content("q", defOf(text("a"), text("b"))),
      ).parameters.reordered,
    ).toBe(false);
  });

  it("columnas agregadas, quitadas y con otro tipo", () => {
    const from: DatasetDefinition = {
      ...emptyDatasetDefinition(),
      columns: [plainColumn("a", "text"), plainColumn("b", "integer")],
    };
    const to: DatasetDefinition = {
      ...emptyDatasetDefinition(),
      columns: [plainColumn("a", "decimal"), plainColumn("c", "date")],
    };
    const diff = compareDatasetContents(content("q", from), content("q", to));
    expect(diff.columns).toEqual({
      added: [plainColumn("c", "date")],
      removed: [plainColumn("b", "integer")],
      changed: [{ name: "a", from: "text", to: "decimal" }],
      adjusted: [{ name: "a", fields: ["role"] }],
      reordered: false,
    });
  });

  it("los ajustes de una columna cuentan como cambio, y se dice cuáles", () => {
    const from: DatasetDefinition = {
      ...emptyDatasetDefinition(),
      columns: [plainColumn("ventas", "decimal")],
    };
    const to: DatasetDefinition = {
      ...emptyDatasetDefinition(),
      columns: [
        {
          ...plainColumn("ventas", "decimal"),
          label: "Ventas",
          format: "currency",
        },
      ],
    };
    const diff = compareDatasetContents(content("q", from), content("q", to));
    expect(diff.identical).toBe(false);
    expect(diff.columns.adjusted).toEqual([{ name: "ventas", fields: ["label", "format"] }]);
    expect(diff.columns.changed).toEqual([]);
  });

  it("las mismas columnas en otro orden no son idénticas: las filas van por posición", () => {
    const columns = (...names: string[]): DatasetDefinition => ({
      ...emptyDatasetDefinition(),
      columns: names.map((name) => plainColumn(name, "integer")),
    });
    const diff = compareDatasetContents(
      content("q", columns("a", "b")),
      content("q", columns("b", "a")),
    );
    expect(diff.identical).toBe(false);
    expect(diff.columns).toEqual({
      added: [],
      removed: [],
      changed: [],
      adjusted: [],
      reordered: true,
    });
    expect(
      compareDatasetContents(content("q", columns("a", "b")), content("q", columns("a", "b", "c")))
        .columns.reordered,
    ).toBe(false);
  });

  it("dos columnas con el mismo nombre no se pisan", () => {
    const from: DatasetDefinition = {
      ...emptyDatasetDefinition(),
      columns: [plainColumn("x", "integer")],
    };
    const to: DatasetDefinition = {
      ...emptyDatasetDefinition(),
      columns: [plainColumn("x", "integer"), plainColumn("x", "text")],
    };
    const diff = compareDatasetContents(content("q", from), content("q", to));
    expect(diff.identical).toBe(false);
    expect(diff.columns).toEqual({
      added: [plainColumn("x", "text")],
      removed: [],
      changed: [],
      adjusted: [],
      reordered: false,
    });
    // The second changes type, the first does not.
    const retyped: DatasetDefinition = {
      ...emptyDatasetDefinition(),
      columns: [plainColumn("x", "integer"), plainColumn("x", "date")],
    };
    expect(compareDatasetContents(content("q", to), content("q", retyped)).columns.changed).toEqual(
      [{ name: "x", from: "text", to: "date" }],
    );
  });

  it("idéntico es exacto, aunque el resumen por nombre no vea la diferencia", () => {
    // A half-done draft may bring two parameters with the same name.
    const from = defOf(text("a"));
    const to = defOf(text("a", { label: "otra" }), text("a"));
    const diff = compareDatasetContents(content("q", from), content("q", to));
    expect(diff.parameters).toEqual({ added: [], removed: [], changed: [], reordered: false });
    expect(diff.identical).toBe(false);
  });
});
