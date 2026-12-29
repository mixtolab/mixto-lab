/**
 * The formulas of a widget without a data model (ADR 0274): what they ask for, and the summaries the server
 * makes over a result that fits whole. With one that does not fit, the source makes them
 * (`source-shape.ts`). The calculation between totals is the same on both paths (`formula-cells.ts`).
 *
 * A formula that names a column that arrives empty for whoever asks is not calculated, nor are its
 * summaries: `IFEMPTY(SUM([sueldo]), 0)` does not give zero, it arrives empty and marked (ADR 0228, point
 * 10).
 */
import type { CommonType, CommonValue } from "@mixto/connectors";
import {
  AppError,
  calculatedInputs,
  FORMULA_VARIABLE_TYPES,
  type PageShape,
  type PageVariableType,
  zoneClock,
} from "@mixto/core";
import type { Magnitude } from "@mixto/core/format";
import {
  type CheckedFormula,
  checkFormula,
  compare,
  compareValues,
  compileFormula,
  decimalValue,
  divide,
  type Exact,
  emptyOperands,
  exactOf,
  exactOfFloat,
  expandFormula,
  FORMULA_FUNCTIONS,
  type FormulaCallNode,
  type FormulaColumnNode,
  type FormulaKind,
  type FormulaNode,
  type FormulaPlan,
  type FormulaProblem,
  type FormulaScope,
  type FormulaSettings,
  type FormulaSummaryReader,
  type FormulaType,
  type FormulaValue,
  finite,
  formulaStorageProblem,
  isExact,
  namesIn,
  planFormulas,
  printFormula,
  readValue,
  runningTotal,
  shownMagnitude,
  simpleMagnitude,
  writeValue,
} from "@mixto/core/formula";
import type { ResultColumn } from "./access";
import { isCalendarDate } from "./dates";
import { type FormulaCell, startFormulaCells } from "./formula-cells";

export type PageCalculated = NonNullable<PageShape["calculated"]>[number];
export type PageMeasure = NonNullable<PageShape["measures"]>[number];
type FormulaSpec = Extract<PageCalculated, { op: "formula" }>;

/**
 * What a formula needs to know and is not in the result. It travels to the shape thread: it is JSON.
 */
export interface ShapeFormulaContext {
  /** Today in the workspace's zone, resolved once per request. */
  readonly today: string;
  /** The first day of the week: 1 Monday … 7 Sunday. */
  readonly weekStart: number;
  /**
   * What each dataset column is in, according to its setting (`magnitudeOf`), or `null` if it does not
   * say. A column that a formula names and is not here is a failure of the caller: that way dollars and
   * pesos are not added because someone forgot to say it.
   */
  readonly columns: Readonly<
    Record<string, { readonly magnitude: Magnitude | null; readonly varies?: boolean }>
  >;
  /** The type with which the page declares each variable the formulas name. */
  readonly variables: Readonly<Record<string, PageVariableType>>;
}

export interface FormulaSourceColumn {
  readonly type: CommonType;
  readonly masked: boolean;
}

export type FormulaFieldProblem = (
  field: string,
  problem:
    | { readonly kind: "unknown_field"; readonly name: string }
    | { readonly kind: "wrong_type"; readonly name: string }
    | { readonly kind: "unknown_variable"; readonly name: string }
    | { readonly kind: "invalid_value"; readonly name: string }
    | { readonly kind: "formula"; readonly reason: string; readonly path: string },
) => AppError;

export interface FormulaFieldsInput {
  readonly calculated: readonly PageCalculated[];
  /** Whether the shape groups or summarizes. If not, a formula goes row by row. */
  readonly aggregated: boolean;
  readonly groupBy: readonly string[];
  readonly measures: readonly PageMeasure[];
  /**
   * A column of the dataset, or `null` if it is not there or whoever asks does not see it: they are
   * not told apart.
   */
  readonly column: (name: string) => FormulaSourceColumn | null;
  /** The type with which a measure of the shape comes out. */
  readonly output: (name: string) => FormulaSourceColumn | null;
  readonly timezone: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly context: ShapeFormulaContext | undefined;
  readonly problem: FormulaFieldProblem;
  /**
   * Whether there is a period to compare with (`COMPARED`, `CHANGE`, ADR 0283). Without it, a formula
   * that looks at it is not calculated: it arrives empty and with the `comparison_required` warning.
   */
  readonly compared?: boolean | undefined;
}

/** A field calculated by a formula, ready to fill its column. */
export interface FormulaField {
  readonly name: string;
  readonly type: CommonType;
  readonly masked: boolean;
  /** What it is in, to show it. */
  readonly magnitude: Magnitude | null;
  /** The measures of the shape it reads; without grouping, the columns and the calculated ones. */
  readonly inputs: readonly string[];
  /** Variables not chosen that it uses. */
  readonly emptyVariables: readonly string[];
  /** The expanded formula, and when to warn of an empty. */
  readonly formula: FormulaNode;
  readonly flag: FormulaNode | null;
  /** It looks at the period compared with and there is none: it is not calculated (ADR 0283). */
  readonly unavailable?: "comparison_required";
}

/** Whether a formula looks at the period compared with. */
export const looksAtComparison = (node: FormulaNode): boolean =>
  node.kind === "call" &&
  (node.fn === "compared" || node.fn === "change" || node.args.some(looksAtComparison));

/**
 * A summary that only serves to warn: how many rows were left half done, and because of which
 * column.
 */
