/**
 * Ata el documento de página con el motor de forma (ADR 0163, arreglo).
 *
 * «Documento sólido» pide que toda página guardada valide y se pueda ver. `validatePage` no conoce
 * las columnas del dataset y el motor sí. Esta prueba fija la parte que no depende de ellas: sobre
 * un dataset al que no le falta nada (cada columna que la forma nombra existe una vez, a la vista y
 * con un tipo que sirve a cada uso), `validatePage` acepta una forma si y solo si el motor la
 * aplica.
 *
 * Las formas no se eligen a mano: son el producto de las alternativas de cada parte, armadas desde
 * las listas cerradas de `core`. Una regla nueva del motor que no dependa de las columnas, sin su
 * par en `validatePage`, deja alguna forma aceptada que el motor no aplica, y esta prueba da rojo.
 * Una regla nueva de `validatePage` que el motor no tenga también: la página se podría ver.
 *
 * Son dos corpus. El primero cruza las operaciones, con nombres que no chocan y un dataset fijo. El
 * segundo (al final del archivo) cruza los nombres: formas generadas desde una semilla, cada una
 * probada con todos los datasets que puede tener delante.
 */
import type { Row } from "@mixto/connectors";
import {
  AGGREGATIONS,
  calculatedInputs,
  FILTER_LIST_OPS,
  FILTER_SCALAR_OPS,
  isAppError,
  orderDependentFields,
  type PageShape,
  validatePage,
} from "@mixto/core";
import { type FormulaNode, namesIn } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import type { ResultColumn } from "./access";
import { type ShapeContext, type ShapeFieldRef, type ShapeProblem, shapeResult } from "./shape";

type Filter = NonNullable<PageShape["filters"]>[number];
type Measure = NonNullable<PageShape["measures"]>[number];
type Calculated = NonNullable<PageShape["calculated"]>[number];
type Sort = NonNullable<PageShape["sort"]>[number];

// ── El dataset: ventas inventadas, con una columna de cada tipo que la forma usa ──────

const COLUMNS: readonly ResultColumn[] = [
  { name: "tienda", type: "text" },
  { name: "fecha", type: "date" },
  { name: "momento", type: "datetime" },
  { name: "abierta", type: "boolean" },
  { name: "monto", type: "decimal" },
  { name: "unidades", type: "integer" },
  { name: "peso", type: "float" },
];
const ROWS: readonly Row[] = [
  ["A", "2026-01-31", "2026-01-31T10:00:00Z", true, "100.50", 2, 0.1],
  ["B", "2026-02-28", "2026-02-28T12:00:00Z", false, "200.25", 3, 0.2],
  ["A", null, null, null, null, null, null],
  ["C", "2026-03-01", "2026-03-01T00:00:00Z", true, "0.05", 1, -0.5],
];

/** Los nombres que el corpus da a sus calculados. Ninguno es una columna del dataset. */
const CALCULATED_NAMES = ["c1", "c2", "c3"] as const;

interface World {
  readonly columns: readonly ResultColumn[];
  readonly rows: readonly Row[];
  readonly truncated: false;
}

/**
 * Los resultados contra los que se prueba cada forma: el dataset, con filas y sin ellas, y el
 * mismo con una columna más por cada nombre de calculado. El segundo existe por la tercera forma
 * de otro cambio: un calculado que nombra a uno declarado después no se arregla con que el dataset traiga
 * una columna con ese nombre.
 */
const WORLDS: readonly World[] = [COLUMNS, [...COLUMNS, ...extraColumns()]].flatMap((columns) => {
  const rows = ROWS.map((row) => [...row, ...columns.slice(row.length).map(() => 1.5)]);
  return [
    { columns, rows, truncated: false as const },
    { columns, rows: [], truncated: false as const },
  ];
});
function extraColumns(): ResultColumn[] {
  return CALCULATED_NAMES.map((name) => ({ name, type: "float" }));
}

// ── Las alternativas de cada parte ─────────────────────────────────────────────────────

const fixed = <T>(value: T) => ({ kind: "value" as const, value });

