/**
 * The check of a formula (ADR 0228, point 2): that what is named exists, that the types fit and that levels,
 * currencies and units do not mix. Returns all the problems, each with the path of the failing node, or the
 * type and level of each node.
 *
 * A saved formula is checked again when used: a column may have disappeared since then.
 */
import type { Magnitude } from "../format";
import {
  type ArgumentRule,
  FORMULA_FUNCTIONS,
  type FormulaFunction,
  type FormulaLevel,
  type FormulaType,
} from "./catalog";
import { FORMULA_PERIODS } from "./dates";
import {
  type FormulaMagnitude,
  joinsMagnitudes,
  magnitudeOfCall,
  simpleMagnitude,
} from "./magnitudes";
import {
  type FormulaCallNode,
  type FormulaNode,
  type FormulaPath,
  type FormulaProblem,
  type FormulaProblemReason,
  formulaProblem,
} from "./nodes";

/**
 * What exists where the formula lives. `null` if it is not there.
 *
 * `magnitude` is what the figure is in (`magnitudeOf`): its currency or its unit, or `null` if it does
 * not say. It is mandatory on purpose: whoever checks a formula must not forget to say it, because then
 * dollars and pesos would be added up without warning. That of a measure is the one the check of its
 * formula delivered, whole: with only the shown one, «customers per dollar» would be joined with
 * «customers per euro».
 */
export interface FormulaScope {
  readonly column: (
    name: string,
    table: string | undefined,
  ) =>
    | {
        readonly type: FormulaType;
        readonly magnitude: Magnitude | null;
        /** It is an amount whose currency is said by another column, row by row. */
        readonly varies?: boolean;
      }
    | "ambiguous"
    | null;
  readonly measure: (name: string) => {
    readonly type: FormulaType;
    readonly level: "total" | "result";
    readonly magnitude: FormulaMagnitude | null;
  } | null;
  readonly table: (name: string) => boolean;
  readonly variable: (name: string) => { readonly type: FormulaType } | null;
  /**
   * What the total of a summary is left in, if it is converted. Without this, in the same as its
   * rows.
   */
  readonly total?: (magnitude: FormulaMagnitude | null) => FormulaMagnitude | null;
}

export interface FormulaKind {
  readonly type: FormulaType;
  readonly level: FormulaLevel;
  /**
   * What the result is in. `null` if it is not known or it has none. To show it: `shownMagnitude`.
   */
  readonly magnitude: FormulaMagnitude | null;
}
export type CheckedFormula =
  | ({ readonly ok: true; readonly kinds: ReadonlyMap<FormulaNode, FormulaKind> } & FormulaKind)
  | { readonly ok: false; readonly problems: readonly FormulaProblem[] };

/** The decimals that `ROUND` admits: negative for tens, hundreds and thousands. */
export const FORMULA_MAX_PLACES = 12;

const NUMBERS: readonly FormulaType[] = ["integer", "decimal", "float"];
const isNumber = (type: FormulaType) => NUMBERS.includes(type);
const ORDERED: readonly FormulaType[] = [...NUMBERS, "date", "datetime", "time"];
const COMPARABLE: readonly FormulaType[] = [...ORDERED, "text", "boolean"];

/** The type that joins two, or `null`. Numbers mix; nothing else is converted on its own. */
function joined(a: FormulaType, b: FormulaType): FormulaType | null {
  if (a === b) return a;
  if (!isNumber(a) || !isNumber(b)) return null;
  return a === "float" || b === "float" ? "float" : "decimal";
}

/** A written integer, with or without a minus sign. */
function writtenInteger(node: FormulaNode): number | null {
  if (node.kind === "value" && node.type === "integer") return Number(node.value);
  if (node.kind !== "call" || node.fn !== "negate" || node.args.length !== 1) return null;
  const [inside] = node.args;
  return inside?.kind === "value" && inside.type === "integer" ? -Number(inside.value) : null;
}

/** Zero is zero in every currency: it is the only number that is compared with an amount of any. */
function isZero(node: FormulaNode): boolean {
  if (node.kind === "value") return node.type !== "text" && /^[0.]+$/.test(String(node.value));
  const [inside] = node.kind === "call" && node.fn === "negate" ? node.args : [];
  return inside !== undefined && isZero(inside);
}

const UNKNOWN: FormulaKind = { type: "json", level: "value", magnitude: null };

/** Where a name is: inside a summary, in a `TOTAL` cut or outside both. */
type Place = "outside" | "summary" | "cut";

class Checker {
  readonly problems: FormulaProblem[] = [];
  readonly kinds = new Map<FormulaNode, FormulaKind>();
  constructor(private readonly scope: FormulaScope) {}