export interface EmptyCount {
  readonly field: string;
  readonly summary: FormulaCallNode;
  /** `null`: all those left half done. */
  readonly column: string | null;
}

export interface FormulaFields {
  readonly fields: ReadonlyMap<string, FormulaField>;
  /** The totals they ask for, together. Empty if the shape does not group. */
  readonly plan: FormulaPlan;
  /** The groupings of the plan that are not that of the shape, by their position. */
  readonly others: readonly number[];
  /**
   * The position of the shape's grouping, or -1 if no summary asks for it. It is of the question's
   * period: the same one in the compared one is another (`compared`).
   */
  readonly own: number;
  readonly cuts: readonly FormulaColumnNode[];
  readonly counts: readonly EmptyCount[];
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly settings: FormulaSettings;
  readonly variable: (name: string) => FormulaValue;
  /** The variables they name, with their value. */
  readonly variables: ReadonlyMap<
    string,
    { readonly type: FormulaType; readonly value: FormulaValue }
  >;
}

const call = (fn: string, ...args: FormulaNode[]): FormulaCallNode => ({ kind: "call", fn, args });
const field = (name: string): FormulaNode => ({ kind: "measure", name });
const NOTHING: FormulaPlan = { groupings: [] };

/** Nothing chosen: the same as in a filter. */
const isEmptyChoice = (value: unknown): boolean =>
  value === null || value === undefined || value === "";

const NUMBERS: ReadonlySet<CommonType> = new Set(["integer", "decimal", "float"]);

/** A measure keeps the currency or unit of its column if it is a value of it; counting does not. */
const KEEPS_MAGNITUDE: ReadonlySet<string> = new Set(["sum", "avg", "min", "max"]);

