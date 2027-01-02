import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkDataModelDatasets,
  DATA_MODEL_MAX_BYTES,
  DATA_MODEL_MAX_MEASURES,
  DATA_MODEL_MAX_RELATIONS,
  DATA_MODEL_MAX_TABLES,
  type DataModel,
  dataModelDatasetIds,
  dataModelDocument,
  dataModelPaths,
  emptyDataModel,
  serializeDataModel,
  validateDataModel,
} from "./data-model";
import { type DatasetColumnType, type DatasetParameter, plainColumn } from "./datasets";

type Json = Record<string, unknown>;

const fixture = (name: string, version = dataModelDocument.currentVersion): Json =>
  JSON.parse(
    readFileSync(
      new URL(`../fixtures/data-model/v${version}-${name}.json`, import.meta.url),
      "utf8",
    ),
  );

/** The document with a value changed at `path`. `undefined` removes it. */
function change(raw: Json, path: string, value: unknown): Json {
  const copy = structuredClone(raw);
  const keys = path.split("/").slice(1);
  const last = keys.pop() ?? "";
  let node: Json = copy;
  for (const key of keys) node = node[key] as Json;
  if (value === undefined) delete node[last];
  else node[last] = value;
  return copy;
}

/** The problems as `path reason`, or `[]` if valid. */
function problemsOf(raw: unknown): string[] {
  const checked = validateDataModel(raw);
  return checked.ok ? [] : checked.problems.map((p) => `${p.path} ${p.reason}`);
}

function valid(raw: unknown): DataModel {
  const checked = validateDataModel(raw);
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  return checked.model;
}

const all = fixture("all-parts");

describe("el documento del modelo", () => {
  it("dos negocios distintos valen sin tocar código, y también uno vacío", () => {
    expect(problemsOf(all)).toEqual([]);
    expect(problemsOf(fixture("other-business"))).toEqual([]);
    expect(problemsOf(fixture("formulas"))).toEqual([]);
    expect(problemsOf(serializeDataModel(emptyDataModel()))).toEqual([]);
  });

  it("guardar y abrir no cambia nada", () => {
    expect(serializeDataModel(valid(all))).toEqual(all);
  });

  it("uno de una versión más nueva no se abre ni se recorta", () => {
    expect(problemsOf({ ...all, schemaVersion: 4 })).toEqual(["/schemaVersion newer_version"]);
  });

  it("uno de la versión 1 se abre sin cambiar ninguna medida", () => {
    const old = fixture("all-parts", 1);
    const opened = validateDataModel(old);
    expect(opened.ok && opened.upgradedFrom).toBe(1);
    expect(serializeDataModel(valid(old))).toEqual({ ...old, schemaVersion: 3 });
    // And one that says it is from 1 does not bring silently what belongs to 2.
    const formula = { value: { kind: "formula", formula: { kind: "measure", name: "venta" } } };
    expect(problemsOf(change(all, "/measures/doble", formula))).toEqual([]);
    expect(problemsOf(change(old, "/measures/doble", formula)).length).toBeGreaterThan(0);
    expect(problemsOf(change(old, "/rates/dateUsed", "asked"))).toEqual([
      "/rates/dateUsed unknown_key",
    ]);
  });
});