  private fail(
    path: FormulaPath,
    reason: FormulaProblemReason,
    params: FormulaProblem["params"] = {},
  ): null {
    this.problems.push(formulaProblem(path, reason, params));
    return null;
  }

  /** `null` if it fails: whoever uses it does not add another problem for the same cause. */
  visit(node: FormulaNode, path: FormulaPath, place: Place): FormulaKind | null {
    const kind = this.kindOf(node, path, place);
    if (kind) this.kinds.set(node, kind);
    return kind;
  }

  private kindOf(node: FormulaNode, path: FormulaPath, place: Place): FormulaKind | null {
    switch (node.kind) {
      case "value":
        return { type: node.type, level: "value", magnitude: null };
      case "column": {
        const found = this.scope.column(node.name, node.table);
        const shadow = node.table === undefined && this.scope.measure(node.name) !== null;
        if (found === null && shadow && place === "summary") {
          return this.fail(path, "nested_summary", { name: node.name });
        }
        // Outside a summary, that name is written and read as the measure.
        if (found === "ambiguous" || (shadow && place === "outside")) {
          return this.fail(path, "ambiguous_field", { name: node.name });
        }
        return found
          ? {
              type: found.type,
              level: "row",
              magnitude: simpleMagnitude(found.magnitude, found.varies),
            }
          : this.fail(path, "unknown_name", { name: node.name, table: node.table ?? null });
      }
      case "measure": {
        const found = this.scope.measure(node.name);
        if (!found) return this.fail(path, "unknown_name", { name: node.name, table: null });
        // A measure already summarizes: it does not go inside another summary.
        if (place === "summary") return this.fail(path, "nested_summary", { name: node.name });
        return { type: found.type, level: found.level, magnitude: found.magnitude };
      }
      case "variable": {
        const found = this.scope.variable(node.name);
        return found
          ? { type: found.type, level: "value", magnitude: null }
          : this.fail(path, "unknown_name", { name: node.name, table: null });
      }
      case "table":
        return this.fail(path, "wrong_type", { expected: "value", actual: "table" });
      case "call": {
        const fn = FORMULA_FUNCTIONS.get(node.fn);
        if (!fn) return this.fail(path, "unknown_function", { name: node.fn });
        return this.call(fn, node, path, place);
      }
    }
  }

  private call(
    fn: FormulaFunction,
    node: FormulaCallNode,
    path: FormulaPath,
    place: Place,
  ): FormulaKind | null {
    const rules = this.rulesOf(fn, node);
    if (rules === null) {
      return this.fail(path, "wrong_arguments", {
        name: fn.text,
        minimum: fn.minimum,
        maximum: fn.rest ? null : fn.args.length,
      });
    }
    if (place === "summary" && fn.use !== "scalar") {
      return this.fail(path, "nested_summary", { name: fn.text });
    }
    const inner: Place = fn.use === "summary" ? "summary" : place;
    let shared: FormulaType | null = null;
    let level: FormulaLevel = "value";
    let failed = false;
    const magnitudes: (FormulaMagnitude | null)[] = node.args.map(() => null);
    /** The numbers that do not come out of the data: they are worth the same in all rows. */
    const fixed: number[] = [];
    node.args.forEach((arg, i) => {
      const rule = rules[i] ?? "any";
      const at = [...path, i];
      const kind = this.argument(arg, rule, at, inner);
      if (kind === null) {
        failed = true;
        return;
      }
      if (rule === "table" || rule === "cut") return;
      magnitudes[i] = kind.magnitude;
      if (kind.level === "value" && isNumber(kind.type) && !isZero(arg)) fixed.push(i);
      const next = this.levels(level, kind.level, at);
      if (next === null) failed = true;
      else level = next;
      // What gets joined: branches of an `IF`, sides of a comparison, numbers of a calculation.
      if (rule !== "same" && rule !== "ordered" && rule !== "number" && rule !== "any") return;
      const type: FormulaType | null = shared === null ? kind.type : joined(shared, kind.type);
      if (type === null) {
        this.fail(at, "wrong_type", { expected: shared, actual: kind.type });
        failed = true;
      } else shared = type;
    });
    if (failed) return null;
    const measured = magnitudeOfCall(fn.id, magnitudes);
    if (!measured.ok) {
      return this.fail([...path, measured.at], "mixed_units", {
        name: fn.text,
        expected: measured.with.of?.name ?? null,
        expectedPer: measured.with.per?.name ?? null,
        actual: measured.found.of?.name ?? null,
        actualPer: measured.found.per?.name ?? null,
      });
    }
    const varying = joinsMagnitudes(fn.id) ? magnitudes.find((one) => one?.varies) : undefined;
    const [number] = fixed;
    if (varying && number !== undefined) {
      return this.fail([...path, number], "mixed_units", {
        name: fn.text,
        expected: varying.of?.name ?? null,
        expectedPer: varying.per?.name ?? null,
        actual: null,
        actualPer: null,
      });
    }
    const kind = this.result(fn, path, shared, level);
    const { total } = this.scope;
    const magnitude =
      fn.use === "summary" && total ? total(measured.magnitude) : measured.magnitude;
    return kind && { ...kind, magnitude };
  }