/** The formulas of a shape, checked against the real columns. `null` if it has none. */
export function prepareFormulas(input: FormulaFieldsInput): FormulaFields | null {
  const formulas = input.calculated.filter((c): c is FormulaSpec => c.op === "formula");
  if (formulas.length === 0) return null;
  const { context, aggregated, problem } = input;
  if (context === undefined) {
    throw new AppError("internal", "The shape has formulas and nobody said how to calculate them");
  }
  const zone = zoneClock(input.timezone);
  const settings: FormulaSettings = { zone, weekStart: context.weekStart, today: context.today };

  // ── Variables ──
  const values = new Map<string, { readonly type: FormulaType; readonly value: FormulaValue }>();
  const variableOf = (owner: string, name: string) => {
    const known = values.get(name);
    if (known !== undefined) return known;
    const declared = Object.hasOwn(context.variables, name) ? context.variables[name] : undefined;
    const type: FormulaType | undefined =
      declared !== undefined && Object.hasOwn(FORMULA_VARIABLE_TYPES, declared)
        ? FORMULA_VARIABLE_TYPES[declared as keyof typeof FORMULA_VARIABLE_TYPES]
        : undefined;
    if (type === undefined || !Object.hasOwn(input.values, name)) {
      throw problem(owner, { kind: "unknown_variable", name });
    }
    const raw = input.values[name];
    const value = isEmptyChoice(raw) ? null : variableValue(type, raw);
    if (value === undefined) throw problem(owner, { kind: "invalid_value", name });
    const made = { type, value };
    values.set(name, made);
    return made;
  };

  // ── What exists ──
  const measures = new Map(input.measures.map((m) => [m.name, m]));
  const magnitudeOf = (name: string) => {
    if (!Object.hasOwn(context.columns, name)) {
      throw new AppError("internal", "Nobody said in what unit a column of a formula is");
    }
    return context.columns[name] ?? { magnitude: null };
  };
  const columnOf = (name: string) => {
    const found = input.column(name);
    if (found === null) return null;
    const { magnitude, varies } = magnitudeOf(name);
    return { type: found.type, magnitude, ...(varies === undefined ? {} : { varies }) };
  };
  const measureKind = (measure: PageMeasure): ReturnType<FormulaScope["measure"]> => {
    const type = input.output(measure.name)?.type;
    if (type === undefined) return null;
    const from =
      measure.agg !== "count_rows" && KEEPS_MAGNITUDE.has(measure.agg)
        ? magnitudeOf(measure.field)
        : { magnitude: null };
    return { type, level: "total", magnitude: simpleMagnitude(from.magnitude, from.varies) };
  };

  const fail = (owner: string, problems: readonly FormulaProblem[]): AppError => {
    const [first] = problems;
    const name = String(first?.params.name ?? "");
    // A column that is not there or that whoever asks does not see answers the same as in the rest
    // of the shape.
    if (first?.reason === "unknown_name") return problem(owner, { kind: "unknown_field", name });
    return problem(owner, {
      kind: "formula",
      reason: first?.reason ?? "syntax",
      path: first?.path ?? "",
    });
  };
  const wrongLevel = (owner: string) =>
    problem(owner, { kind: "formula", reason: "wrong_level", path: "" });
  const scopeOf = (owner: string): Pick<FormulaScope, "column" | "table" | "variable"> => ({
    column: (name, table) => (table === undefined ? columnOf(name) : null),
    table: () => false,
    variable: (name) => ({ type: variableOf(owner, name).type }),
  });
  const accept = (owner: string, checked: CheckedFormula) => {
    if (!checked.ok) throw fail(owner, checked.problems);
    return checked;
  };

  const kinds = new Map<FormulaNode, FormulaKind>();
  const fields = new Map<string, FormulaField>();
  const keep = (checked: { readonly kinds: ReadonlyMap<FormulaNode, FormulaKind> }) => {
    for (const [node, kind] of checked.kinds) kinds.set(node, kind);
  };
  const emptyVariablesOf = (names: readonly { readonly name: string }[]) =>
    names.flatMap(({ name }) => (values.get(name)?.value === null ? [name] : []));
  const fixed = (node: FormulaNode) => kinds.get(node)?.level === "value";
  const made = (
    owner: string,
    kind: FormulaKind,
    rest: Pick<FormulaField, "masked" | "inputs" | "emptyVariables" | "formula" | "flag"> &
      Pick<Partial<FormulaField>, "unavailable">,
  ) => {
    fields.set(owner, {
      name: owner,
      type: kind.type,
      magnitude: shownMagnitude(kind.magnitude),
      ...rest,
    });
  };

  for (const { name, formula } of formulas) {
    const stored = formulaStorageProblem(formula);
    if (stored !== null) throw problem(name, { kind: "formula", reason: stored, path: "" });
  }

  // ── Row by row ──
  if (!aggregated) {
    /**
     * Each previous calculated one is one more column of the row, with the value it already has.
     */
    const before = new Map<
      string,
      FormulaSourceColumn & { readonly magnitude: Magnitude | null; readonly varies?: boolean }
    >();
    const inRow = (one: string) => {
      const found = before.get(one);
      if (found !== undefined) return found;
      const column = columnOf(one);
      return column && { ...column, masked: input.column(one)?.masked === true };
    };
    for (const spec of input.calculated) {
      const { name } = spec;
      // A repeated name is said by the shape engine, with all the fields in view.
      if (before.has(name)) continue;
      const declared = (one: string) => {
        if (!before.has(one)) throw problem(name, { kind: "unknown_field", name: one });
      };
      if (spec.op !== "formula") {
        const from = (spec.op === "ratio" ? [spec.numerator, spec.denominator] : [spec.field]).map(
          inRow,
        );
        const [first] = from;
        const masked = from.some((one) => one?.masked === true);
        // A name that is not there is said by the shape engine, which checks these calculations.
        if (spec.op === "cumulative" && first) before.set(name, { ...first, masked });
        else before.set(name, { type: "float", magnitude: null, masked });
        continue;
      }
      // A previous formula is expanded: stored, a price per kilo no longer says it is per kilo.
      const expanded = expandFormula(asColumns(spec.formula, declared), (node) => {
        const inner = node.kind === "column" ? fields.get(node.name) : undefined;
        return inner ? { key: inner.name, name: inner.name, formula: inner.formula } : null;
      });
      if (!expanded.ok) throw fail(name, [expanded.problem]);
      const { formula, names: used } = expanded;
      const scope: FormulaScope = {
        ...scopeOf(name),
        column: (one, table) => (table === undefined ? inRow(one) : null),
        measure: () => null,
      };
      const checked = accept(name, checkFormula(formula, scope));
      if (checked.level !== "row" && checked.level !== "value") throw wrongLevel(name);
      keep(checked);
      const masked = used.columns.some((one) => inRow(one.name)?.masked === true);
      const flag = masked ? null : emptyOperands(formula, fixed);
      if (flag !== null) keep(accept(name, checkFormula(flag, scope)));
      before.set(name, {
        type: checked.type,
        magnitude: shownMagnitude(checked.magnitude),
        ...(checked.magnitude?.varies ? { varies: true } : {}),
        masked,
      });
      made(name, checked, {
        masked,
        inputs: used.columns.map((one) => one.name),
        emptyVariables: emptyVariablesOf(used.variables),
        formula,
        flag,
      });
    }
    return {
      fields,
      plan: NOTHING,
      others: [],
      own: -1,
      cuts: [],
      counts: [],
      kinds,
      settings,
      variable: (name) => values.get(name)?.value ?? null,
      variables: values,
    };
  }

  // ── By group ──
  /**
   * The calculated ones already declared: what each one is left in and what it says, written as a
   * formula.
   */
  const known = new Map<string, { readonly kind: FormulaKind; readonly formula: FormulaNode }>();
  /**
   * A fixed calculation the language does not admit (accumulating a fixed value): it only gets in the way
   * if it is named.
   */
  const refused = new Map<string, readonly FormulaProblem[]>();
  const kindOf = (name: string): ReturnType<FormulaScope["measure"]> => {
    const measure = measures.get(name);
    if (measure !== undefined) return measureKind(measure);
    const kind = known.get(name)?.kind;
    if (kind === undefined) return null;
    const level = kind.level === "total" ? "total" : "result";
    return { type: kind.type, level, magnitude: kind.magnitude };
  };

  function written(spec: PageCalculated): FormulaNode {
    switch (spec.op) {
      case "ratio":
        return call("divide", field(spec.numerator), field(spec.denominator));
      case "share": {
        const whole =
          kindOf(spec.field)?.level === "total"
            ? call("total", field(spec.field))
            : wholeOf(spec.field);
        return call("divide", field(spec.field), whole);
      }
      case "cumulative":
        return call("running", field(spec.field));
      case "formula":
        return spec.formula;
    }
  }
  /**
   * The total of a field that already looks at the whole response, for its share. `TOTAL` does not accept
   * it, but the shape engine does define it: that of a running total is that of what it accumulates, and
   * that of a calculation, the same calculation between the totals of its parts.
   */
  const wholes = new Map<string, FormulaNode>();
  function wholeOf(name: string): FormulaNode {
    const before = wholes.get(name);
    if (before !== undefined) return before;
    const formula = measures.has(name) ? undefined : known.get(name)?.formula;
    const made = formula === undefined ? call("total", field(name)) : whole(formula);
    wholes.set(name, made);
    return made;
  }
  function whole(node: FormulaNode): FormulaNode {
    if (node.kind === "measure") return wholeOf(node.name);
    if (node.kind !== "call") return node;
    const use = FORMULA_FUNCTIONS.get(node.fn)?.use;
    if (use === "summary") return call("total", node);
    const [first] = node.args;
    if (use === "context" && first !== undefined) return whole(first);
    return { ...node, args: node.args.map(whole) };
  }

  for (const spec of input.calculated) {
    const { name } = spec;
    // A repeated name is said by the shape engine, with all the fields in view.
    if (measures.has(name) || known.has(name) || refused.has(name)) continue;
    if (spec.op !== "formula") {
      // The same the shape engine checks, and with its same problem.
      for (const one of calculatedInputs(spec)) {
        const kind = kindOf(one);
        if (kind === null) throw problem(name, { kind: "unknown_field", name: one });
        if (!NUMBERS.has(kind.type)) throw problem(name, { kind: "wrong_type", name: one });
      }
    }
    const formula = written(spec);
    const checked = checkFormula(formula, {
      ...scopeOf(name),
      measure: (one) => {
        const why = refused.get(one);
        if (why !== undefined) throw fail(name, why);
        return kindOf(one);
      },
    });
    if (!checked.ok && spec.op !== "formula") {
      refused.set(name, checked.problems);
      continue;
    }
    const { type, level, magnitude } = accept(name, checked);
    if (level === "row") throw wrongLevel(name);
    known.set(name, { kind: { type, level, magnitude }, formula });
  }

  const cuts = input.groupBy.map((name): FormulaColumnNode => ({ kind: "column", name }));
  const live: { readonly name: string; readonly formula: FormulaNode }[] = [];
  for (const { name } of formulas) {
    const own = known.get(name);
    if (own === undefined) continue;
    const { kind } = own;
    const expanded = expandFormula(own.formula, (node) => {
      if (node.kind !== "measure" || measures.has(node.name)) return null;
      const inner = known.get(node.name);
      return inner ? { key: node.name, name: node.name, formula: inner.formula } : null;
    });
    if (!expanded.ok) throw fail(name, [expanded.problem]);
    const used = expanded.names;
    // The types of each piece, already expanded. What is joined was already checked, measure by
    // measure.
    const scope: FormulaScope = {
      ...scopeOf(name),
      column: (one, table) => {
        const found = table === undefined ? columnOf(one) : null;
        return found && { type: found.type, magnitude: null };
      },
      measure: (one) => {
        const measure = measures.get(one);
        const kindOfMeasure = measure === undefined ? null : measureKind(measure);
        return kindOfMeasure && { ...kindOfMeasure, magnitude: null };
      },
    };
    keep(accept(name, checkFormula(expanded.formula, scope)));
    const masked =
      used.columns.some((one) => input.column(one.name)?.masked === true) ||
      used.measures.some((one) => input.output(one.name)?.masked === true);
    // Without a period to compare with, what looks at it is not calculated: nor are its summaries
    // asked for.
    const unavailable = !input.compared && looksAtComparison(expanded.formula);
    // Of a loose summary, `emptyOperands` speaks of its rows: that is counted by the warnings further
    // down.
    const flag =
      masked || unavailable || isSummary(expanded.formula)
        ? null
        : emptyOperands(expanded.formula, fixed);
    if (flag !== null) keep(accept(name, checkFormula(flag, scope)));
    made(name, kind, {
      masked,
      inputs: used.measures.map((one) => one.name),
      emptyVariables: emptyVariablesOf(used.variables),
      formula: expanded.formula,
      flag,
      ...(unavailable && !masked ? { unavailable: "comparison_required" as const } : {}),
    });
    if (!masked && !unavailable) live.push({ name, formula: expanded.formula });
  }

  const planned = planFormulas(
    // The warning between totals reads the same summaries as its formula.
    live.map(({ formula }) => formula),
    cuts,
  );
  if (!planned.ok) {
    const owner = live.at(-1)?.name ?? "";
    throw problem(owner, { kind: "formula", reason: planned.reason, path: "" });
  }
  const { plan } = planned;
  const own = plan.groupings.findIndex((one) => !one.compared && one.cuts.length === cuts.length);

  /**
   * For each summary, in which rows it was left half done. The same one in two formulas warns in
   * both.
   */
  const counts: EmptyCount[] = [];
  for (const { name, formula } of live) {
    for (const summary of summariesIn(formula)) {
      const flag = emptyOperands(summary, fixed);
      if (flag === null) continue;
      const count = (condition: FormulaNode, column: string | null) => {
        const node = call("countrows", condition);
        keep(accept(name, checkFormula(node, { ...scopeOf(name), measure: () => null })));
        counts.push({ field: name, summary: node, column });
      };
      count(flag, null);
      for (const { name: column } of namesIn(summary).columns) {
        count(call("and", flag, call("isempty", { kind: "column", name: column })), column);
      }
    }
  }
  return {
    fields,
    plan,
    own,
    others: plan.groupings.flatMap((_, at) => (at === own ? [] : [at])),
    cuts,
    counts,
    kinds,
    settings,
    variable: (name) => values.get(name)?.value ?? null,
    variables: values,
  };
}