/** Cada operación de filtro, con un valor del tipo de su columna. En cada lista pasa alguna fila. */
const FILTERS: readonly (Filter[] | undefined)[] = [
  undefined,
  [
    ...FILTER_SCALAR_OPS.map((op): Filter => {
      const value = { eq: 200.25, ne: 0, gt: 200, gte: 200.25, lt: 300, lte: 200.25 }[op];
      return { field: "monto", op, value: fixed(value) };
    }),
    { field: "abierta", op: "eq", value: fixed(false) },
    { field: "momento", op: "gte", value: fixed("2026-01-01") },
    { field: "peso", op: "lt", value: fixed(0.5) },
    { field: "unidades", op: "eq", value: fixed(3) },
  ],
  [
    ...FILTER_LIST_OPS.map(
      (op): Filter => ({
        field: "tienda",
        op,
        value: fixed(op === "in" ? ["A", "B"] : ["Z"]),
      }),
    ),
    { field: "fecha", op: "between", value: fixed(["2026-01-01", "2026-12-31"]) },
    { field: "monto", op: "not_null" },
  ],
  [
    { field: "fecha", op: "is_null" },
    { field: "tienda", op: "eq", value: { kind: "variable", name: "tienda_elegida" } },
  ],
];

const GROUP_BYS: readonly (string[] | undefined)[] = [undefined, ["tienda"], ["unidades", "fecha"]];

const measure = (name: string, agg: Measure["agg"]): Measure =>
  agg === "count_rows" ? { name, agg } : { name, agg, field: "monto" };

const MEASURES: readonly (Measure[] | undefined)[] = [
  undefined,
  [measure("venta", "sum")],
  [measure("venta", "sum"), measure("filas", "count_rows")],
];
/** Una por cada agregación de la lista cerrada. */
const MEASURES_BY_AGGREGATION: readonly Measure[][] = AGGREGATIONS.map((agg) => [
  measure("venta", agg),
]);

const CALCULATED_OPS = ["ratio", "share", "cumulative", "formula"] as const;
// Si el documento suma una operación de calculado, esto deja de compilar hasta que entre al corpus.
const everyCalculatedOp: Exclude<Calculated["op"], (typeof CALCULATED_OPS)[number]> extends never
  ? true
  : never = true;

/** Una columna del dataset (`column`), o un campo que la forma entrega (`measure`). */
type NodeOf = (name: string) => FormulaNode;
const byWorld: NodeOf = (name) => ({
  kind: COLUMNS.some((column) => column.name === name) ? "column" : "measure",
  name,
});

/** Una fórmula nombra sus dos campos: con `running`, además acumula el primero. */
function calculated(
  name: string,
  op: Calculated["op"],
  field: string,
  other: string,
  nodeOf: NodeOf = byWorld,
  running = false,
): Calculated {
  if (op === "ratio") return { name, op, numerator: field, denominator: other };
  if (op !== "formula") return { name, op, field };
  const first = nodeOf(field);
  return {
    name,
    op,
    formula: {
      kind: "call",
      fn: "add",
      args: [running ? { kind: "call", fn: "running", args: [first] } : first, nodeOf(other)],
    },
  };
}

/**
 * Los calculados sobre `base`, un campo numérico que la forma entrega: sueltos, encadenados, hacia
 * adelante, sobre sí mismos, repetidos, sobre una columna de agrupación y con el nombre de una
 * medida.
 */
function calculatedAlternatives(base: string): (Calculated[] | undefined)[] {
  const [c1, c2, c3] = CALCULATED_NAMES;
  const out: (Calculated[] | undefined)[] = [undefined];
  for (const op of CALCULATED_OPS) {
    out.push([calculated(c1, op, base, base)]);
    out.push([calculated(c1, op, c1, base)]);
    for (const next of CALCULATED_OPS) {
      out.push([calculated(c1, op, base, base), calculated(c2, next, c1, base)]);
      out.push([calculated(c1, op, c2, base), calculated(c2, next, base, base)]);
    }
  }
  out.push([calculated(c1, "ratio", base, c1)]);
  out.push([
    calculated(c1, "cumulative", base, base),
    calculated(c2, "ratio", c1, base),
    calculated(c3, "share", c2, base),
  ]);
  out.push([
    calculated(c1, "share", base, base),
    calculated(c2, "ratio", base, c1),
    calculated(c3, "cumulative", c2, base),
  ]);
  out.push([calculated(c1, "share", base, base), calculated(c1, "cumulative", base, base)]);
  out.push([calculated(c1, "share", "unidades", base)]);
  out.push([calculated("venta", "share", base, base)]);
  return out;
}

/** Unos pocos, para cruzarlos con los filtros y con cada agregación. */
function someCalculated(base: string): (Calculated[] | undefined)[] {
  const [c1, c2] = CALCULATED_NAMES;
  return [
    undefined,
    ...CALCULATED_OPS.map((op) => [calculated(c1, op, base, base)]),
    [calculated(c1, "cumulative", base, base), calculated(c2, "ratio", c1, base)],
  ];
}