describe("the sets of a model (ADR 0430)", () => {
  const sets = fixture("sets");

  it("one of version 2 says the same, and cannot bring what belongs to 3", () => {
    const old = fixture("all-parts", 2);
    const opened = validateDataModel(old);
    expect(opened.ok && opened.upgradedFrom).toBe(2);
    expect(serializeDataModel(valid(old))).toEqual({ ...old, schemaVersion: 3 });
    expect(problemsOf({ ...sets, schemaVersion: 2 })).toEqual(
      expect.arrayContaining(["/sets unknown_key"]),
    );
  });

  it("a model with one is kept whole", () => {
    expect(serializeDataModel(valid(sets))).toEqual(sets);
  });

  const set = "/sets/con_movimiento";
  it.each<[string, string, unknown, string[]]>([
    [
      "a dimension that is not there",
      `${set}/dimension`,
      "ala",
      [`${set}/dimension unknown_dimension`],
    ],
    ["the date of the model", `${set}/dimension`, "dia", [`${set}/dimension set_of_dates`]],
    ["a measure that is not there", `${set}/has`, "camas_libres", [`${set}/has unknown_name`]],
    [
      "a measure that looks at a set, also at this one",
      `${set}/has`,
      "camas_en_uso",
      [`${set}/has set_measure_not_plain`],
    ],
    [
      "a measure that looks at a set nobody declared",
      "/measures/camas_en_uso/sets",
      ["cerrados"],
      ["/measures/camas_en_uso/sets/0 unknown_set"],
    ],
    [
      "the same set twice on a measure",
      "/measures/camas_en_uso/sets",
      ["con_movimiento", "con_movimiento"],
      ["/measures/camas_en_uso/sets/1 repeated"],
    ],
    [
      "a table that does not reach what the set is made of",
      "/relations/cama_pabellon",
      undefined,
      ["/measures/camas_en_uso/sets/0 unreachable_table"],
    ],
    [
      "one day back, which is the period itself",
      `${set}/atLeastDays`,
      1,
      [`${set}/atLeastDays too_small`],
    ],
  ])("refuses %s", (_name, path, value, expected) => {
    expect(problemsOf(change(sets, path, value))).toEqual(expected);
  });

  it("a measure that looks at the other period does not say which values have it", () => {
    const grown = {
      value: {
        kind: "formula",
        formula: { kind: "call", fn: "change", args: [{ kind: "measure", name: "atenciones" }] },
      },
    };
    const changed = change(change(sets, "/measures/crece", grown), `${set}/has`, "crece");
    expect(problemsOf(changed)).toEqual([`${set}/has set_measure_not_plain`]);
  });
});

describe("a cut that goes by another column (ADR 0462)", () => {
  const ordered = change(all, "/dimensions/producto/orderBy", "producto_id");

  it("is kept, and one of version 2 cannot bring it", () => {
    expect(serializeDataModel(valid(ordered))).toEqual(ordered);
    expect(
      problemsOf(change(fixture("all-parts", 2), "/dimensions/producto/orderBy", "producto_id")),
    ).toEqual(["/dimensions/producto/orderBy unknown_key"]);
  });

  it("is not for a date, nor by itself", () => {
    expect(problemsOf(change(all, "/dimensions/apertura/orderBy", "nombre"))).toEqual([
      "/dimensions/apertura/orderBy order_of_dates",
    ]);
    expect(problemsOf(change(all, "/dimensions/producto/orderBy", "nombre"))).toEqual([
      "/dimensions/producto/orderBy order_by_itself",
    ]);
  });
});