/**
 * Without grouping there are no measures: what is named that way is a previous calculated one, which
 * is another column.
 */
function asColumns(node: FormulaNode, check: (name: string) => void): FormulaNode {
  if (node.kind === "measure") {
    check(node.name);
    return { kind: "column", name: node.name };
  }
  if (node.kind !== "call") return node;
  return { ...node, args: node.args.map((arg) => asColumns(arg, check)) };
}

const isSummary = (node: FormulaNode): boolean =>
  node.kind === "call" && FORMULA_FUNCTIONS.get(node.fn)?.use === "summary";

/**
 * The summaries written in a formula, each one once. Those inside `COMPARED` are of the other
 * period: their rows are not those of the response (that of `CHANGE` is also of this one).
 */
function summariesIn(formula: FormulaNode): readonly FormulaCallNode[] {
  const found = new Map<string, FormulaCallNode>();
  const visit = (node: FormulaNode): void => {
    if (node.kind !== "call") return;
    if (isSummary(node)) found.set(printFormula(node), node);
    else if (node.fn !== "compared") node.args.forEach(visit);
  };
  visit(formula);
  return [...found.values()];
}

/** The value chosen in a variable, or `undefined` if it is not of the type it declares. */
function variableValue(type: FormulaType, raw: unknown): FormulaValue | undefined {
  switch (type) {
    case "decimal": {
      // What arrives through the web address is text; what comes from the page, a number.
      if (typeof raw === "number" && Number.isFinite(raw)) return exactOfFloat(raw);
      return typeof raw === "string" ? (exactOf(raw) ?? undefined) : undefined;
    }
    case "boolean":
      return typeof raw === "boolean" ? raw : undefined;
    case "date":
      return isCalendarDate(raw) ? raw : undefined;
    default:
      return typeof raw === "string" ? raw : undefined;
  }
}