/** Las variables de campo del corpus: nombre → sus candidatos, sobre `base`. */
const fieldChoices = (base: string): Readonly<Record<string, readonly string[]>> => ({
  metrica: [base, "c1"],
  metrica_final: [base, "c2"],
});

function sortAlternatives(base: string): (Sort[] | undefined)[] {
  const by = (field: Sort["field"], direction: Sort["direction"] = "desc"): Sort => ({
    field,
    direction,
  });
  return [
    undefined,
    [by("tienda", "asc")],
    [by(base)],
    ...CALCULATED_NAMES.map((name) => [by(name)]),
    [by("tienda", "asc"), by("c2")],
    ...Object.keys(fieldChoices(base)).map((name) => [by({ kind: "variable", name })]),
  ];
}
const someSorts = (base: string): (Sort[] | undefined)[] => [
  undefined,
  [{ field: base, direction: "desc" }],
  [{ field: "c1", direction: "asc" }],
];

const LIMITS: readonly PageShape["limit"][] = [
  undefined,
  { count: 1, rest: false },
  { count: 1, rest: true },
];
/** Los bordes de `count` que deja el esquema. */
const LIMITS_AT_THE_EDGES: readonly PageShape["limit"][] = [
  undefined,
  { count: 1, rest: true },
  { count: 100_000, rest: true },
];

// ── El corpus ──────────────────────────────────────────────────────────────────────────

interface Case {
  /** Sin forma, el widget recibe el resultado como llega. */
  readonly shape?: PageShape;
  readonly slots: Readonly<Record<string, readonly ShapeFieldRef[]>>;
  /** La medida contra la que se compara, que también tiene que salir de la forma. */
  readonly compare?: { readonly against: { readonly kind: "measure"; readonly field: string } };
  /** Las variables de campo que la forma nombra, con sus candidatos. */
  readonly fields: Readonly<Record<string, readonly string[]>>;
}

const defined = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

interface Parts {
  readonly filters: readonly (Filter[] | undefined)[];
  readonly groupBys: readonly (string[] | undefined)[];
  readonly measures: readonly (Measure[] | undefined)[];
  readonly calculated: (base: string) => (Calculated[] | undefined)[];
  readonly sorts: (base: string) => (Sort[] | undefined)[];
  readonly limits: readonly PageShape["limit"][];
  /** Un campo más que nombran una ranura y la comparación, declarado o no por la forma. */
  readonly strays: readonly (string | undefined)[];
}

/** Todas las combinaciones de las alternativas de cada parte. */
function* product(parts: Parts): Generator<Case> {
  for (const filters of parts.filters) {
    for (const groupBy of parts.groupBys) {
      for (const measures of parts.measures) {
        const aggregated = groupBy !== undefined || measures !== undefined;
        // Un campo numérico y uno cualquiera que la forma entrega. Sin agregación son columnas
        // del dataset: ahí lo que el documento no puede saber es si existen, y existen.
        const base = aggregated ? "venta" : "monto";
        const anchor = measures?.[0]?.name ?? groupBy?.[0] ?? "monto";
        for (const calculatedList of parts.calculated(base)) {
          const declared = new Set(calculatedList?.map((c) => c.name));
          const choices = fieldChoices(base);
          const names = (sort: Sort): readonly string[] =>
            typeof sort.field === "string" ? [sort.field] : (choices[sort.field.name] ?? []);
          for (const sort of parts.sorts(base)) {
            // Sin agregación, un nombre que no es de un calculado es una columna del dataset. Las
            // que el corpus nombra existen, salvo las de los calculados sin declarar.
            const missing = (name: string) =>
              CALCULATED_NAMES.some((c) => c === name) && !declared.has(name);
            if (!aggregated && sort?.some((s) => names(s).some(missing))) continue;
            for (const stray of parts.strays) {
              if (!aggregated && stray !== undefined && missing(stray)) continue;
              for (const limit of parts.limits) {
                const used = sort?.flatMap((s) =>
                  typeof s.field === "string" ? [] : [s.field.name],
                );
                yield {
                  shape: defined({
                    filters,
                    groupBy,
                    measures,
                    calculated: calculatedList,
                    sort,
                    limit,
                  }),
                  slots: {
                    values: [anchor, ...[...declared].filter((name) => name !== anchor)],
                    ...(stray === undefined ? {} : { more: [stray] }),
                  },
                  ...(stray === undefined
                    ? {}
                    : { compare: { against: { kind: "measure" as const, field: stray } } }),
                  fields: Object.fromEntries(
                    (used ?? []).map((name) => [name, choices[name] ?? []]),
                  ),
                };
              }
            }
          }
        }
      }
    }
  }
}