describe("lo que el modelo rechaza, con su ruta", () => {
  const ventas = "/tables/ventas";
  it.each<[string, string, unknown, string[]]>([
    [
      "muchos a muchos, nombrando la relación",
      "/relations/venta_sucursal/cardinality",
      "many_to_many",
      ["/relations/venta_sucursal/cardinality not_allowed"],
    ],
    [
      "una relación hacia una tabla que no está",
      "/relations/venta_producto/to",
      "bodegas",
      ["/relations/venta_producto/to unknown_table"],
    ],
    [
      "una relación consigo misma",
      "/relations/jefatura",
      {
        from: "sucursales",
        to: "sucursales",
        on: [{ from: "madre_id", to: "sucursal_id" }],
        cardinality: "many_to_one",
        default: false,
      },
      ["/relations/jefatura/to self_relation"],
    ],
    [
      "dos relaciones marcadas entre las mismas tablas",
      "/relations/venta_sucursal_entrega/default",
      true,
      [
        "/relations/venta_sucursal_entrega/default two_defaults",
        "/measures/venta/format/currency/columns/1/table ambiguous_path",
      ],
    ],
    [
      "dos relaciones y ninguna marcada, si una medida pasa por ahí",
      "/relations/venta_sucursal/default",
      false,
      ["/measures/venta/format/currency/columns/1/table ambiguous_path"],
    ],
    [
      "una relación con el calendario",
      "/relations/venta_dia",
      {
        from: "ventas",
        to: "calendario",
        on: [{ from: "dia_despacho", to: "dia" }],
        cardinality: "many_to_one",
        default: false,
      },
      ["/relations/venta_dia/to relation_with_calendar"],
    ],
    [
      "una relación hacia una foto sin su fecha",
      "/relations/venta_saldo",
      {
        from: "ventas",
        to: "saldos",
        on: [{ from: "sucursal_id", to: "sucursal_id" }],
        cardinality: "many_to_one",
        default: false,
      },
      ["/relations/venta_saldo/on snapshot_date_missing"],
    ],
    [
      "una relación de uno a uno desde una foto sin su fecha",
      "/relations/saldo_ficha",
      {
        from: "existencias",
        to: "sucursal_ficha",
        on: [{ from: "sucursal_id", to: "sucursal_id" }],
        cardinality: "one_to_one",
        default: false,
      },
      ["/relations/saldo_ficha/on snapshot_date_missing"],
    ],
    [
      "la misma columna como hora local y como momento",
      "/dimensions/momento",
      { table: "ventas", column: "momento", date: "local" },
      ["/dimensions/momento/date date_kinds_differ"],
    ],
    [
      "una relación que une una hora local con un momento",
      "/relations/venta_saldo",
      {
        from: "encabezados",
        to: "saldos",
        on: [
          { from: "sucursal_id", to: "sucursal_id" },
          { from: "emitida", to: "anotado" },
        ],
        cardinality: "many_to_one",
        default: false,
        validity: {
          since: "vale_desde",
          until: "vale_hasta",
          kind: "local",
          at: { column: "emitida", kind: "local" },
        },
      },
      ["/relations/venta_saldo/on/1 date_kinds_differ"],
    ],
    [
      "una vigencia que no dice cómo se leen sus fechas",
      "/relations/venta_zona/validity/kind",
      undefined,
      ["/relations/venta_zona/validity/kind not_allowed"],
    ],
    [
      "tasas que no dicen cómo se lee su fecha",
      "/rates/dateKind",
      undefined,
      ["/rates/dateKind not_allowed"],
    ],
    [
      "una foto sin llave",
      "/tables/existencias/key",
      undefined,
      ["/tables/existencias/key required"],
    ],
    [
      "la fecha de la foto en su llave",
      "/tables/existencias/key",
      ["producto_id", "dia"],
      ["/tables/existencias/key/1 date_in_key"],
    ],
    [
      "una columna repetida en la llave",
      `${ventas}/key`,
      ["linea", "linea"],
      [`${ventas}/key/1 repeated`],
    ],
    [
      "un detalle que no es de siempre ni del calendario",
      "/tables/metas/date/grain",
      "quincena",
      ["/tables/metas/date/grain unknown_level"],
    ],
    [
      "otra fecha con el nombre de una relación",
      `${ventas}/otherDates/venta_producto`,
      { column: "dia_pago", kind: "local", grain: "day" },
      [`${ventas}/otherDates/venta_producto duplicate_name`],
    ],
    [
      "la misma otra fecha en dos tablas",
      "/tables/encabezados/otherDates",
      { despacho: { column: "dia", kind: "local", grain: "day" } },
      ["/tables/encabezados/otherDates/despacho duplicate_name"],
    ],
    [
      "una foto que no dice cómo se junta en el tiempo",
      "/measures/existencia/overTime",
      undefined,
      ["/measures/existencia/overTime over_time_required"],
    ],
    [
      "sumar fotos entre fechas",
      "/measures/existencia/overTime",
      "sum",
      ["/measures/existencia/overTime not_allowed"],
    ],
    [
      "juntar en el tiempo una medida de movimientos",
      "/measures/kilos/overTime",
      "last",
      ["/measures/kilos/overTime over_time_not_allowed"],
    ],
    [
      "sumar una columna de otra tabla, que se repetiría",
      "/measures/kilos/value",
      { kind: "aggregate", agg: "sum", column: "flete", columnTable: "encabezados" },
      ["/measures/kilos/value/columnTable unknown_key"],
    ],
    [
      "contar en una tabla a la que no se llega",
      "/measures/clientes/value/columnTable",
      "metas",
      ["/measures/clientes/value/columnTable unreachable_table"],
    ],
    [
      "un conteo con moneda",
      "/measures/lineas/format",
      { kind: "currency", currency: { kind: "workspace" } },
      ["/measures/lineas/format/kind currency_on_count"],
    ],
    [
      "un monto sin decir su moneda",
      "/measures/meta/format/currency",
      undefined,
      ["/measures/meta/format/currency required"],
    ],
    [
      "una medida con el nombre de una dimensión",
      "/measures/zona",
      { table: "ventas", value: { kind: "aggregate", agg: "count_rows" } },
      ["/measures/zona duplicate_name"],
    ],
    [
      "una dimensión con el nombre de la fecha común",
      "/dimensions/fecha",
      { table: "calendario", column: "dia" },
      ["/dimensions/fecha duplicate_name"],
    ],
    [
      "una jerarquía con una dimensión que no está",
      "/hierarchies/por_producto/levels/0",
      "linea",
      ["/hierarchies/por_producto/levels/0 unknown_dimension"],
    ],
    ["una zona que no existe", "/time/zone", "Mar/Inventado", ["/time/zone unknown_time_zone"]],
    ["una zona escrita como desfase", "/time/zone", "+05:30", ["/time/zone unknown_time_zone"]],
    [
      "un desfase con el signo menos tipográfico",
      "/time/zone",
      "\u221205:30",
      ["/time/zone unknown_time_zone"],
    ],
    [
      "un nivel propio con nombre de uno de siempre",
      "/time/calendar/levels/1/name",
      "month",
      ["/time/calendar/levels/1/name reserved_name"],
    ],
    [
      "una foto como calendario",
      "/time/calendar/table",
      "saldos",
      [
        "/relations/saldo_sucursal/from relation_with_calendar",
        "/time/calendar/table wrong_table_kind",
      ],
    ],
    ["una foto como tabla de tasas", "/rates/table", "saldos", ["/rates/table wrong_table_kind"]],
    [
      "una tabla abierta que no está",
      "/openTables/0/table",
      "bodegas",
      ["/openTables/0/table unknown_table"],
    ],
    [
      "una etiqueta con salto de línea",
      `${ventas}/label`,
      "Ventas\ndel mes",
      [`${ventas}/label control_character`],
    ],
    [
      "una columna que no se puede guardar",
      "/measures/kilos/value/column",
      "peso\u0000",
      ["/measures/kilos/value/column unstorable_text"],
    ],
    ["un campo que no existe", "/formulas", {}, ["/formulas unknown_key"]],
  ])("%s", (_name, path, value, expected) => {
    expect(problemsOf(change(all, path, value))).toEqual(expected);
  });

  it("sin `time` no hay cómo leer un instante ni un nivel propio", () => {
    expect(problemsOf(change(all, "/time", undefined))).toEqual([
      "/tables/ventas/date/kind time_required",
      "/tables/saldos/date/kind time_required",
      "/tables/metas/date/grain unknown_level",
      "/relations/venta_zona/validity/at/kind time_required",
    ]);
  });

  it("las vigencias y las tasas que son momentos también piden `time`", () => {
    const moments = change(
      change(
        change(all, "/relations/venta_zona/validity/kind", "instant"),
        "/rates/dateKind",
        "instant",
      ),
      "/time",
      undefined,
    );
    expect(problemsOf(moments)).toEqual(
      expect.arrayContaining([
        "/relations/venta_zona/validity/kind time_required",
        "/rates/dateKind time_required",
      ]),
    );
  });

  it("una dimensión que es un momento también pide `time`", () => {
    const moment = { table: "ventas", column: "anulada", date: "instant" };
    const timeless = change(change(all, "/dimensions/anulacion", moment), "/time", undefined);
    expect(problemsOf(timeless)).toContain("/dimensions/anulacion/date time_required");
  });

  it("el camino ambiguo nombra los dos", () => {
    const checked = validateDataModel(change(all, "/relations/venta_sucursal/default", false));
    if (checked.ok) throw new Error("debía rechazarse");
    expect(checked.problems[0]?.params).toEqual({
      from: "ventas",
      to: "sucursales",
      paths: ["venta_sucursal", "venta_sucursal_entrega"],
    });
  });

  it("los nombres que todo objeto hereda no son piezas del modelo", () => {
    for (const name of ["constructor", "valueof"]) {
      expect(problemsOf(change(all, "/measures/kilos/table", name))).toEqual([
        "/measures/kilos/table unknown_table",
      ]);
    }
    expect(problemsOf(change(all, "/openTables/0/table", "constructor"))).toEqual([
      "/openTables/0/table unknown_table",
    ]);
    const own = { table: "ventas", value: { kind: "aggregate", agg: "count_rows" } };
    expect(problemsOf(change(all, "/measures/constructor", own))).toEqual([]);
  });

  it("una clave `__proto__` no se descarta callada", () => {
    const text = JSON.stringify(all).replace('"measures":{', '"measures":{"__proto__":{},');
    expect(problemsOf(JSON.parse(text))).toEqual(["/measures/__proto__ unknown_key"]);
  });
});