  /** The rule of each argument, or `null` if their number does not fit. */
  private rulesOf(fn: FormulaFunction, node: FormulaCallNode): readonly ArgumentRule[] | null {
    const count = node.args.length;
    // In a dataset the table is not named: `COUNTROWS()` or `COUNTROWS(condition)`.
    if (fn.args[0] === "table" && node.args[0]?.kind !== "table") {
      return count < fn.args.length ? fn.args.slice(1) : null;
    }
    if (count < fn.minimum || (!fn.rest && count > fn.args.length)) return null;
    // What is left over at the end of a `CASE` is the value if nothing holds.
    const rules: ArgumentRule[] = [...fn.args];
    while (fn.rest && rules.length < count) rules.push(...fn.rest);
    if (fn.id === "case" && count % 2 === 1) rules[count - 1] = "same";
    return rules;
  }

  private levels(a: FormulaLevel, b: FormulaLevel, path: FormulaPath): FormulaLevel | null {
    if (a === "value" || a === b) return b;
    if (b === "value") return a;
    if (a === "row" || b === "row") return this.fail(path, "mixed_levels", { levels: [a, b] });
    return "result";
  }

  private argument(
    node: FormulaNode,
    rule: ArgumentRule,
    path: FormulaPath,
    place: Place,
  ): FormulaKind | null {
    if (rule === "table") {
      if (node.kind !== "table") {
        return this.fail(path, "wrong_type", { expected: "table", actual: node.kind });
      }
      return this.scope.table(node.name)
        ? UNKNOWN
        : this.fail(path, "unknown_name", { name: node.name, table: null });
    }
    if (rule === "cut" && node.kind !== "column") {
      return this.fail(path, "wrong_type", { expected: "column", actual: node.kind });
    }
    const kind = this.visit(node, path, rule === "cut" ? "cut" : place);
    if (kind === null) return null;
    if (rule === "places") {
      const places = writtenInteger(node);
      if (places === null) return this.fail(path, "not_constant");
      if (Math.abs(places) > FORMULA_MAX_PLACES) {
        return this.fail(path, "not_allowed", {
          allowed: [-FORMULA_MAX_PLACES, FORMULA_MAX_PLACES],
        });
      }
      return kind;
    }
    if (rule === "period") {
      if (node.kind !== "value") return this.fail(path, "not_constant");
      const known = FORMULA_PERIODS.some((period) => period === node.value);
      return known ? kind : this.fail(path, "not_allowed", { allowed: FORMULA_PERIODS });
    }
    const expected: Partial<Record<ArgumentRule, readonly FormulaType[]>> = {
      number: NUMBERS,
      text: ["text"],
      boolean: ["boolean"],
      day: ["date", "datetime"],
      datetime: ["datetime"],
      same: COMPARABLE,
      ordered: ORDERED,
    };
    const allowed = expected[rule];
    if (allowed && !allowed.includes(kind.type)) {
      return this.fail(path, "wrong_type", { expected: allowed, actual: kind.type });
    }
    return kind;
  }

  private result(
    fn: FormulaFunction,
    path: FormulaPath,
    shared: FormulaType | null,
    level: FormulaLevel,
  ): Omit<FormulaKind, "magnitude"> | null {
    let type: FormulaType;
    if (fn.result === "same" || fn.result === "sum") type = shared ?? "integer";
    else if (fn.result === "average") type = shared === "float" ? "float" : "decimal";
    else type = fn.result;
    if (fn.use === "summary") {
      // Adding up a fixed value does not say which table the rows are from.
      if (level !== "row" && fn.id !== "countrows") {
        return this.fail(path, "wrong_level", { expected: "row", actual: level });
      }
      return { type, level: "total" };
    }
    if (fn.use === "context") {
      // Accumulating a running total, or a share, is adding up what each row already has.
      if (level !== "total" && !(fn.id === "running" && level === "result")) {
        return this.fail(path, "wrong_level", { expected: "total", actual: level });
      }
      return { type, level: "result" };
    }
    return { type, level };
  }
}

export function checkFormula(formula: FormulaNode, scope: FormulaScope): CheckedFormula {
  const checker = new Checker(scope);
  const kind = checker.visit(formula, [], "outside");
  if (kind === null || checker.problems.length > 0) {
    return { ok: false, problems: checker.problems };
  }
  return { ok: true, kinds: checker.kinds, ...kind };
}