/**
 * Tres productos: la estructura entera (agrupar, medir, calcular, ordenar y limitar, todos contra
 * todos), cada filtro contra cada parte, y cada agregación contra cada parte. Los dos últimos
 * suman una ranura y una comparación que nombran un campo que la forma puede no entregar.
 */
const CORPUS: readonly Case[] = [
  ...product({
    filters: [undefined],
    groupBys: GROUP_BYS,
    measures: MEASURES,
    calculated: calculatedAlternatives,
    sorts: sortAlternatives,
    limits: LIMITS,
    strays: [undefined],
  }),
  ...product({
    filters: FILTERS,
    groupBys: GROUP_BYS,
    measures: MEASURES,
    calculated: someCalculated,
    sorts: someSorts,
    limits: LIMITS,
    strays: [undefined, "c2"],
  }),
  ...product({
    filters: [undefined],
    groupBys: [undefined, ["tienda"]],
    measures: MEASURES_BY_AGGREGATION,
    calculated: someCalculated,
    sorts: someSorts,
    limits: LIMITS_AT_THE_EDGES,
    strays: [undefined, "c2"],
  }),
];

// ── El documento y el motor, sobre la misma forma ──────────────────────────────────────

const BOX = { x: 0, y: 0, w: 12, h: 4 };

/** Una página con un solo widget, que lleva la forma. */
function pageWith({ shape, slots, compare, fields }: Case): unknown {
  return {
    schemaVersion: 3,
    title: "Ventas",
    models: {},
    datasets: { ventas: { id: "0195f3a0-7c1e-7a12-a4e5-f60718293a4b" } },
    variables: {
      tienda_elegida: { type: "text", default: null },
      numero: { type: "number", default: null },
      sin_elegir: { type: "number", default: null },
      numeros: { type: "list", itemType: "number", default: null },
      ...Object.fromEntries(
        Object.entries(fields).map(([name, choices]) => [
          name,
          { type: "field", choices: choices.map((field) => ({ field })), default: choices[0] },
        ]),
      ),
    },
    widgets: [
      {
        id: "w1",
        type: "table",
        typeVersion: 1,
        layout: { phone: BOX, tablet: BOX, desktop: BOX },
        data: {
          dataset: "ventas",
          params: {},
          ...(shape ? { shape } : {}),
          slots,
          ...(compare ? { compare } : {}),
        },
        options: {},
      },
    ],
  };
}

/** Las razones con que el documento rechaza la forma; vacío si la acepta. */
function documentRejects(one: Case): string[] {
  const result = validatePage(pageWith(one));
  if (result.ok) return [];
  for (const problem of result.problems) {
    // Si el problema no es de la forma, la página de prueba está mal armada.
    if (!problem.path.startsWith("/widgets/0/data/")) {
      throw new Error(`the test page is invalid: ${problem.path} ${problem.reason}`);
    }
  }
  return result.problems.map((p) => p.reason);
}

const CONTEXT: Omit<ShapeContext, "fields"> = {
  timezone: "UTC",
  locale: "es",
  variables: { tienda_elegida: "A", numero: 1, sin_elegir: null, numeros: [1, 2] },
};

/** El problema con que el motor rechaza la forma sobre ese resultado, o null si la aplica. */
function engineRejects(
  one: Case,
  world: World,
  fields: ShapeContext["fields"],
): ShapeProblem | null {
  try {
    const { shape, slots, compare } = one;
    shapeResult(
      world,
      { ...(shape ? { shape } : {}), slots, ...(compare ? { compare } : {}) },
      {
        ...CONTEXT,
        fields,
        formulas: {
          today: "2026-03-01",
          weekStart: 1,
          columns: Object.fromEntries(world.columns.map((c) => [c.name, { magnitude: null }])),
          variables: {},
        },
      },
    );
    return null;
  } catch (error) {
    // Cualquier otro error no es un rechazo: es una falla del motor, y la prueba cae con él.
    if (!isAppError(error) || error.details.reason !== "shape_not_applicable") throw error;
    return error.details.problem as ShapeProblem;
  }
}

/** Cada combinación de lo que la persona puede elegir en las variables de campo. */
function choicesOf(fields: Case["fields"]): NonNullable<ShapeContext["fields"]>[] {
  let out: NonNullable<ShapeContext["fields"]>[] = [{}];
  for (const [name, choices] of Object.entries(fields)) {
    out = out.flatMap((chosen) =>
      choices.map((value) => ({ ...chosen, [name]: { value, choices } })),
    );
  }
  return out;
}