describe("topes", () => {
  const many = (count: number, value: unknown) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`n${i}`, value]));

  it("los mapas tienen tope, y uno enorme se rechaza sin revisar lo de adentro", () => {
    expect(problemsOf(change(all, "/measures", many(DATA_MODEL_MAX_MEASURES + 1, 1)))).toEqual([
      "/measures too_many",
    ]);
    expect(problemsOf(change(all, "/tables/ventas/params", many(51, 1)))).toEqual([
      "/tables/ventas/params too_many",
    ]);
  });

  it("un documento demasiado grande, o que no es JSON, se rechaza entero", () => {
    expect(problemsOf({ ...all, relleno: "x".repeat(DATA_MODEL_MAX_BYTES) })).toEqual([
      " document_too_large",
    ]);
    const cycle: Json = {};
    cycle.self = cycle;
    expect(problemsOf(cycle)).toEqual([" not_json"]);
    expect(problemsOf(undefined)).toEqual([" not_an_object"]);
    expect(problemsOf([])).toEqual([" not_an_object"]);
  });
});

// ── Paths ──────────────────────────────────────────────────────────────────────────────

type Edge = { from: string; to: string; default: boolean; oneToOne?: boolean };

function graph(edges: readonly Edge[]): DataModel {
  const model = emptyDataModel();
  const relations = edges.map((edge, i) => [
    `r${i}`,
    {
      from: edge.from,
      to: edge.to,
      on: [{ from: "a", to: "b" }],
      cardinality: edge.oneToOne ? "one_to_one" : "many_to_one",
      default: edge.default,
    } as const,
  ]);
  return { ...model, relations: Object.fromEntries(relations) };
}