// ── The summaries, on the server ──────────────────────────────────────────────────────

/** A half-done summary: it is given the value of each row its condition lets through. */
interface Accumulator {
  add(value: FormulaValue): void;
  total(): FormulaValue;
}

const exactCount = (count: number): Exact => ({ n: BigInt(count), d: 1n, scale: 0 });

/**
 * How it is known whether two values are the same: an approximate one, by its 15 digits, as on comparing
 * it.
 */
function sameKey(value: NonNullable<FormulaValue>): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return String(value);
  const text = decimalValue(isExact(value) ? value : exactOfFloat(value));
  const short = text.includes(".") ? text.replace(/\.?0+$/, "") : text;
  return short === "-0" ? "0" : short;
}

/**
 * Which goes first. An approximate one is compared whole: the minimum of a column is one of its
 * values.
 */
function order(a: NonNullable<FormulaValue>, b: NonNullable<FormulaValue>): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "object" && typeof b === "object") return compare(a, b);
  return compareValues(a, b);
}

function accumulator(fn: string): Accumulator {
  switch (fn) {
    case "sum": {
      const step = runningTotal();
      let last: FormulaValue = null;
      return {
        add: (value) => {
          last = step(value);
        },
        total: () => last,
      };
    }
    case "average": {
      const step = runningTotal();
      let last: FormulaValue = null;
      let count = 0;
      return {
        add: (value) => {
          if (value === null) return;
          last = step(value);
          count += 1;
        },
        total: () => averageOf(last, count),
      };
    }
    case "count":
    case "countrows": {
      let count = 0;
      return {
        add: (value) => {
          if (value !== null) count += 1;
        },
        total: () => exactCount(count),
      };
    }
    case "countunique": {
      const seen = new Set<string>();
      return {
        add: (value) => {
          if (value !== null) seen.add(sameKey(value));
        },
        total: () => exactCount(seen.size),
      };
    }
    case "min":
    case "max": {
      const sign = fn === "min" ? -1 : 1;
      let best: FormulaValue = null;
      return {
        add: (value) => {
          if (value !== null && (best === null || order(value, best) * sign > 0)) best = value;
        },
        total: () => best,
      };
    }
    default:
      throw new AppError("internal", "Not a summary of the catalog");
  }
}

/** An average, from its sum and its count: exact to the end if the column is. */
export function averageOf(sum: FormulaValue, count: number): FormulaValue {
  if (sum === null || count === 0) return null;
  if (typeof sum === "number") return finite(sum / count);
  if (typeof sum === "object") return divide(sum, exactCount(count));
  throw new AppError("internal", "Only numbers have an average");
}

/** Which row it looks at and which not, and what it gathers from each. */
function summaryReader(
  { kinds, settings, variable }: FormulaFields,
  summary: FormulaCallNode,
  read: (name: string) => (row: number) => FormulaValue,
): (row: number) => { readonly value: FormulaValue } | null {
  const rules = FORMULA_FUNCTIONS.get(summary.fn)?.args ?? [];
  // `COUNTROWS` without a table: its first argument is the condition.
  const skip = rules[0] === "table" && summary.args[0]?.kind !== "table" ? 1 : 0;
  const ruleOf = (i: number) => rules[i + skip] ?? "";
  const condition = summary.args.find((_, i) => ruleOf(i) === "boolean");
  const value = summary.args.find((_, i) => ruleOf(i) !== "boolean" && ruleOf(i) !== "table");
  const compile = (node: FormulaNode) => rowCalculation({ kinds, settings, variable }, node, read);
  const passes = condition === undefined ? null : compile(condition);
  const of = value === undefined ? () => true : compile(value);
  return (row) => (passes === null || passes(row) === true ? { value: of(row) } : null);
}