/**
 * Los problemas con que el motor rechaza la forma; vacío si la aplica. La aplica si hay un
 * resultado con el que no la rechaza, elija lo que elija la persona: una página se ve sobre un
 * dataset, y ahí tiene que servir cada candidato.
 */
function engineProblems(one: Case, worlds: readonly World[]): ShapeProblem[] {
  const choices = choicesOf(one.fields);
  const problems: ShapeProblem[] = [];
  for (const world of worlds) {
    let rejected: ShapeProblem | null = null;
    for (const fields of choices) {
      rejected = engineRejects(one, world, fields);
      if (rejected !== null) break;
    }
    if (rejected === null) return [];
    problems.push(rejected);
  }
  return problems;
}

/**
 * Cada problema del motor: si puede darse aunque al dataset no le falte nada (y entonces el
 * documento tiene que decirlo antes), o si sale de algo que el documento no conoce: las columnas,
 * el valor de una variable o un resultado cortado. Un problema nuevo del motor no compila hasta
 * que esté aquí.
 */
const ENGINE_PROBLEMS = {
  unknown_field: "document",
  duplicate_field: "document",
  rest_needs_measures: "document",
  sort_by_cumulative: "document",
  ambiguous_field: "outside",
  wrong_type: "outside",
  field_masked: "outside",
  unknown_variable: "outside",
  invalid_value: "outside",
  // Los tipos y los niveles de una fórmula: el documento no carga el catálogo de funciones (ADR 0274).
  invalid_formula: "outside",
  truncated_input: "outside",
} as const satisfies Record<ShapeProblem, "document" | "outside">;

const problemsOfTheDocument = Object.entries(ENGINE_PROBLEMS)
  .filter(([, where]) => where === "document")
  .map(([problem]) => problem)
  .sort();

describe("el documento de página y el motor de forma dicen lo mismo", () => {
  const verdicts = CORPUS.map((one) => ({
    one,
    document: documentRejects(one),
    engine: engineProblems(one, WORLDS),
  }));

  it("validatePage acepta una forma si y solo si el motor la aplica", () => {
    // El corpus sale de las listas cerradas del documento: sin eso, lo de abajo afirmaría menos.
    expect(everyCalculatedOp).toBe(true);
    const aggregations = new Set(CORPUS.flatMap((c) => c.shape?.measures?.map((m) => m.agg) ?? []));
    expect([...aggregations].sort()).toEqual([...AGGREGATIONS].sort());
    const ops = new Set(CORPUS.flatMap((c) => c.shape?.filters?.map((f) => f.op) ?? []));
    expect([...ops].sort()).toEqual(
      [...FILTER_SCALAR_OPS, ...FILTER_LIST_OPS, "between", "is_null", "not_null"].sort(),
    );
    // Hay formas de los dos lados.
    const accepted = verdicts.filter((v) => v.document.length === 0).length;
    expect(accepted).toBeGreaterThan(0);
    expect(verdicts.length - accepted).toBeGreaterThan(0);

    const apart = verdicts
      .filter((v) => (v.document.length === 0) !== (v.engine.length === 0))
      .map((v) => ({ shape: v.one.shape, document: v.document, engine: v.engine }));
    expect({ count: apart.length, first: apart.slice(0, 5) }).toEqual({ count: 0, first: [] });
  });

  it("el corpus provoca cada problema que el documento tiene que decir, y ninguno de afuera", () => {
    const seen = new Set(verdicts.flatMap((v) => v.engine));
    expect([...seen].sort()).toEqual(problemsOfTheDocument);
    const reasons = new Set(verdicts.flatMap((v) => v.document));
    expect([...reasons].sort()).toEqual([
      "duplicate_name",
      "rest_needs_measures",
      "sort_by_cumulative",
      "unknown_field",
    ]);
  });
});

// ── El segundo corpus: formas generadas, con nombres que chocan ────────────────────────

/**
 * El producto de arriba cruza las operaciones, pero sus nombres se eligieron para no chocar: ahí
 * una medida nunca se llama como una columna de agrupación, ni un calculado como el campo de un
 * filtro, ni una ranura nombra dos veces lo mismo. Aquí cada nombre de la forma (columnas, medidas,
 * calculados, orden, ranuras, candidatos de una variable) sale del mismo pozo chico, así que
 * chocan de todas las maneras (revisión, ADR 0163).
 */
const POOL = ["a", "b", "c", "d", "e", "f"] as const;
const GENERATED = 10_000;
const SEED = 627;

interface Draw {
  /** Un entero de 0 a `below - 1`. */
  int(below: number): number;
  /** Verdadero `perCent` veces de cada cien. */
  chance(perCent: number): boolean;
  pick<T>(items: readonly T[]): T;
}