const pathText = (model: DataModel, from: string, to: string): string => {
  const path = dataModelPaths(model)(from, to);
  if (path.kind === "none") return "none";
  const text = (steps: readonly { relation: string }[]) => steps.map((s) => s.relation).join(">");
  return path.kind === "one" ? text(path.steps) : `ambiguous ${path.paths.map(text).join(" ")}`;
};

describe("cómo se llega de una tabla a otra", () => {
  it("con un solo camino no hace falta la marca", () => {
    const model = graph([
      { from: "a", to: "b", default: false },
      { from: "b", to: "c", default: false },
    ]);
    expect(pathText(model, "a", "c")).toBe("r0>r1");
    expect(pathText(model, "a", "a")).toBe("");
    // From many to one one does not go back.
    expect(pathText(model, "c", "a")).toBe("none");
  });

  it("de uno a uno se recorre en los dos sentidos", () => {
    const model = graph([{ from: "a", to: "b", default: false, oneToOne: true }]);
    expect(dataModelPaths(model)("b", "a")).toEqual({
      kind: "one",
      steps: [{ relation: "r0", from: "b", to: "a", reverse: true }],
    });
  });

  it("con varios vale el marcado, aunque sea más largo, y un tramo obligado no pide marca", () => {
    const model = graph([
      { from: "a", to: "b", default: false },
      { from: "b", to: "d", default: false },
      { from: "b", to: "c", default: true },
      { from: "c", to: "d", default: true },
    ]);
    expect(pathText(model, "a", "d")).toBe("r0>r2>r3");
  });

  it("sin marca, o con marcas en los dos, es ambiguo", () => {
    for (const mark of [false, true]) {
      const model = graph([
        { from: "a", to: "b", default: mark },
        { from: "a", to: "c", default: mark },
        { from: "b", to: "d", default: mark },
        { from: "c", to: "d", default: mark },
      ]);
      expect(pathText(model, "a", "d")).toBe("ambiguous r0>r2 r1>r3");
    }
  });

  it("dice lo mismo que enumerar todos los caminos, en 3.000 modelos al azar", () => {
    let seed = 20_261_226;
    const random = (max: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((seed / 2 ** 32) * max);
    };
    const names = ["a", "b", "c", "d", "e"];
    const seen = { none: 0, one: 0, marked: 0, ambiguous: 0 };
    for (let round = 0; round < 3000; round += 1) {
      const edges: Edge[] = [];
      for (let i = 0; i < 3 + random(6); i += 1) {
        const from = random(5);
        const to = (from + 1 + random(4)) % 5;
        edges.push({
          from: names[from] ?? "",
          to: names[to] ?? "",
          default: random(2) === 0,
          oneToOne: random(4) === 0,
        });
      }
      const model = graph(edges);
      // The definition, to the letter: all the paths without repeating a table.
      const paths: string[][] = [];
      const walk = (at: string, visited: string[], used: string[]) => {
        if (at === "e") {
          paths.push(used);
          return;
        }
        edges.forEach((edge, i) => {
          const next =
            edge.from === at ? edge.to : edge.oneToOne && edge.to === at ? edge.from : "";
          if (next !== "" && !visited.includes(next)) {
            walk(next, [...visited, next], [...used, `r${i}`]);
          }
        });
      };
      walk("a", ["a"], []);
      const good = paths.filter((path) =>
        path.every(
          (step) => edges[Number(step.slice(1))]?.default || paths.every((p) => p.includes(step)),
        ),
      );
      const found = dataModelPaths(model)("a", "e");
      const only = paths.length === 1 ? paths[0] : good.length === 1 ? good[0] : undefined;
      if (paths.length === 0) {
        expect(found.kind).toBe("none");
        seen.none += 1;
      } else if (only) {
        expect(found.kind === "one" && found.steps.map((s) => s.relation)).toEqual(only);
        seen[paths.length === 1 ? "one" : "marked"] += 1;
      } else {
        if (found.kind !== "ambiguous") throw new Error(`${round}: ${JSON.stringify(edges)}`);
        const named = found.paths.map((steps) => steps.map((s) => s.relation).join(">"));
        expect(new Set(named).size).toBe(2);
        const possible = (good.length > 1 ? good : paths).map((path) => path.join(">"));
        expect(possible).toEqual(expect.arrayContaining(named));
        seen.ambiguous += 1;
      }
    }
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(50);
  });

  it("un modelo del tamaño máximo se revisa sin enumerar sus caminos", () => {
    // 50 diamonds in a row: 2^50 end-to-end paths.
    const edges: Edge[] = [];
    const tables: Json = {};
    const table = { datasetId: "0190bbbb-0000-7000-8000-000000000001", kind: "rows" };
    for (let i = 0; i < DATA_MODEL_MAX_TABLES; i += 1) tables[`t${i}`] = table;
    for (let i = 0; i + 1 < DATA_MODEL_MAX_TABLES; i += 1) {
      for (let k = 0; k < 3; k += 1)
        edges.push({ from: `t${i}`, to: `t${i + 1}`, default: k === 0 });
    }
    expect(edges.length).toBeLessThanOrEqual(DATA_MODEL_MAX_RELATIONS);
    const measures: Json = {};
    for (let i = 0; i < DATA_MODEL_MAX_MEASURES; i += 1) {
      measures[`m${i}`] = {
        table: `t${i % 40}`,
        value: {
          kind: "aggregate",
          agg: "count_distinct",
          column: "x",
          columnTable: `t${99 - (i % 37)}`,
        },
      };
    }
    expect(problemsOf({ ...serializeDataModel(graph(edges)), tables, measures })).toEqual([]);
  });
});

