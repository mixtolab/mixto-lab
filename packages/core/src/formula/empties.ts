/**
 * The notice of the empties (ADR 0228, point 5.3): when a calculation was left empty because one of
 * its parts was missing and another was not, or when a condition was left unknown.
 *
 * The notice is written with the same language: `emptyOperands` returns another formula, yes or no
 * and never empty. Counting the rows where it holds is one more summary, done by the source or the
 * server.
 *
 * A long calculation is looked at all at once, by its data: `a + b + c` warns if any of the three is
 * missing and another is there. Asking at each sign whether the left side was left empty would copy
 * it once per sign.
 */
import { FORMULA_FUNCTIONS } from "./catalog";
import type { FormulaCallNode, FormulaNode } from "./nodes";

const FALSE: FormulaNode = { kind: "value", type: "boolean", value: false };
const TRUE: FormulaNode = { kind: "value", type: "boolean", value: true };
const ZERO: FormulaNode = { kind: "value", type: "integer", value: "0" };
const call = (fn: string, ...args: FormulaNode[]): FormulaNode => ({ kind: "call", fn, args });
const isEmpty = (node: FormulaNode) => call("isempty", node);

/**
 * Those that are left empty if an argument is missing and only for that; division, also, if it divides
 * by zero. A function that is not here is treated just as well, but the notice copies it whole.
 */
const EMPTY_WITH_ARGUMENT: ReadonlySet<string> = new Set([
  ...["add", "subtract", "multiply", "divide", "negate", "abs", "round", "floor", "ceiling"],
  ...["equal", "not_equal", "less", "less_or_equal", "greater", "greater_or_equal", "not"],
  ...["concat", "len", "left", "right", "mid", "trim", "upper", "lower", "replace"],
  ...["contains", "startswith"],
  ...["year", "quarter", "month", "day", "weekday", "hour", "datediff"],
]);

/** `null` is «never»: that way what is not needed is not built. */
type Flag = FormulaNode | null;
function any(...flags: Flag[]): Flag {
  const real = flags.filter((flag) => flag !== null);
  if (real.includes(TRUE)) return TRUE;
  const [first] = real;
  return real.length > 1 ? call("or", ...real) : (first ?? null);
}
const both = (a: Flag, b: Flag): Flag =>
  a === null || b === null ? null : a === TRUE ? b : b === TRUE ? a : call("and", a, b);
function choose(condition: FormulaNode, yes: Flag, no: Flag): Flag {
  if (yes === null && no === null) return null;
  return call("if", condition, yes ?? FALSE, no ?? FALSE);
}

/** Whether a divisor is zero. An empty one is not: that data is already looked at apart. */
function isZero(node: FormulaNode): Flag {
  if (node.kind === "value") return /^[0.]+$/.test(String(node.value)) ? TRUE : null;
  if (node.kind === "call") {
    const [first, second] = node.args;
    if (node.fn === "multiply" && first && second) return any(isZero(first), isZero(second));
    if (["divide", "negate", "abs"].includes(node.fn) && first) return isZero(first);
  }
  return call("ifempty", call("equal", node, ZERO), FALSE);
}

interface Flags {
  /** The value was left empty because a part was missing. */
  readonly value: Flag;
  /**
   * A path was taken without knowing whether the condition held: it counts even if the value is not
   * empty.
   */
  readonly condition: Flag;
}
const NEVER: Flags = { value: null, condition: null };

/**
 * The formula that says in which rows to warn, or `null` if never. `isFixed`: whether a node is
 * always worth the same (level `value`); an empty there is not missing data.
 */