/** A formula per row, over the columns `read` gives. */
export function rowCalculation(
  { kinds, settings, variable }: Pick<FormulaFields, "kinds" | "settings" | "variable">,
  formula: FormulaNode,
  read: (name: string) => (row: number) => FormulaValue,
): (row: number) => FormulaValue {
  return compileFormula<number>(formula, {
    kinds,
    settings,
    division: "float",
    leaf: (node) => {
      if (node.kind === "column") return read(node.name);
      if (node.kind !== "variable") return null;
      const value = variable(node.name);
      return () => value;
    },
  });
}

/**
 * A value of the result, to calculate with it. An integer or decimal of more than a thousand digits
 * does not fit.
 */
export const cellReader =
  (type: CommonType, cell: (row: number) => CommonValue) =>
  (row: number): FormulaValue =>
    readValue(cell(row), type);

/** Where the final calculation reads each total from. */
export interface FormulaTotals {
  /** The totals of a group of the response. */
  readonly group: (group: number) => FormulaSummaryReader;
  /** Those of the rest row. */
  readonly rest: FormulaSummaryReader;
  /** Those of all the rows that passed the filter. */
  readonly all: FormulaSummaryReader;
  /** How much each count of `counts` gave in a group, or in the rest. */
  readonly counted: (count: number, group: number | "rest") => number;
}

/** Which rows belong to each group of a grouping. */
export interface GroupIndex {
  readonly count: number;
  /** The group of each row that passed the filter, by its place among them. */
  readonly groupOf: ArrayLike<number>;
}

export interface FormulaTotalsInput {
  readonly prepared: FormulaFields;
  /** The rows that passed the filter. */
  readonly rows: readonly number[];
  readonly own: GroupIndex;
  /** The rows grouped only by those columns of `groupBy`, by their position. */
  readonly groupBy: (cuts: readonly number[]) => GroupIndex;
  readonly column: (name: string) => (row: number) => FormulaValue;
  /** A measure of the shape over those rows. */
  readonly measure: (name: string, rows: readonly number[]) => FormulaValue;
  /** A measure of the shape in a group of the response, or in the rest. */
  readonly ownMeasure: (name: string, group: number | "rest") => FormulaValue;
  /**
   * Whether these rows are those of the period compared with (ADR 0283): only the groupings of
   * `COMPARED` and `CHANGE` are counted, and `own` is that of all the cuts. Without it, only those of
   * the question's period.
   */
  readonly compared?: boolean | undefined;
}

/**
 * The totals of the formulas over a result that fits whole. The rows are walked once: each summary is
 * calculated once per row and gathered in the group of each grouping it belongs to.
 */