// ── Against the datasets ───────────────────────────────────────────────────────────────

const id = (n: number) => `0190bbbb-0000-7000-8000-${String(n).padStart(12, "0")}`;
type Columns = Record<string, DatasetColumnType>;
type Datasets = Map<
  string,
  { columns: ReturnType<typeof plainColumn>[]; parameters: DatasetParameter[] }
>;

const range: DatasetParameter = {
  name: "rango",
  label: null,
  required: true,
  type: "date_range",
  default: { kind: "relative", preset: "last_days", days: 30, previous: false },
  validation: { maxDays: null },
  column: null,
};
const closed: DatasetParameter = {
  name: "solo_cerradas",
  label: null,
  required: true,
  type: "boolean",
  default: null,
};
const channels: DatasetParameter = {
  name: "canales",
  label: null,
  required: false,
  type: "list",
  itemType: "text",
  default: null,
  validation: { maxItems: null },
};

function datasets(): Datasets {
  const tables: [number, Columns, DatasetParameter[]?][] = [
    [
      1,
      {
        venta_id: "integer",
        linea: "integer",
        momento: "datetime",
        dia_despacho: "date",
        sucursal_id: "integer",
        entrega_id: "integer",
        producto_id: "text",
        neto: "decimal",
        moneda: "text",
        peso: "float",
        descuento: "decimal",
      },
      [range, closed, channels],
    ],
    [2, { venta_id: "integer", cliente_id: "text" }],
    [3, { sucursal_id: "decimal", nombre: "text", apertura: "date", moneda: "text" }],
    [4, { sucursal_id: "integer" }],
    [5, { sucursal_id: "integer", zona: "text", desde: "date", hasta: "date" }],
    [6, { producto_id: "text", familia: "text", nombre: "text" }],
    [7, { sucursal_id: "integer", producto_id: "text", dia: "date", unidades: "integer" }],
    [8, { sucursal_id: "integer", anotado: "datetime", monto: "decimal" }],
    [9, { periodo: "date", monto: "decimal" }],
    [10, { dia: "date", feriado: "boolean", temporada: "text", semana: "integer" }],
    [11, { dia: "date", moneda: "text", valor: "decimal" }],
  ];
  return new Map(
    tables.map(([n, columns, parameters]) => [
      id(n),
      {
        columns: Object.entries(columns).map(([name, type]) => plainColumn(name, type)),
        parameters: parameters ?? [],
      },
    ]),
  );
}

