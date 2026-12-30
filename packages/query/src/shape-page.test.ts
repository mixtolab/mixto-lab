/**
 * It ties the page document to the shape engine (ADR 0163, fix).
 *
 * «Solid document» asks that every saved page validates and can be seen. `validatePage` does not
 * know the dataset columns and the engine does. This test fixes the part that does not depend on
 * them: over a dataset that lacks nothing (each column the shape names exists once, in view and
 * with a type that serves each use), `validatePage` accepts a shape if and only if the engine
 * applies it.
 *
 * The shapes are not chosen by hand: they are the product of the alternatives of each part, built
 * from the closed lists of `core`. A new engine rule that does not depend on the columns, without
 * its counterpart in `validatePage`, leaves some accepted shape that the engine does not apply, and
 * this test goes red. A new `validatePage` rule the engine does not have, too: the page could be
 * seen.
 *
 * There are two corpora. The first crosses the operations, with names that do not clash and a fixed
 * dataset. The second (at the end of the file) crosses the names: shapes generated from a seed,
 * each tested with all the datasets it may have in front.
 */
import type { Row } from "@mixto/connectors";
import {
  AGGREGATIONS,
  calculatedInputs,
  FILTER_LIST_OPS,
  FILTER_SCALAR_OPS,
  groupField,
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

// ── The dataset: made-up sales, with one column of each type the shape uses ───────────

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

/** The names the corpus gives its calculated fields. None is a dataset column. */
const CALCULATED_NAMES = ["c1", "c2", "c3"] as const;

interface World {
  readonly columns: readonly ResultColumn[];
  readonly rows: readonly Row[];
  readonly truncated: false;
}

/**
 * The results each shape is tested against: the dataset, with rows and without them, and the same with
 * one more column for each calculated field name. The second exists for the third shape of another
 * change: a calculated field that names one declared later is not fixed by the dataset bringing a column
 * with that name.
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

// ── The alternatives of each part ──────────────────────────────────────────────────────

const fixed = <T>(value: T) => ({ kind: "value" as const, value });

/** Each filter operation, with a value of its column's type. In each list some row passes. */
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
/** One for each aggregation of the closed list. */
const MEASURES_BY_AGGREGATION: readonly Measure[][] = AGGREGATIONS.map((agg) => [
  measure("venta", agg),
]);

const CALCULATED_OPS = ["ratio", "share", "cumulative", "formula"] as const;
// If the document adds a calculated field operation, this stops compiling until it enters the
// corpus.
const everyCalculatedOp: Exclude<Calculated["op"], (typeof CALCULATED_OPS)[number]> extends never
  ? true
  : never = true;

/** A dataset column (`column`), or a field the shape delivers (`measure`). */
type NodeOf = (name: string) => FormulaNode;
const byWorld: NodeOf = (name) => ({
  kind: COLUMNS.some((column) => column.name === name) ? "column" : "measure",
  name,
});

/** A formula names its two fields: with `running`, it also accumulates the first. */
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
 * The calculated fields over `base`, a numeric field the shape delivers: lone, chained, forward,
 * over themselves, repeated, over a grouping column and with the name of a measure.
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

/** A few, to cross them with the filters and with each aggregation. */
function someCalculated(base: string): (Calculated[] | undefined)[] {
  const [c1, c2] = CALCULATED_NAMES;
  return [
    undefined,
    ...CALCULATED_OPS.map((op) => [calculated(c1, op, base, base)]),
    [calculated(c1, "cumulative", base, base), calculated(c2, "ratio", c1, base)],
  ];
}

/** The corpus field variables: name → its candidates, over `base`. */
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
/** The edges of `count` the schema leaves. */
const LIMITS_AT_THE_EDGES: readonly PageShape["limit"][] = [
  undefined,
  { count: 1, rest: true },
  { count: 100_000, rest: true },
];

// ── The corpus ─────────────────────────────────────────────────────────────────────────

interface Case {
  /** Without a shape, the widget receives the result as it arrives. */
  readonly shape?: PageShape;
  readonly slots: Readonly<Record<string, readonly ShapeFieldRef[]>>;
  /** The measure it is compared against, which also has to come out of the shape. */
  readonly compare?: { readonly against: { readonly kind: "measure"; readonly field: string } };
  /** The field variables the shape names, with their candidates. */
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
  /** One more field named by a slot and the comparison, declared or not by the shape. */
  readonly strays: readonly (string | undefined)[];
}

/** All combinations of the alternatives of each part. */
function* product(parts: Parts): Generator<Case> {
  for (const filters of parts.filters) {
    for (const groupBy of parts.groupBys) {
      for (const measures of parts.measures) {
        const aggregated = groupBy !== undefined || measures !== undefined;
        // A numeric field and any one the shape delivers. Without aggregation they are dataset
        // columns: there what the document cannot know is whether they exist, and they exist.
        const base = aggregated ? "venta" : "monto";
        const anchor = measures?.[0]?.name ?? groupBy?.[0] ?? "monto";
        for (const calculatedList of parts.calculated(base)) {
          const declared = new Set(calculatedList?.map((c) => c.name));
          const choices = fieldChoices(base);
          const names = (sort: Sort): readonly string[] =>
            typeof sort.field === "string" ? [sort.field] : (choices[sort.field.name] ?? []);
          for (const sort of parts.sorts(base)) {
            // Without aggregation, a name that is not a calculated field's is a dataset column.
            // Those the corpus names exist, except those of the undeclared calculated fields.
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
 * Three products: the whole structure (group, measure, calculate, order and limit, all against
 * all), each filter against each part, and each aggregation against each part. The last two add a
 * slot and a comparison that name a field the shape may not deliver.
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

// ── The document and the engine, over the same shape ───────────────────────────────────

const BOX = { x: 0, y: 0, w: 12, h: 4 };

/** A page with a single widget, carrying the shape. */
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

/** The reasons with which the document rejects the shape; empty if it accepts it. */
function documentRejects(one: Case): string[] {
  const result = validatePage(pageWith(one));
  if (result.ok) return [];
  for (const problem of result.problems) {
    // If the problem is not the shape's, the test page is badly built.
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

/**
 * The problem with which the engine rejects the shape over that result, or null if it applies it.
 */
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
    // Any other error is not a rejection: it is an engine failure, and the test fails with it.
    if (!isAppError(error) || error.details.reason !== "shape_not_applicable") throw error;
    return error.details.problem as ShapeProblem;
  }
}

/** Each combination of what the person can choose in the field variables. */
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
 * The problems with which the engine rejects the shape; empty if it applies it. It applies it if
 * there is a result with which it does not reject it, whatever the person chooses: a page is seen
 * over a dataset, and there each candidate has to serve.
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
 * Each engine problem: whether it can happen even if the dataset lacks nothing (and then the
 * document has to say it beforehand), or whether it comes from something the document does not
 * know: the columns, a variable's value or a cut result. A new engine problem does not compile
 * until it is here.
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
  // The types and levels of a formula: the document does not load the function catalog (ADR 0274).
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
    // The corpus comes from the document's closed lists: without that, what follows would assert
    // less.
    expect(everyCalculatedOp).toBe(true);
    const aggregations = new Set(CORPUS.flatMap((c) => c.shape?.measures?.map((m) => m.agg) ?? []));
    expect([...aggregations].sort()).toEqual([...AGGREGATIONS].sort());
    const ops = new Set(CORPUS.flatMap((c) => c.shape?.filters?.map((f) => f.op) ?? []));
    expect([...ops].sort()).toEqual(
      [...FILTER_SCALAR_OPS, ...FILTER_LIST_OPS, "between", "is_null", "not_null"].sort(),
    );
    // There are shapes on both sides.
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

// ── The second corpus: generated shapes, with clashing names ───────────────────────────

/**
 * The product above crosses the operations, but its names were chosen not to clash: there a measure
 * is never named like a grouping column, nor a calculated field like a filter's field, nor does a
 * slot name the same thing twice. Here each name in the shape (columns, measures, calculated
 * fields, order, slots, variable candidates) comes from the same small pool, so they clash in every
 * way (review, ADR 0163).
 */
const POOL = ["a", "b", "c", "d", "e", "f"] as const;
const GENERATED = 10_000;
const SEED = 627;

interface Draw {
  /** An integer from 0 to `below - 1`. */
  int(below: number): number;
  /** True `perCent` times out of a hundred. */
  chance(perCent: number): boolean;
  pick<T>(items: readonly T[]): T;
}

/**
 * Seeded random, only with 32-bit integer arithmetic: the same sequence on each run and each
 * machine. Without `Math.random`: the corpus does not change from one time to another.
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

/** A filter on a numeric column: each kind of operation, with a fixed value or by variable. */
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
 * A shape with its slots, its comparison and its field variables. One of every two cases is built
 * almost without noise (each name is chosen among those that serve in that place), so there are
 * many valid shapes with a bit of everything; the rest, with noise, so there are invalid ones.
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

  // 0: without aggregating; 1: only groups; 2: only measures; 3: groups and measures.
  const kind = draw.int(4);
  const aggregated = kind > 0;
  /** The names the shape uses as dataset columns, and those it delivers. */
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

  /** What a calculated field can name: the measures and the earlier calculated fields. */
  const usable: string[] = measures?.map((m) => m.name) ?? [];
  /** The calculated fields that come from a running total: they are not ordered by. */
  const late = new Set<string>();
  const input = (): string => {
    // Without aggregation, a name that is not an earlier calculated field's is a dataset column.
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
        // Without grouping there is nothing to accumulate inside a formula: it goes row by row.
        const running = op === "formula" && aggregated && draw.chance(40);
        const name = prefer(without([...outputs, ...columns]));
        outputs.add(name);
        usable.push(name);
        if (op === "cumulative" || running || late.has(first) || late.has(second)) late.add(name);
        return calculated(name, op, first, second, nodeOf, running);
      })
    : undefined;

  /** What the order, a slot or the comparison can name. */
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

/** Each name the case mentions that can be a dataset column. */
function mentioned({ shape, slots, compare, fields }: Case): string[] {
  return [
    ...new Set([
      ...(shape?.filters?.map((f) => f.field) ?? []),
      ...(shape?.groupBy?.map(groupField) ?? []),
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
 * With clashing names there is no dataset «that lacks nothing» that can be fixed in advance:
 * whether column `a` exists or not changes what the shape means. That is why here it is tested with
 * all: one dataset for each subset of the names the case mentions, with all its columns numeric
 * (the type that serves each use of the corpus). What the engine rejects in all, it rejects with
 * any dataset.
 */
function datasetsOf(one: Case): World[] {
  const names = mentioned(one);
  const worlds: World[] = [];
  // From all the names to none.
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
 * What there has to be among the generated shapes the document accepts: they are the parts the
 * product above leaves fixed. A new engine rule on any of them, without its counterpart in
 * `validatePage`, finds here an accepted shape the engine no longer applies.
 */
const repeats = (names: readonly string[]): boolean => new Set(names).size !== names.length;
/** How many accepted shapes of each kind there have to be, at least. */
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
    // If the generator degrades, what follows would assert less. At least one of every four shapes
    // is valid and at least one of every four is not, and among the valid ones there are several of
    // each kind.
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