export function totalsOf(input: FormulaTotalsInput): FormulaTotals & {
  /** Gathers the rows of the groups left outside the limit. */
  readonly addRest: (excluded: readonly number[]) => void;
  /**
   * The totals of group `group` of grouping `grouping` of the plan, without going through those of the
   * shape.
   */
  readonly inGrouping: (grouping: number, group: number) => FormulaSummaryReader;
  /** What they give over no row: a count is zero, a sum goes empty. */
  readonly none: FormulaSummaryReader;
} {
  const { prepared, rows, own } = input;
  const { plan } = prepared;
  const compared = input.compared === true;
  // The warnings speak of the rows of the response, not of those of the other period.
  const counts = compared ? [] : prepared.counts;
  /** The grouping of all the cuts, in this period. */
  const ownAt = compared
    ? plan.groupings.findIndex((one) => one.compared && one.cuts.length === prepared.cuts.length)
    : prepared.own;
  const inScope = (at: number) => plan.groupings[at]?.compared === compared;
  const readers = new Map<string, (row: number) => { readonly value: FormulaValue } | null>();
  const readerOf = (summary: FormulaCallNode) => {
    const key = printFormula(summary);
    const known = readers.get(key) ?? summaryReader(prepared, summary, input.column);
    readers.set(key, known);
    return known;
  };
  const places = plan.groupings.map((grouping, at) => ({
    grouping,
    index: !inScope(at) ? null : at === ownAt ? own : input.groupBy(grouping.cuts),
  }));

  interface Task {
    readonly read: (row: number) => { readonly value: FormulaValue } | null;
    readonly fn: string;
    /** Per grouping, one accumulator per group. */
    readonly targets: { readonly groupOf: ArrayLike<number>; readonly into: Accumulator[] }[];
    readonly whole: Accumulator;
    rest: Accumulator;
  }
  const tasks = new Map<string, Task>();
  const taskOf = (summary: FormulaCallNode): Task => {
    const key = printFormula(summary);
    let task = tasks.get(key);
    if (task === undefined) {
      const { fn } = summary;
      const read = readerOf(summary);
      task = { read, fn, targets: [], whole: accumulator(fn), rest: accumulator(fn) };
      tasks.set(key, task);
    }
    return task;
  };
  const target = (summary: FormulaCallNode, { groupOf, count }: GroupIndex) => {
    const task = taskOf(summary);
    const into = Array.from({ length: count }, () => accumulator(summary.fn));
    task.targets.push({ groupOf, into });
    return { task, into };
  };
  const summaries = places.map(({ grouping, index }) =>
    index === null ? [] : grouping.summaries.map((summary) => target(summary, index)),
  );
  const alerts = counts.map(({ summary }) => target(summary, own));

  const everyTask = [...tasks.values()];
  rows.forEach((row, position) => {
    for (const { read, targets, whole: all } of everyTask) {
      const found = read(row);
      if (found === null) continue;
      for (const { groupOf, into } of targets) into[groupOf[position] ?? 0]?.add(found.value);
      all.add(found.value);
    }
  });

  /** The group of each grouping where a group of the response falls: that of any of its rows. */
  const first = new Int32Array(own.count).fill(-1);
  for (let position = rows.length - 1; position >= 0; position -= 1) {
    first[own.groupOf[position] ?? 0] = position;
  }
  const groupIn = (at: number, group: number): number => {
    const position = first[group] ?? -1;
    return position < 0 ? 0 : (places[at]?.index?.groupOf[position] ?? 0);
  };

  // The measures of the shape in the other groupings: with the rows of each group, and only if asked
  // for.
  const members = new Map<number, number[][]>();
  const membersOf = (at: number, group: number): readonly number[] => {
    let lists = members.get(at);
    if (lists === undefined) {
      const index = places[at]?.index ?? undefined;
      lists = Array.from({ length: index?.count ?? 0 }, () => []);
      for (const [position, row] of rows.entries()) {
        lists[index?.groupOf[position] ?? 0]?.push(row);
      }
      members.set(at, lists);
    }
    return lists[group] ?? [];
  };
  const measured = new Map<string, FormulaValue>();
  const measureIn = (name: string, key: string, list: () => readonly number[]): FormulaValue => {
    const id = JSON.stringify([name, key]);
    const known = measured.get(id);
    if (known !== undefined) return known;
    const value = input.measure(name, list());
    measured.set(id, value);
    return value;
  };

  const partOf = (at: number, summary: number) => {
    const grouping = plan.groupings[at];
    const node = grouping?.summaries[summary];
    const measure = grouping?.measures[summary - (grouping?.summaries.length ?? 0)];
    return { node, measure };
  };
  /** Reading a grouping these rows do not count is a mistake of the caller, never an empty. */
  const scoped =
    (read: FormulaSummaryReader): FormulaSummaryReader =>
    (at, summary) => {
      if (!inScope(at)) throw new AppError("internal", "These rows do not count that grouping");
      return read(at, summary);
    };
  const all: FormulaSummaryReader = scoped((at, summary) => {
    const { node, measure } = partOf(at, summary);
    if (node !== undefined) return taskOf(node).whole.total();
    return measure === undefined ? null : measureIn(measure.name, "all", () => rows);
  });
  /** A total of group `place` of grouping `at`. */
  const readIn = (at: number, place: number, summary: number): FormulaValue => {
    if (!inScope(at)) throw new AppError("internal", "These rows do not count that grouping");
    const { node, measure } = partOf(at, summary);
    if (node !== undefined) return summaries[at]?.[summary]?.into[place]?.total() ?? null;
    if (measure === undefined) return null;
    if (at === ownAt) return input.ownMeasure(measure.name, place);
    return measureIn(measure.name, `${at}/${place}`, () => membersOf(at, place));
  };
  return {
    all,
    inGrouping: (grouping, place) => (at, summary) => {
      if (at !== grouping) throw new AppError("internal", "That total is of another grouping");
      return readIn(at, place, summary);
    },
    none: scoped((at, summary) => {
      const { node, measure } = partOf(at, summary);
      if (node !== undefined) return accumulator(node.fn).total();
      return measure === undefined ? null : input.measure(measure.name, []);
    }),
    group: (group) => (at, summary) =>
      readIn(at, at === ownAt ? group : groupIn(at, group), summary),
    // A `TOTAL` does not leave out what was already counted: in the rest row, without any cut to keep, it is
    // that of everything.
    rest: (at, summary) => {
      if (!inScope(at)) throw new AppError("internal", "These rows do not count that grouping");
      if (at !== ownAt) return all(at, summary);
      const { node, measure } = partOf(at, summary);
      if (node !== undefined) return taskOf(node).rest.total();
      return measure === undefined ? null : input.ownMeasure(measure.name, "rest");
    },
    counted: (count, group) => {
      const alert = alerts[count];
      const from = group === "rest" ? alert?.task.rest : alert?.into[group];
      return countOf(from?.total() ?? null);
    },
    addRest: (excluded) => {
      const outside = new Set(excluded);
      for (const task of everyTask) task.rest = accumulator(task.fn);
      rows.forEach((row, position) => {
        if (!outside.has(own.groupOf[position] ?? 0)) return;
        for (const task of everyTask) {
          const found = task.read(row);
          if (found !== null) task.rest.add(found.value);
        }
      });
    },
  };
}

// ── The summaries the source already made ────────────────────────────────────────────────

/** A total the plan asks for: a summary (also those that only serve to warn) or a measure. */
export type FormulaLeaf =
  | {
      readonly kind: "summary";
      /** The grouping of the plan. The warnings go in that of the shape. */
      readonly grouping: number;
      readonly node: FormulaCallNode;
      readonly type: FormulaType;
    }
  | { readonly kind: "measure"; readonly grouping: number; readonly name: string };