describe("el modelo contra sus datasets", () => {
  const model = valid(all);
  const problems = (sources: Datasets, from: DataModel = model) =>
    checkDataModelDatasets(from, sources).problems.map((p) => `${p.path} ${p.reason}`);
  const retype = (n: number, name: string, type: DatasetColumnType | null): Datasets => {
    const sources = datasets();
    const dataset = sources.get(id(n));
    if (!dataset) throw new Error("no está");
    dataset.columns = dataset.columns.flatMap((c) =>
      c.name !== name ? [c] : type === null ? [] : [plainColumn(name, type)],
    );
    return sources;
  };

  const withColumn = (n: number, name: string, type: DatasetColumnType): Datasets => {
    const sources = datasets();
    sources.get(id(n))?.columns.push(plainColumn(name, type));
    return sources;
  };

  it("vale con todas sus columnas, y dice qué datasets hay que traer", () => {
    expect(checkDataModelDatasets(model, datasets())).toMatchObject({ problems: [], warnings: [] });
    expect(dataModelDatasetIds(model)).toEqual([...datasets().keys()]);
  });

  it("una columna que desaparece marca todo lo que depende de ella, y nada más", () => {
    expect(problems(retype(1, "momento", null))).toEqual([
      "/tables/ventas/date/column unknown_column",
      "/relations/venta_zona/validity/at/column unknown_column",
      "/measures/ultima_venta/value/column unknown_column",
    ]);
    expect(problems(retype(3, "moneda", null))).toEqual([
      "/measures/venta/format/currency/columns/1/column unknown_column",
    ]);
  });

  it("the column a cut goes by has to be in its table, and be one that can be compared", () => {
    const by = (name: string) => valid(change(all, "/dimensions/producto/orderBy", name));
    expect(problems(datasets(), by("producto_id"))).toEqual([]);
    expect(problems(datasets(), by("lugar"))).toEqual([
      "/dimensions/producto/orderBy unknown_column",
    ]);
    expect(problems(withColumn(6, "lugar", "json"), by("lugar"))).toEqual([
      "/dimensions/producto/orderBy wrong_column_type",
    ]);
  });

  it("una columna que cambia a un tipo que ya no sirve, también", () => {
    expect(problems(retype(1, "neto", "text"))).toEqual([
      "/measures/venta/value/column wrong_column_type",
    ]);
    expect(problems(retype(1, "momento", "date"))).toEqual([
      "/tables/ventas/date/column wrong_column_type",
      "/relations/venta_zona/validity/at/column wrong_column_type",
    ]);
    expect(problems(retype(11, "valor", "text"))).toEqual(["/rates/valueColumn wrong_column_type"]);
    // Integer to decimal still serves.
    expect(problems(retype(7, "unidades", "decimal"))).toEqual([]);
  });

  it("no une un texto con un número, ni un número aproximado", () => {
    expect(problems(retype(6, "producto_id", "integer"))).toEqual([
      "/relations/venta_producto/on/0 join_types_differ",
      "/relations/existencia_producto/on/0 join_types_differ",
    ]);
    expect(problems(retype(4, "sucursal_id", "float"))).toEqual([
      "/relations/sucursal_con_ficha/on/0/to wrong_column_type",
    ]);
  });

  it("una columna con hora no se usa como fecha sin decir si es local o un momento", () => {
    // Validity periods and rates always say it, and so one with time serves.
    expect(problems(retype(5, "desde", "datetime"))).toEqual([]);
    expect(problems(retype(11, "dia", "datetime"))).toEqual([]);
    const moment = valid(change(all, "/rates/dateKind", "instant"));
    expect(problems(datasets(), moment)).toEqual(["/rates/dateColumn wrong_column_type"]);

    const changed = (path: string, value: unknown) => valid(change(all, path, value));
    const plain = changed("/dimensions/zona", { table: "zona_vigente", column: "zona" });
    expect(problems(retype(5, "zona", "datetime"), plain)).toEqual([
      "/dimensions/zona/date date_kind_required",
    ]);
    const last = changed("/measures/ultima", {
      table: "ventas",
      value: { kind: "aggregate", agg: "max", column: "dia_pago" },
    });
    expect(problems(withColumn(1, "dia_pago", "datetime"), last)).toEqual([
      "/measures/ultima/value/column date_kind_required",
    ]);
    expect(problems(retype(10, "temporada", "datetime"))).toContain(
      "/time/calendar/levels/0/column date_kind_required",
    );
  });

  it("una relación por hora con un solo lado declarado no se compara a ciegas", () => {
    const joined = valid(
      change(all, "/relations/encabezado_saldo", {
        from: "encabezados",
        to: "saldos",
        on: [
          { from: "sucursal_id", to: "sucursal_id" },
          { from: "emitida", to: "anotado" },
        ],
        cardinality: "many_to_one",
        default: false,
      }),
    );
    const sources = withColumn(2, "emitida", "datetime");
    sources.get(id(2))?.columns.push(plainColumn("sucursal_id", "integer"));
    expect(problems(sources, joined)).toEqual([
      "/relations/encabezado_saldo/on/1/from date_kind_required",
    ]);
    const reversed = valid(
      change(all, "/relations/saldo_encabezado", {
        from: "saldos",
        to: "encabezados",
        on: [{ from: "anotado", to: "emitida" }],
        cardinality: "many_to_one",
        default: false,
      }),
    );
    expect(problems(sources, reversed)).toEqual([
      "/relations/saldo_encabezado/on/0/to date_kind_required",
    ]);
  });

  it("dos columnas con el mismo nombre no se adivinan", () => {
    const sources = datasets();
    sources.get(id(9))?.columns.push(plainColumn("monto", "decimal"));
    expect(problems(sources)).toEqual(["/measures/meta/value/column ambiguous_column"]);
  });

  it("un dataset que falta se dice una vez por tabla", () => {
    const sources = datasets();
    sources.delete(id(9));
    expect(problems(sources)).toEqual(["/tables/metas/datasetId unknown_dataset"]);
  });

  it("un parámetro no queda suelto ni depende de hoy", () => {
    const loose = valid(change(all, "/tables/ventas/params", { otro: 1, solo_cerradas: "si" }));
    expect(problems(datasets(), loose)).toEqual([
      "/tables/ventas/params/otro unknown_parameter",
      "/tables/ventas/params/solo_cerradas wrong_parameter_type",
      // `rango` has a default value, but it is «los últimos 30 días». `canales` is optional.
      "/tables/ventas/params/rango parameter_needs_value",
    ]);
  });

  it("avisa de un monto que no dice su moneda, sin rechazarlo", () => {
    const sources = datasets();
    const weight = sources.get(id(1))?.columns.find((c) => c.name === "peso");
    if (weight) weight.format = "currency";
    const checked = checkDataModelDatasets(model, sources);
    expect(checked.problems).toEqual([]);
    expect(checked.warnings.map((p) => `${p.path} ${p.reason}`)).toEqual([
      "/measures/kilos/format currency_not_declared",
    ]);
  });
});

describe("el registro", () => {
  it("el tipo de documento es data-model, versión 3", () => {
    expect([dataModelDocument.kind, dataModelDocument.currentVersion]).toEqual(["data-model", 3]);
  });
});