/**
 * Azar con semilla, solo con aritmética de enteros de 32 bits: la misma secuencia en cada corrida
 * y en cada equipo. Sin `Math.random`: el corpus no cambia de una vez a otra.
 */
function drawFrom(seed: number): Draw {
  let state = seed >>> 0 || 1;
  const next = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  const int = (below: number): number => next() % below;
  return {
    int,
    chance: (perCent) => int(100) < perCent,
    pick: (items) => {
      const item = items[int(items.length)];
      if (item === undefined) throw new Error("nothing to pick from");
      return item;
    },
  };
}

/** Un filtro sobre una columna numérica: cada clase de operación, con valor fijo o por variable. */
function filterOn(field: string, draw: Draw): Filter {
  return draw.pick<Filter>([
    { field, op: "not_null" },
    { field, op: "is_null" },
    { field, op: "gte", value: fixed(1) },
    { field, op: "in", value: fixed([1.5, 2.5]) },
    { field, op: "between", value: fixed([1, 3]) },
    { field, op: "lt", value: { kind: "variable", name: "numero" } },
    { field, op: "eq", value: { kind: "variable", name: "sin_elegir" } },
    { field, op: "not_in", value: { kind: "variable", name: "numeros" } },
  ]);
}

/**
 * Una forma con sus ranuras, su comparación y sus variables de campo. Uno de cada dos casos se arma
 * casi sin ruido (cada nombre se elige entre los que sirven en ese lugar), para que haya muchas
 * formas válidas con de todo; el resto, con ruido, para que haya de las que no valen.
 */
function generatedCase(draw: Draw): Case {
  const noise = draw.chance(50) ? 3 : 30;
  const prefer = (good: readonly string[]): string =>
    good.length > 0 && !draw.chance(noise) ? draw.pick(good) : draw.pick(POOL);
  const some = <T>(most: number, one: () => T): T[] =>
    Array.from({ length: 1 + draw.int(most) }, one);
  const without = (used: Iterable<string>): string[] => {
    const taken = new Set(used);
    return POOL.filter((name) => !taken.has(name));
  };

  // 0: sin agregar; 1: solo agrupa; 2: solo mide; 3: agrupa y mide.
  const kind = draw.int(4);
  const aggregated = kind > 0;
  /** Los nombres que la forma usa como columnas del dataset, y los que entrega. */
  const columns = new Set<string>();
  const outputs = new Set<string>();

  const filters = draw.chance(35)
    ? some(2, () => {
        const field = draw.pick(POOL);
        columns.add(field);
        return filterOn(field, draw);
      })
    : undefined;
  const groupBy =
    kind === 1 || kind === 3
      ? some(2, () => {
          const name = prefer(without(outputs));
          outputs.add(name);
          return name;
        })
      : undefined;
  const measures =
    kind >= 2
      ? some(2, (): Measure => {
          const name = prefer(without(outputs));
          outputs.add(name);
          const agg = draw.pick(AGGREGATIONS);
          return agg === "count_rows" ? { name, agg } : { name, agg, field: draw.pick(POOL) };
        })
      : undefined;

  /** Lo que un calculado puede nombrar: las medidas y los calculados anteriores. */
  const usable: string[] = measures?.map((m) => m.name) ?? [];
  /** Los calculados que salen de un acumulado: no se ordena por ellos. */
  const late = new Set<string>();
  const input = (): string => {
    // Sin agregación, un nombre que no es de un calculado anterior es una columna del dataset.
    const name = prefer(aggregated ? usable : [...usable, ...without(outputs)]);
    if (!aggregated && !usable.includes(name)) columns.add(name);
    return name;
  };
  const calculatedList = draw.chance(60)
    ? some(3, (): Calculated => {
        const op = draw.pick(CALCULATED_OPS);
        const first = input();
        const second = op === "ratio" || op === "formula" ? input() : first;
        const earlier = new Set(usable);
        const nodeOf: NodeOf = (one) => ({
          kind: aggregated || earlier.has(one) ? "measure" : "column",
          name: one,
        });
        // Sin agrupar no hay qué acumular dentro de una fórmula: va fila por fila.
        const running = op === "formula" && aggregated && draw.chance(40);
        const name = prefer(without([...outputs, ...columns]));
        outputs.add(name);
        usable.push(name);
        if (op === "cumulative" || running || late.has(first) || late.has(second)) late.add(name);
        return calculated(name, op, first, second, nodeOf, running);
      })
    : undefined;

  /** Lo que el orden, una ranura o la comparación pueden nombrar. */
  const visible = (): string[] => (aggregated ? [...outputs] : [...POOL]);
  const sortable = (): string[] => visible().filter((name) => !late.has(name));
  const fields: Record<string, string[]> = {};
  const ref = (good: () => string[]): ShapeFieldRef => {
    if (!draw.chance(15)) return prefer(good());
    const name = draw.pick(["v1", "v2"]);
    fields[name] ??= [...new Set(some(3, () => prefer(good())))];
    return { kind: "variable", name };
  };
  const sort = draw.chance(50)
    ? some(3, (): Sort => ({ field: ref(sortable), direction: draw.pick(["asc", "desc"]) }))
    : undefined;
  const limit = draw.chance(50)
    ? {
        count: draw.pick([1, 2, 100_000]),
        rest: draw.chance(aggregated ? 50 : noise),
      }
    : undefined;
  const slots = {
    values: some(3, () => ref(visible)),
    ...(draw.chance(30) ? { more: some(2, () => ref(visible)) } : {}),
  };
  const compare = draw.chance(25)
    ? { against: { kind: "measure" as const, field: prefer(visible()) } }
    : undefined;

  const shape: PageShape = defined({
    filters,
    groupBy,
    measures,
    calculated: calculatedList,
    sort,
    limit,
  });
  const noShape = Object.keys(shape).length === 0 && draw.chance(50);
  return { ...(noShape ? {} : { shape }), slots, ...(compare ? { compare } : {}), fields };
}