export function emptyOperands(
  formula: FormulaNode,
  isFixed: (node: FormulaNode) => boolean,
): FormulaNode | null {
  const branch = (condition: FormulaNode, yes: Flags, no: Flags): Flags => {
    const own = visit(condition);
    return {
      value: choose(condition, yes.value, no.value),
      condition: any(
        own.condition,
        isFixed(condition) ? null : isEmpty(condition),
        choose(condition, yes.condition, no.condition),
      ),
    };
  };

  const visit = (node: FormulaNode): Flags => {
    if (node.kind !== "call" || isFixed(node)) return NEVER;
    const fn = FORMULA_FUNCTIONS.get(node.fn);
    if (fn?.use === "summary") return NEVER;
    const [first, second, third] = node.args;
    if (node.fn === "change" && first) {
      // It looks at two groups and divides by one: it warns where the same calculation written out
      // whole would.
      const before = call("compared", first);
      return visit(call("divide", call("subtract", first, before), call("abs", before)));
    }
    if (fn?.use === "context") {
      const flags = first ? visit(first) : NEVER;
      if (fn.args[0] !== "any") return flags;
      // `TOTAL` and `COMPARED` bring the value of another group: the notice is also that group's.
      const there = (flag: Flag): Flag => flag && call(node.fn, flag, ...node.args.slice(1));
      return { value: there(flags.value), condition: there(flags.condition) };
    }
    if (node.fn === "isempty" && first) return { value: null, condition: visit(first).condition };
    if (node.fn === "ifempty" && first && second) {
      const [a, b] = [visit(first), visit(second)];
      return {
        value: both(isEmpty(first), b.value),
        condition: any(a.condition, both(isEmpty(first), b.condition)),
      };
    }
    if (node.fn === "if" && first && second) {
      return branch(first, visit(second), third ? visit(third) : NEVER);
    }
    if (node.fn === "case") return cases(node.args);
    return parts(node);
  };

  const cases = (args: readonly FormulaNode[]): Flags => {
    const [condition, value] = args;
    if (condition === undefined) return NEVER;
    if (value === undefined) return visit(condition);
    return branch(condition, visit(value), cases(args.slice(2)));
  };

  /**
   * A calculation: it is missing something if one piece of data is empty and another is not, or if
   * a part was already missing it.
   */
  const parts = (node: FormulaCallNode): Flags => {
    const data: FormulaNode[] = [];
    const zeros: Flag[] = [];
    /** `joined`: whether what comes out of here is joined with other data higher up. */
    const collect = (args: readonly FormulaNode[], joined: boolean): void => {
      const moving = args.filter((arg) => !isFixed(arg));
      const together = joined || moving.length > 1;
      for (const arg of moving) {
        if (arg.kind !== "call" || !EMPTY_WITH_ARGUMENT.has(arg.fn)) {
          data.push(arg);
          continue;
        }
        const divisor = arg.fn === "divide" ? arg.args[1] : undefined;
        if (together && divisor) zeros.push(isZero(divisor));
        collect(arg.args, together);
      }
    };
    collect(node.args, false);
    const inside = data.map(visit);
    const uneven =
      data.length > 1
        ? both(
            any(...data.map(isEmpty), ...zeros),
            any(...data.map((part) => call("not", isEmpty(part)))),
          )
        : null;
    const missing = any(...inside.map((flags) => flags.value), uneven);
    // `OR`, `AND` and `IN` can decide even if a part is missing: it only counts if they did not
    // decide.
    const decides = node.fn === "and" || node.fn === "or" || node.fn === "in";
    return {
      value: decides ? both(isEmpty(node), missing) : missing,
      condition: any(...inside.map((flags) => flags.condition)),
    };
  };

  if (formula.kind === "call" && FORMULA_FUNCTIONS.get(formula.fn)?.use === "summary") {
    // Of a summary: what it summarizes, in the rows that its condition lets through.
    const condition = formula.args.find((_, i) => ruleOf(formula, i) === "boolean");
    const value = formula.args.find((_, i) => !["boolean", "table"].includes(ruleOf(formula, i)));
    const flags = value ? visit(value) : NEVER;
    const all = condition ? branch(condition, flags, NEVER) : flags;
    return any(all.value, all.condition);
  }
  const flags = visit(formula);
  return any(flags.value, flags.condition);
}

/** What argument `i` of a summary is: in a dataset, `COUNTROWS` does not carry its table. */
function ruleOf(node: FormulaCallNode, i: number): string {
  const rules = FORMULA_FUNCTIONS.get(node.fn)?.args ?? [];
  const skip = rules[0] === "table" && node.args[0]?.kind !== "table" ? 1 : 0;
  return rules[i + skip] ?? "any";
}