/** How many columns it takes up: an average, its sum and its count. */
export const leafWidth = (leaf: FormulaLeaf): number =>
  leaf.kind === "summary" && leaf.node.fn === "average" ? 2 : 1;

/**
 * The totals of the plan in a fixed order: the one shared by whoever asks the source for them and whoever
 * reads them.
 */
export function leavesOf({ plan, counts, own, kinds }: FormulaFields): readonly FormulaLeaf[] {
  const summary = (grouping: number, node: FormulaCallNode): FormulaLeaf => {
    const type = kinds.get(node)?.type;
    if (type === undefined) throw new AppError("internal", "The formula was not checked");
    return { kind: "summary", grouping, node, type };
  };
  return [
    ...plan.groupings.flatMap(({ summaries, measures }, at) => [
      ...summaries.map((node) => summary(at, node)),
      ...measures.map(({ name }): FormulaLeaf => ({ kind: "measure", grouping: at, name })),
    ]),
    ...counts.map(({ summary: node }) => summary(own, node)),
  ];
}

/** What the source calculated for the formulas of a result that does not fit. */
export interface GivenFormulas {
  /**
   * The dataset columns, which the delivered rows no longer bring, and the measures of the requested
   * shape.
   */
  readonly columns: readonly ResultColumn[];
  readonly measures: readonly PageMeasure[];
  /** Where its totals start, in each delivered row: in the order of `leavesOf`. */
  readonly at: number;
  /** The same totals, over all the rows that passed the filter. */
  readonly all?: readonly CommonValue[] | undefined;
  /** And those of the rest row. */
  readonly rest?: readonly CommonValue[] | undefined;
}

/** The totals, from what the source already calculated. `cell`: a column of the row of a group. */
export function givenTotals(
  prepared: FormulaFields,
  given: GivenFormulas,
  cell: (group: number, at: number) => CommonValue,
  measureType: (name: string) => CommonType,
): FormulaTotals {
  const places = new Map<string, { readonly at: number; readonly leaf: FormulaLeaf }>();
  const counted: number[] = [];
  const taken = prepared.plan.groupings.map(() => 0);
  const inPlan = prepared.plan.groupings.reduce(
    (sum, one) => sum + one.summaries.length + one.measures.length,
    0,
  );
  let at = 0;
  leavesOf(prepared).forEach((leaf, index) => {
    if (index < inPlan) {
      const place = taken[leaf.grouping] ?? 0;
      places.set(`${leaf.grouping}/${place}`, { at, leaf });
      taken[leaf.grouping] = place + 1;
    } else counted.push(at);
    at += leafWidth(leaf);
  });
  const reader =
    (value: (at: number) => CommonValue): FormulaSummaryReader =>
    (grouping, summary) => {
      const place = places.get(`${grouping}/${summary}`);
      if (place === undefined) throw new AppError("internal", "The formula is not in this plan");
      const { leaf } = place;
      const first = value(place.at);
      if (leaf.kind === "measure") return readValue(first, measureType(leaf.name));
      const read = readValue(first, leaf.type);
      return leafWidth(leaf) === 2 ? averageOf(read, Number(value(place.at + 1) ?? 0)) : read;
    };
  const listed = (values: readonly CommonValue[] | undefined) => (index: number) => {
    // Without this warning, a total nobody asked for would look like an empty.
    if (values === undefined) throw new AppError("internal", "Nobody asked the source this total");
    return values[index] ?? null;
  };
  const ofGroup = (group: number) => (index: number) => cell(group, given.at + index);
  return {
    group: (group) => reader(ofGroup(group)),
    all: reader(listed(given.all)),
    rest: reader(listed(given.rest)),
    counted: (count, group) => {
      const index = counted[count] ?? 0;
      return Number((group === "rest" ? listed(given.rest) : ofGroup(group))(index) ?? 0);
    },
  };
}

/** A count, as a number. */
export const countOf = (value: FormulaValue): number =>
  value !== null && typeof value === "object" ? Number(value.n / value.d) : 0;

/** Starts filling the column of a formula between totals. */
export function startField(
  prepared: FormulaFields,
  { formula, flag }: FormulaField,
): (read: FormulaSummaryReader) => FormulaCell {
  const { plan, cuts, kinds, settings, variable } = prepared;
  return startFormulaCells({ formula, flag, plan, cuts, kinds, settings, variable });
}

/**
 * What was calculated, as it travels. A number that does not fit is an error with its reason, never
 * another number.
 */
export function cellOfFormula(value: FormulaValue, type: FormulaType): CommonValue {
  return writeValue(value, type);
}

// ── Warnings ─────────────────────────────────────────────────────────────────────────────

/** What the response says of its formulas (ADR 0228, point 5). */
export type ShapeNotice =
  /**
   * The calculation lacked one part and not another: per row (`rows`) or between totals (`groups`).
   */
  | {
      readonly code: "empty_operands";
      readonly field: string;
      readonly of: "rows";
      readonly count: number;
      /** The columns that came empty. */
      readonly columns: readonly string[];
    }
  | {
      readonly code: "empty_operands";
      readonly field: string;
      readonly of: "groups";
      readonly count: number;
    }
  /** The formula uses a page variable that has nothing chosen. */
  | { readonly code: "empty_variable"; readonly field: string; readonly variable: string }
  /**
   * It looks at the period compared with and the widget is not compared with any: it arrives empty (ADR
   * 0283).
   */
  | { readonly code: "comparison_required"; readonly field: string };