const GENERATED_CORPUS: readonly Case[] = (() => {
  const draw = drawFrom(SEED);
  return Array.from({ length: GENERATED }, () => generatedCase(draw));
})();

const refsOf = (c: Calculated): string[] =>
  c.op === "formula"
    ? [...namesIn(c.formula).columns, ...namesIn(c.formula).measures].map((node) => node.name)
    : [...calculatedInputs(c)];
const written = (refs: readonly ShapeFieldRef[]): string[] =>
  refs.filter((ref) => typeof ref === "string");

/** Cada nombre que el caso menciona y que puede ser una columna del dataset. */
function mentioned({ shape, slots, compare, fields }: Case): string[] {
  return [
    ...new Set([
      ...(shape?.filters?.map((f) => f.field) ?? []),
      ...(shape?.groupBy ?? []),
      ...(shape?.measures?.flatMap((m) => ("field" in m ? [m.field] : [])) ?? []),
      ...(shape?.calculated?.flatMap((c) => [c.name, ...refsOf(c)]) ?? []),
      ...written(shape?.sort?.map((s) => s.field) ?? []),
      ...Object.values(slots).flatMap(written),
      ...(compare ? [compare.against.field] : []),
      ...Object.values(fields).flat(),
    ]),
  ];
}

/**
 * Con nombres que chocan no hay un dataset «al que no le falta nada» que se pueda fijar de
 * antemano: que exista o no la columna `a` cambia lo que la forma quiere decir. Por eso aquí se
 * prueba con todos: un dataset por cada subconjunto de los nombres que el caso menciona, con todas
 * sus columnas numéricas (el tipo que sirve a cada uso del corpus). Lo que el motor rechaza en
 * todos, lo rechaza con cualquier dataset.
 */
function datasetsOf(one: Case): World[] {
  const names = mentioned(one);
  const worlds: World[] = [];
  // De todos los nombres a ninguno.
  for (let mask = (1 << names.length) - 1; mask >= 0; mask -= 1) {
    const present = names.filter((_, i) => (mask & (1 << i)) !== 0);
    worlds.push({
      columns: present.map((name) => ({ name, type: "float" })),
      rows: [present.map(() => 1.5), present.map(() => null), present.map(() => 2.5)],
      truncated: false,
    });
  }
  return worlds;
}

/**
 * Lo que tiene que haber entre las formas generadas que el documento acepta: son las partes que el
 * producto de arriba deja fijas. Una regla nueva del motor sobre cualquiera de ellas, sin su par en
 * `validatePage`, encuentra aquí una forma aceptada que el motor ya no aplica.
 */
const repeats = (names: readonly string[]): boolean => new Set(names).size !== names.length;
/** Cuántas formas aceptadas de cada clase tiene que haber, como mínimo. */
const FEWEST_OF_A_KIND = 20;
const KINDS_OF_ACCEPTED: Readonly<Record<string, (one: Case) => boolean>> = {
  "sin forma": (one) => one.shape === undefined,
  "sin agregar, con calculados": ({ shape }) =>
    shape?.groupBy === undefined &&
    shape?.measures === undefined &&
    shape?.calculated !== undefined,
  "agrupa sin medir, con resto": ({ shape }) =>
    shape?.groupBy !== undefined && shape.measures === undefined && shape.limit?.rest === true,
  "una ranura con una variable de campo": ({ slots }) =>
    Object.values(slots).some((refs) => refs.some((ref) => typeof ref !== "string")),
  "una ranura que nombra dos veces un campo": ({ slots }) =>
    Object.values(slots).some((refs) => repeats(written(refs))),
  "el orden por una variable de campo": ({ shape }) =>
    shape?.sort?.some((s) => typeof s.field !== "string") === true,
  "el mismo campo dos veces en el orden": ({ shape }) =>
    repeats(written(shape?.sort?.map((s) => s.field) ?? [])),
  "una medida sobre una columna de agrupación": ({ shape }) =>
    shape?.measures?.some((m) => "field" in m && shape.groupBy?.includes(m.field)) === true,
  "una medida con el nombre de la columna que mide": ({ shape }) =>
    shape?.measures?.some((m) => "field" in m && m.field === m.name) === true,
  "la comparación contra una columna de agrupación": ({ shape, compare }) =>
    compare !== undefined && shape?.groupBy?.includes(compare.against.field) === true,
  "un filtro sobre un campo que la forma también entrega": ({ shape }) =>
    shape?.filters?.some(
      (f) => shape.groupBy?.includes(f.field) || shape.measures?.some((m) => m.name === f.field),
    ) === true,
  "un filtro con una variable sin elegir": ({ shape }) =>
    shape?.filters?.some(
      (f) => "value" in f && f.value.kind === "variable" && f.value.name === "sin_elegir",
    ) === true,
  "un filtro con una lista que llega de una variable": ({ shape }) =>
    shape?.filters?.some(
      (f) => "value" in f && f.value.kind === "variable" && f.value.name === "numeros",
    ) === true,
  "una fórmula por fila que usa otro calculado": ({ shape }) =>
    shape?.groupBy === undefined &&
    shape?.measures === undefined &&
    shape?.calculated?.some((c) => c.op === "formula" && calculatedInputs(c).length > 0) === true,
  "una fórmula que acumula": ({ shape }) =>
    shape?.calculated?.some(
      (c) => c.op === "formula" && orderDependentFields(shape).has(c.name),
    ) === true,
  "una razón entre dos calculados": ({ shape }) => {
    const names = new Set(shape?.calculated?.map((c) => c.name));
    return (
      shape?.calculated?.some(
        (c) =>
          c.op === "ratio" &&
          c.numerator !== c.denominator &&
          refsOf(c).every((ref) => names.has(ref)),
      ) === true
    );
  },
};

describe("con nombres que chocan, el documento y el motor siguen diciendo lo mismo", () => {
  const verdicts = GENERATED_CORPUS.map((one) => ({
    one,
    document: documentRejects(one),
    engine: engineProblems(one, datasetsOf(one)),
  }));
  const accepted = verdicts.filter((v) => v.document.length === 0).map((v) => v.one);

  it("validatePage acepta una forma generada si y solo si el motor la aplica sobre algún dataset", () => {
    // Si el generador se degrada, lo de abajo afirmaría menos. Al menos una de cada cuatro formas
    // vale y al menos una de cada cuatro no, y entre las que valen hay varias de cada clase.
    expect(accepted.length).toBeGreaterThan(GENERATED / 4);
    expect(verdicts.length - accepted.length).toBeGreaterThan(GENERATED / 4);
    const scarce = Object.entries(KINDS_OF_ACCEPTED)
      .map(([kind, has]) => ({ kind, count: accepted.filter(has).length }))
      .filter(({ count }) => count < FEWEST_OF_A_KIND);
    expect(scarce).toEqual([]);

    const apart = verdicts
      .filter((v) => (v.document.length === 0) !== (v.engine.length === 0))
      .map((v) => ({ case: v.one, document: v.document, engine: [...new Set(v.engine)] }));
    expect({ count: apart.length, first: apart.slice(0, 5) }).toEqual({ count: 0, first: [] });
  });

  it("las formas generadas provocan cada problema que el documento tiene que decir, y ninguno de afuera", () => {
    const seen = new Set(verdicts.flatMap((v) => v.engine));
    expect([...seen].sort()).toEqual(problemsOfTheDocument);
    const reasons = new Set(verdicts.flatMap((v) => v.document));
    expect([...reasons].sort()).toEqual([
      "duplicate_name",
      "rest_needs_measures",
      "sort_by_cumulative",
      "unknown_field",
    ]);
  });
});
